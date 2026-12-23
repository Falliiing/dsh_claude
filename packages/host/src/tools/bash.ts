import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { consoleHint, consoleProbe } from '../consoleEnv.js';
import { executePlanReadOnlyBash, isPlanReadOnlyBash, parsePlanReadOnlyOperation } from '../planReadOnly.js';

export { isPlanReadOnlyBash } from '../planReadOnly.js';
import {
  checkReadTarget,
  fileCallContext,
  readLineWindow,
  requireObject,
  requireString,
  resolveSandboxPolicy,
  type SessionRef,
  type SandboxExecutionPolicy,
  type ToolExecutionContext,
} from './runtime.js';

interface ShellExecSpec {
  readonly command: string;
  readonly workdir: string;
  readonly timeoutMs: number;
  readonly onExpiry: 'kill' | 'none';
  readonly stdoutMaxBytes: number;
  readonly signal?: AbortSignal;
  readonly sandboxPolicy?: SandboxExecutionPolicy;
  readonly dshEnv?: Readonly<Record<string, string>>;
}

interface ShellRunResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly timeoutMs: number;
  readonly stdout: { readonly text: string; readonly truncated: boolean; readonly spillPath?: string };
  readonly stderr: { readonly text: string; readonly truncated: boolean; readonly spillPath?: string };
  readonly sandbox?: { readonly mode: string; readonly denied: boolean };
}

interface ShellExecution {
  result(): Promise<ShellRunResult>;
}

interface ShellService {
  readonly sandboxMode?: SandboxExecutionPolicy['mode'];
  resolve(request: {
    command: string;
    workdir?: string;
    timeoutMs?: number;
    onExpiry?: 'kill' | 'none';
    stdoutMaxBytes?: number;
    signal?: AbortSignal;
    sandboxPolicy?: SandboxExecutionPolicy;
    dshEnv?: Readonly<Record<string, string>>;
  }): ShellExecSpec;
  execute(spec: ShellExecSpec): Promise<ShellExecution>;
}

interface SessionsService { get(id: string): SessionRef | undefined }
interface WorkingDirectoryService { get(session: SessionRef): string; host?(session: SessionRef): { id: string } | undefined }
interface SandboxPolicyService {
  resolve(request?: { session?: SessionRef }): SandboxExecutionPolicy;
  readonly workspaceRoot?: string;
}
interface ShellEnvService { collect(exec: ToolExecutionContext): Readonly<Record<string, string>> }

const DEFAULT_TIMEOUT_MS = 120_000;

export function truncateOutput(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= 8192) return text;
  let end = 2048;
  let start = bytes.length - 6144;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return `${bytes.toString('utf8', 0, end)}\n… [${start - end} bytes omitted] …\n${bytes.toString('utf8', start)}`;
}

export function createBashTool(ctx: Context, planOnly = false): ToolDefinition {
  return {
    name: 'Bash',
    description: planOnly
      ? 'Read the current session workspace in plan mode. Supports pwd, ls, cat, bounded head, literal grep and bounded find. Shell operators and writes are refused.'
      : 'Run one bash command through the mounted DSH shell executor in the current session directory.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string', description: 'Command text to run with the DSH shell executor.' },
        timeoutMs: { type: 'integer', description: 'Optional positive timeout in milliseconds.' },
      },
      required: ['command'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(rawArgs: unknown, rawExec): Promise<string> {
      const args = requireObject(rawArgs, 'Bash');
      const command = requireString(args, 'command', 'Bash');
      const timeoutValue = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      if (typeof timeoutValue !== 'number' || !Number.isSafeInteger(timeoutValue) || timeoutValue < 1) {
        throw new TypeError('Bash: timeoutMs must be a positive integer');
      }
      const exec = rawExec as ToolExecutionContext;
      exec.signal.throwIfAborted();
      // The plan gate admits only these directly interpreted DSH filesystem
      // operations. Never send them to a shell, where aliases or redirections
      // could change their meaning.
      if (planOnly) {
        const operation = parsePlanReadOnlyOperation(command);
        if (operation === undefined) throw new Error('Plan mode only permits pwd, ls, cat, bounded head, literal grep and bounded find reads.');
        return executePlanReadOnlyBash(ctx, operation, exec);
      }
      const shell = ctx.get('shell') as ShellService | undefined;
      if (shell === undefined) throw new Error('Bash unavailable: DSH shell service is not mounted');
      if (exec.agent === undefined) throw new Error('Bash requires a calling DSH Agent');

      const sessions = ctx.get('sessions') as SessionsService | undefined;
      const session = sessions?.get(exec.agent.id);
      if (session === undefined) throw new Error('Bash requires the live DSH session service');
      const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryService | undefined;
      if (workingDirectory?.host?.(session)) throw new Error('Use DSH shell tools for a remote execution host');
      const cwd = workingDirectory?.get(session) ?? session.header?.cwd
        ?? (ctx.get('sandboxPolicy') as SandboxPolicyService | undefined)?.workspaceRoot;
      if (cwd === undefined || cwd.length === 0) throw new Error('Bash unavailable: no DSH session working directory is available');

      const policyService = ctx.get('sandboxPolicy') as SandboxPolicyService | undefined;
      if (!policyService) throw new Error('Bash refused: DSH sandbox policy is unavailable');
      const sandboxPolicy = policyService.resolve({ session });
      if (!shell.sandboxMode && sandboxPolicy.mode !== 'danger-full-access') {
        throw new Error('Bash refused: the shell does not support the active sandbox');
      }

      const shellEnv = ctx.get('shellEnv') as ShellEnvService | undefined;
      const dshEnv = shellEnv?.collect(exec);
      const spec = shell.resolve({
        command,
        workdir: cwd,
        timeoutMs: timeoutValue,
        onExpiry: 'kill',
        signal: exec.signal,
        ...(dshEnv === undefined ? {} : { dshEnv }),
        sandboxPolicy,
      });
      const result = await (await shell.execute(spec)).result();
      exec.signal.throwIfAborted();

      const parts = [result.stdout.text, result.stderr.text ? `[stderr]\n${result.stderr.text}` : '']
        .filter((part) => part.length > 0);
      if (result.stdout.truncated || result.stderr.truncated) parts.push('[output truncated by the DSH shell executor]');
      if (result.stdout.spillPath) parts.push(`stdout spill: ${result.stdout.spillPath}`);
      if (result.stderr.spillPath) parts.push(`stderr spill: ${result.stderr.spillPath}`);
      if (result.sandbox?.denied) parts.push(`[sandbox: file access denied under ${result.sandbox.mode} mode]`);
      if (result.timedOut) parts.push(`[timed out after ${result.timeoutMs}ms]`);
      if (result.signal) parts.push(`[killed by signal: ${result.signal}]`);
      parts.push(`[exit code: ${result.exitCode}]`);
      // A command that starts a known console states the version it ran against,
      // so the model never has to spend a second call probing for it.
      const hint = consoleHint(command, consoleProbe.peek());
      if (hint) parts.push(hint);
      else if (!consoleProbe.peek()) void consoleProbe.detect().catch(() => {});
      return truncateOutput(parts.join('\n'));
    },
  };
}
