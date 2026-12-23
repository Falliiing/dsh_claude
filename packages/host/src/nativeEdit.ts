import type { Context } from '@deepseek-ai/cordis';
import { isAbsolute } from 'node:path';
import {
  checkWriteTarget, fileCallContext, resolveSandboxPolicy,
  type DshFilesystem, type FsTarget, type SessionRef, type ToolExecutionContext,
} from './tools/runtime.js';

type EditCall = ToolExecutionContext & {
  readonly host?: unknown;
  readonly agent: { id: string; session: SessionRef };
  readonly arguments: { file_path: string; old_string: string; new_string: string; replace_all?: boolean };
};
type Shape = { type?: string; properties?: Record<string, { type?: string }> };
type Guard = { version: string } | undefined;
type Watch = { key: string; changed: boolean };
const watching = new WeakMap<SessionRef, Set<Watch>>();
const scanLimit = 4 * 1024 * 1024;

// Match only the unwrapped native literal editor. Its own validate/resolvePolicy
// and workingDirectory.ensure run inside execute, before its fs/edit-intent.
function isNative(exec: ToolExecutionContext): exec is EditCall {
  const def = exec.definition;
  if (exec.name !== 'edit' || def?.name !== 'edit' || def.host !== 'bound' || def.origin ||
      (exec as EditCall).host !== undefined || !(exec as EditCall).agent?.session ||
      (def as { guidance?: { order?: string } }).guidance?.order !== 'TOOL_EDIT') return false;
  const input = (def.parameters as Shape | undefined)?.properties;
  const output = (def.output?.schema as Shape | undefined)?.properties;
  const args = exec.arguments as Record<string, unknown> | null;
  return input?.file_path?.type === 'string' && input.old_string?.type === 'string' &&
    input.new_string?.type === 'string' && input.replace_all?.type === 'boolean' &&
    output?.path?.type === 'string' && output.before?.type === 'string' && output.after?.type === 'string' &&
    !!args && typeof args.file_path === 'string' && args.file_path.trim().length > 0 &&
    typeof args.old_string === 'string' && args.old_string.length > 0 && args.old_string.length <= 65536 &&
    typeof args.new_string === 'string' && args.old_string !== args.new_string &&
    (args.replace_all === undefined || typeof args.replace_all === 'boolean') &&
    Object.keys(args).every(k => ['file_path', 'old_string', 'new_string', 'replace_all'].includes(k));
}

async function matches(fs: DshFilesystem, target: FsTarget, signal: AbortSignal, oldString: string) {
  if (!fs.streamText || oldString.length > 65536) return false;
  const needle = oldString.replaceAll('\r\n', '\n');
  let suffix = '', pendingCR = '', bytes = 0;
  for await (const chunk of await fs.streamText(target, signal)) {
    signal.throwIfAborted();
    bytes += Buffer.byteLength(chunk);
    if (bytes > scanLimit) return false;
    // Hold a trailing CR until the next chunk determines its line ending.
    const raw = pendingCR + chunk;
    pendingCR = raw.endsWith('\r') ? '\r' : '';
    const text = suffix + (pendingCR ? raw.slice(0, -1) : raw).replaceAll('\r\n', '\n');
    if (text.includes(needle)) return true;
    suffix = needle.length === 1 ? '' : text.slice(1 - needle.length);
  }
  return (suffix + pendingCR).includes(needle);
}

export async function readMatch(fs: DshFilesystem, target: FsTarget, signal: AbortSignal, oldString: string, version: string) {
  if (!version || !(await matches(fs, target, signal, oldString))) return;
  const after = await fs.stat(target, signal);
  if (after?.type === 'file' && after.version === version) return version;
}

async function nativeRead(ctx: Context, target: FsTarget, exec: EditCall) {
  const { signal } = exec;
  signal.throwIfAborted();
  const { session, fs, cwd } = fileCallContext(ctx, exec);
  if (session !== exec.agent.session || !isAbsolute(cwd) || !fs.processPath) return;
  const absolute = fs.processPath(target);
  if (!isAbsolute(absolute) || /^[\\/]{2}/.test(cwd) || /^[\\/]{2}/.test(absolute) ||
      absolute.replace(/^[A-Za-z]:[\\/]/, '').includes(':')) return;
  if (!fs.contains(await fs.resolve('.', { cwd, signal }), target)) return;
  await checkWriteTarget(fs, target, resolveSandboxPolicy(ctx, session), signal);
  const before = await fs.stat(target, signal);
  if (before?.type === 'file') return readMatch(fs, target, signal, exec.arguments.old_string, before.version);
}

// The fallback Edit may run after a native read. Both editors must ask DSH
// for any existing observation before attempting to establish their own.
export async function editIntent(
  ctx: Context, target: FsTarget, actor: ToolExecutionContext, session: SessionRef,
  next: () => Promise<Guard>, read: () => Promise<string | undefined>,
): Promise<Guard> {
  const check = { key: target.targetKey, changed: false };
  const pending = watching.get(session) ?? new Set<Watch>();
  if (!pending.size) watching.set(session, pending);
  pending.add(check);
  try {
    try { return await next(); }
    catch (error) {
      if ((error as { code?: string } | null)?.code !== 'FS_NOT_OBSERVED' || check.changed ||
          (actor as EditCall).agent?.session !== session) throw error;
      const version = await read().catch(() => undefined);
      actor.signal.throwIfAborted();
      if (!version || check.changed) throw error;
      ctx.emit('fs/observed', target, { kind: 'present', version }, actor);
      // The failed intent captured nothing. Re-enter the entire native chain
      // once, then let editText enforce its own unique match and atomic CAS.
      const guard: Guard = await ctx.waterfall('fs/edit-intent', target, actor, () => undefined);
      if (guard?.version !== version) throw error;
      return guard;
    }
  } finally {
    pending.delete(check);
    if (!pending.size) watching.delete(session);
  }
}

export function registerNativeEdit(ctx: Context) {
  const admitted = new WeakSet<object>();
  ctx.on('tools/execute', async (exec: ToolExecutionContext, next: () => Promise<unknown>) => {
    if (exec.signal.aborted || !isNative(exec)) return next();
    admitted.add(exec);
    try { return await next(); }
    finally { admitted.delete(exec); }
  });
  ctx.on('fs/observed', (target: FsTarget, _observation: unknown, actor?: EditCall) => {
    const session = actor?.agent?.session;
    const pending = session && watching.get(session);
    if (pending) for (const check of pending) if (target.targetKey === check.key) check.changed = true;
  });
  ctx.on('fs/edit-intent', async (target: FsTarget, actor: EditCall | undefined, next: () => Promise<Guard>) => {
    if (!actor || !admitted.delete(actor)) return next();
    return editIntent(ctx, target, actor, actor.agent.session, next, () => nativeRead(ctx, target, actor));
  }, { prepend: true });
}
