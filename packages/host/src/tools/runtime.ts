import type { Context } from '@deepseek-ai/cordis';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';

export interface SessionRef {
  readonly id: string;
  readonly header?: { readonly cwd?: string };
}

export interface FsTarget {
  readonly targetKey: string;
  readonly displayPath: string;
}

export interface FsInfo {
  readonly version: string;
  readonly type: 'file' | 'directory' | 'other';
  readonly size?: number;
}

export interface FsEditOutcome {
  readonly version: string;
  readonly before: string;
  readonly after: string;
}

export type FsEditGuard = { readonly version: string };

export interface DshFilesystem {
  resolve(path: string, options?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget>;
  contains(parent: FsTarget, child: FsTarget): boolean;
  processPath?(target: FsTarget): string;
  stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>;
  readText(target: FsTarget, signal?: AbortSignal): Promise<string>;
  streamText?(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>;
  editText(
    target: FsTarget,
    edit: { oldString: string; newString: string; replaceAll: boolean },
    expected?: FsEditGuard,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome>;
}

export interface SandboxExecutionPolicy {
  readonly mode: 'read-only' | 'workspace-write' | 'danger-full-access';
  readonly workspaceRoot: string;
  readonly additionalWritableRoots?: readonly string[];
  readonly sessionId?: string;
}

interface SessionsService {
  get(id: string): SessionRef | undefined;
}

interface WorkingDirectoryService {
  get(session: SessionRef): string;
  host?(session: SessionRef): { id: string } | undefined;
}

interface SandboxPolicyService {
  readonly workspaceRoot?: string;
  resolve(request?: { session?: SessionRef }): SandboxExecutionPolicy;
}

interface ToolAgent {
  readonly id: string;
}

export interface ToolExecutionContext extends ToolRunContext {
  readonly agent?: ToolAgent;
}

export interface FileCallContext {
  readonly fs: DshFilesystem;
  readonly session: SessionRef;
  readonly cwd: string;
}

/** Require a live Agent/Session and resolve cwd from DSH's session services. */
export function fileCallContext(ctx: Context, exec: ToolExecutionContext): FileCallContext {
  if (exec.agent === undefined) throw new Error('filesystem tool requires a calling DSH Agent');
  const sessions = ctx.get('sessions') as SessionsService | undefined;
  const session = sessions?.get(exec.agent.id);
  if (session === undefined) throw new Error('filesystem tool requires the live DSH session service');

  const fs = ctx.get('fs') as DshFilesystem | undefined;
  if (fs === undefined) throw new Error('filesystem tool unavailable: DSH fs service is not mounted');

  const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryService | undefined;
  if (workingDirectory?.host?.(session)) throw new Error('Use DSH workspace tools for a remote execution host');
  let cwd = workingDirectory?.get(session) ?? session.header?.cwd;
  if (cwd === undefined) {
    const policy = ctx.get('sandboxPolicy') as SandboxPolicyService | undefined;
    cwd = policy?.workspaceRoot;
  }
  if (cwd === undefined || cwd.length === 0) {
    throw new Error('filesystem tool unavailable: no DSH session working directory is available');
  }
  return { fs, session, cwd };
}

export async function searchRoot(ctx: Context, exec: ToolExecutionContext): Promise<string> {
  exec.signal.throwIfAborted();
  const { fs, cwd } = fileCallContext(ctx, exec);
  if (!fs.processPath) throw new Error('Native search requires a local filesystem');
  return fs.processPath(await fs.resolve('.', { cwd, signal: exec.signal }));
}

export function resolveSandboxPolicy(ctx: Context, session: SessionRef): SandboxExecutionPolicy {
  const service = ctx.get('sandboxPolicy') as SandboxPolicyService | undefined;
  if (service === undefined) {
    throw new Error('file mutation refused: DSH sandboxPolicy service is not mounted');
  }
  return service.resolve({ session });
}

/** The local backend canonicalizes targets, but relies on callers to enforce write roots. */
export async function checkWriteTarget(fs: DshFilesystem, target: FsTarget, policy: SandboxExecutionPolicy, signal: AbortSignal) {
  if (policy.mode === 'danger-full-access') return;
  if (policy.mode === 'read-only') throw new Error('Edit refused: read-only sandbox');
  if (policy.mode === 'workspace-write') {
    for (const root of [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])]) {
      signal.throwIfAborted();
      if (fs.contains(await fs.resolve(root, { signal }), target)) return;
    }
  }
  throw new Error('Edit refused: file outside the writable workspace');
}

export function requireObject(value: unknown, toolName: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${toolName}: arguments must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requireString(args: Record<string, unknown>, field: string, toolName: string): string {
  const value = args[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${toolName}: ${field} must be a non-empty string`);
  }
  return value;
}

export function optionalPositiveInteger(
  args: Record<string, unknown>,
  field: string,
  defaultValue: number,
  maxValue: number,
  toolName: string,
): number {
  const value = args[field] ?? defaultValue;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maxValue) {
    throw new TypeError(`${toolName}: ${field} must be an integer from 1 to ${maxValue}`);
  }
  return value;
}

/** Read a bounded line window without buffering the entire file when streaming is available. */
export async function readLineWindow(
  fs: DshFilesystem,
  target: FsTarget,
  info: FsInfo,
  exec: ToolExecutionContext,
  offset: number,
  limit: number,
): Promise<{ text: string; totalLines: number; shown: number }> {
  const stream = fs.streamText === undefined
    ? undefined
    : await fs.streamText(target, exec.signal);
  if (stream === undefined) {
    const maxFallbackBytes = 4 * 1024 * 1024;
    if (info.size !== undefined && info.size > maxFallbackBytes) {
      throw new Error(`cannot read "${target.displayPath}": the DSH filesystem backend has no streaming reader for this large file`);
    }
    const content = await fs.readText(target, exec.signal);
    const lines = content.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    return renderWindow(lines, target.displayPath, offset, limit);
  }

  const selected: string[] = [];
  let totalLines = 0;
  let current = '';
  let lineTruncated = false;
  const maxLineLength = 2000;
  const acceptLine = (): void => {
    totalLines += 1;
    if (totalLines >= offset && totalLines < offset + limit) {
      selected.push(`${totalLines}\t${current.replace(/\r$/, '')}${lineTruncated ? '… [line truncated]' : ''}`);
    }
    current = '';
    lineTruncated = false;
  };

  for await (const chunk of stream) {
    exec.signal.throwIfAborted();
    for (const char of chunk) {
      if (char === '\n') {
        acceptLine();
      } else {
        if (current.length < maxLineLength) current += char;
        else lineTruncated = true;
      }
    }
  }
  if (current.length > 0 || lineTruncated) acceptLine();
  const shown = selected.length;
  const lines = selected.join('\n');
  const endLine = shown === 0 ? offset - 1 : Math.min(totalLines, offset + shown - 1);
  const footer = endLine < totalLines
    ? `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`
    : `(End of file - total ${totalLines} lines)`;
  return {
    text: `// ${target.displayPath}\n${lines}${lines.length > 0 ? '\n' : ''}${footer}`,
    totalLines,
    shown,
  };
}

function renderWindow(lines: string[], path: string, offset: number, limit: number) {
  const selected = lines.slice(offset - 1, offset - 1 + limit).map((line, index) => {
    const clipped = line.length > 2000 ? `${line.slice(0, 2000)}… [line truncated]` : line;
    return `${offset + index}\t${clipped}`;
  });
  const totalLines = lines.length;
  const endLine = selected.length === 0 ? offset - 1 : Math.min(totalLines, offset + selected.length - 1);
  const footer = endLine < totalLines
    ? `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`
    : `(End of file - total ${totalLines} lines)`;
  const body = selected.join('\n');
  return { text: `// ${path}\n${body}${body.length > 0 ? '\n' : ''}${footer}`, totalLines, shown: selected.length };
}
