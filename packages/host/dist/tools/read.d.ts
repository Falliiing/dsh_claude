import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { SessionStateStore } from '../state.js';
import type { Context } from '@deepseek-ai/cordis';
export declare function createReadTool(ctx: Context, state: SessionStateStore): ToolDefinition;
