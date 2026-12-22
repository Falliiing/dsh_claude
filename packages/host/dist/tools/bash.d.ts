import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
export declare function truncateOutput(text: string): string;
export declare function createBashTool(ctx: Context): ToolDefinition;
