import type { Context } from '@deepseek-ai/cordis';
import { type DshFilesystem, type FsTarget, type SessionRef, type ToolExecutionContext } from './tools/runtime.js';
type Guard = {
    version: string;
} | undefined;
export declare function readMatch(fs: DshFilesystem, target: FsTarget, signal: AbortSignal, oldString: string, version: string): Promise<string | undefined>;
export declare function editIntent(ctx: Context, target: FsTarget, actor: ToolExecutionContext, session: SessionRef, next: () => Promise<Guard>, read: () => Promise<string | undefined>): Promise<Guard>;
export declare function registerNativeEdit(ctx: Context): void;
export {};
