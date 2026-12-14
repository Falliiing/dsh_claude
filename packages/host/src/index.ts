import type { Context } from '@deepseek-ai/cordis';
import { resolveConfig, type Config } from './config.js';
import { loadNative } from './native.js';
import { PermissionEngine } from './permissions.js';
import { registerSkillRoute } from './skillRoute.js';
import { SessionStateStore } from './state.js';
import { createTools } from './tools/index.js';

export const name = '@dsh-external/claude-code';
export const inject = ['tools', 'sessions', 'fs', 'workingDirectory', 'sandboxPolicy'];
export { loadNative, requireNative } from './native.js';
export type { Config };

/** Headless Cordis entry. Session history and compaction belong to the DSH agent loop. */
export function apply(ctx: Context, input?: Partial<Config>): void {
  const config = resolveConfig(input);
  const native = config.enableNativeSearch ? loadNative() : null;
  if (config.enableNativeSearch && !native) ctx.logger(name).warn('Rust 搜索不可用，继续使用 DSH 内置检索。');
  const state = new SessionStateStore();
  const tools = createTools(ctx, state, native);
  new PermissionEngine(ctx, config.defaultPermissionMode, tools).install();
  ctx.on('session/disposed', (session: { id: string }) => state.disposeSession(session.id));
  ctx.effect(() => () => state.clear());
  for (const tool of tools) ctx.tools.register(tool);
  // Skills management stays optional: it only activates where DSH mounts its services.
  registerSkillRoute(ctx);
}
