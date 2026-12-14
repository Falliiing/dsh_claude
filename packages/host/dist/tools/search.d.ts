import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { NativeCore } from '../native.js';
export declare function createSearchTool(ctx: Context, native: NativeCore, name: 'Grep' | 'Glob'): ToolDefinition;
