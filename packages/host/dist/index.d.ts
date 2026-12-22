import type { Context } from '@deepseek-ai/cordis';
import { type Config } from './config.js';
export declare const name = "@dsh-external/claude-code";
export declare const inject: string[];
export { loadNative, requireNative } from './native.js';
export { consoleHint, consoleProbe, consolePromptText, createConsoleProbe } from './consoleEnv.js';
export type { ConsoleEntry, ConsoleSnapshot } from './consoleEnv.js';
export type { Config };
/** Headless Cordis entry. Session history and compaction belong to the DSH agent loop. */
export declare function apply(ctx: Context, input?: Partial<Config>): void;
