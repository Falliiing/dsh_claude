import type { Context } from '@deepseek-ai/cordis';
import { resolveConfig, type Config } from './config.js';
import { registerConsoleRoute } from './consoleEnv.js';
import { registerGitView } from './gitView.js';
import { registerHistory } from './history.js';
import { registerIntelligence } from './intelligence.js';
import { registerLibraryRoute } from './libraryRoute.js';
import { loadNative } from './native.js';
import { registerNativeEdit } from './nativeEdit.js';
import { PermissionEngine } from './permissions.js';
import { registerWorkflow } from './workflow.js';
import { registerSkillRoute } from './skillRoute.js';
import { registerSplash } from './splash.js';
import { SessionStateStore } from './state.js';
import { createTools, installTools } from './tools/index.js';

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
  const tools = createTools(ctx, state, native, config.defaultPermissionMode);
  new PermissionEngine(ctx, config.defaultPermissionMode, tools).install();
  ctx.on('session/disposed', (session: { id: string }) => state.disposeSession(session.id));
  ctx.effect(() => () => state.clear());
  installTools(ctx, tools);
  if (config.defaultPermissionMode !== 'plan') registerNativeEdit(ctx);
  // Skills management stays optional: it only activates where DSH mounts its services.
  registerSkillRoute(ctx);
  registerIntelligence(ctx);
  registerGitView(ctx);
  const purgeHistory = registerHistory(ctx);
  registerLibraryRoute(ctx, purgeHistory);
  // Console versions reach the workspace page and the model from one cached pass.
  registerConsoleRoute(ctx);
  registerWorkflow(ctx);
  registerSplash(ctx);
}
