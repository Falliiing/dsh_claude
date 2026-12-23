import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { NativeCore } from '../native.js';
import type { SessionStateStore } from '../state.js';
import type { PermissionMode } from '@dsh-external/cc-shared';
export declare function installTools(ctx: Context, candidates: Set<ToolDefinition>): void;
export declare function createTools(ctx: Context, state: SessionStateStore, native: NativeCore | null, mode?: PermissionMode): Set<ToolDefinition>;
