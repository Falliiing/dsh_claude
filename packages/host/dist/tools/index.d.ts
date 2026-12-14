import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { NativeCore } from '../native.js';
import type { SessionStateStore } from '../state.js';
export declare function createTools(ctx: Context, state: SessionStateStore, native: NativeCore | null): Set<ToolDefinition>;
