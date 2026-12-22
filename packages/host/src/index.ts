import type { Context } from '@deepseek-ai/cordis';
import { resolveConfig, type Config } from './config.js';
import { registerConsoleRoute } from './consoleEnv.js';
import { loadNative } from './native.js';
import { PermissionEngine } from './permissions.js';
import { registerWorkflow } from './workflow.js';
import { registerSkillRoute } from './skillRoute.js';
import { registerSplash } from './splash.js';
import { SessionStateStore } from './state.js';
import { createTools } from './tools/index.js';

export const name = '@dsh-external/claude-code';
// `workingDirectory` only exists in DSH 0.2.1+; it is resolved optionally where
// needed, so the host plugin can also activate on older shells.
export const inject = ['tools', 'sessions', 'fs', 'sandboxPolicy'];
export { loadNative, requireNative } from './native.js';
export { consoleHint, consoleProbe, consolePromptText, createConsoleProbe } from './consoleEnv.js';
export type { ConsoleEntry, ConsoleSnapshot } from './consoleEnv.js';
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
  // Console versions reach the workspace page and the model from one cached pass.
  registerConsoleRoute(ctx);
  registerWorkflow(ctx);
  registerSplash(ctx);
}
