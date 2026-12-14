import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { SessionStateStore } from '../state.js';
export declare function createEditTool(ctx: Context, state: SessionStateStore): ToolDefinition;
