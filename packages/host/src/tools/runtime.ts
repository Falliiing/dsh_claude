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

export interface FsDirEntry {
  readonly name: string;
  readonly type: 'file' | 'directory' | 'other';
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
  listDir?(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>;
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

/** Read-only operations still stay inside the DSH session's readable workspace. */
export async function checkReadTarget(fs: DshFilesystem, target: FsTarget, policy: SandboxExecutionPolicy, signal: AbortSignal) {
  if (policy.mode === 'danger-full-access') return;
  for (const rootPath of [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])]) {
    signal.throwIfAborted();
    const root = await fs.resolve(rootPath, { signal });
    if (target.targetKey === root.targetKey || fs.contains(root, target)) return;
  }
  throw new Error('Read refused: file outside the readable workspace');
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
  around?: string,
): Promise<{ text: string; totalLines?: number; shown: number }> {
  const stream = await fs.streamText?.(target, exec.signal);
  if (!stream && info.size !== undefined && info.size > 4 * 1024 * 1024) {
    throw new Error('Large file requires a streaming DSH reader');
  }
  const chunks = stream ?? [await fs.readText(target, exec.signal)];
  const selected: string[] = [];
  // Keep only a few preceding lines while scanning. Never observe a version
  // when the requested fragment did not occur in the visible line prefixes.
  const preceding: string[] = [];
  const context = Math.min(4, Math.floor((limit - 1) / 2));
  let found = around === undefined, first = offset;
  let count = 0, length = 0, current = '', truncated = false, more = false;
  function finishLine() {
    count++;
    if (count >= offset) {
      const head = current.replace(/\r$/, '').replace(/[\ud800-\udbff]$/, '');
      const line = String(count) + '\t' + head + (truncated ? '… [line truncated]' : '');
      if (!found) {
        if (!head.includes(around!)) {
          if (context) {
            if (preceding.length === context) preceding.shift();
            preceding.push(line);
          }
          current = '';
          truncated = false;
          return;
        }
        found = true;
        first = count - preceding.length;
        for (const item of preceding) { selected.push(item); length += item.length + 1; }
      }
      if (length + line.length + 1 > 24000) { more = true; return; }
      selected.push(line);
      length += line.length + 1;
    }
    current = '';
    truncated = false;
  }

  // Reading the first line of the next page is unnecessary. Once any more
  // text exists, give the next line number and close the provider's iterator.
  outer: for await (const chunk of chunks) {
    exec.signal.throwIfAborted();
    for (let start = 0; start < chunk.length;) {
      if (selected.length === limit) { more = true; break outer; }
      const newline = chunk.indexOf('\n', start);
      const end = newline < 0 ? chunk.length : newline;
      const available = 2000 - current.length;
      if (end - start > available) truncated = true;
      if (end > start) current += chunk.slice(start, Math.min(end, start + available));
      if (newline < 0) break;
      finishLine();
      if (more) break outer;
      start = end + 1;
    }
  }
  if (!more && (current || truncated)) finishLine();
  if (!found) return {
    text: '// ' + target.displayPath + '\nNo literal match in the first 2000 characters of each line from line ' + offset + '.',
    shown: 0, totalLines: count,
  };
  const shown = selected.length;
  const footer = more
    ? '(Showing lines ' + first + '-' + (first + shown - 1) + '. Use offset=' + (first + shown) + ' to continue.)'
    : '(End of file - total ' + count + ' lines)';
  return { text: ['// ' + target.displayPath, ...selected, footer].join('\n'), totalLines: more ? undefined : count, shown };
}
