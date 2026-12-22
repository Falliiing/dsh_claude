import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
export interface Delegation {
    getProvider(name: string): {
        capabilities: {
            depthLimit?: boolean;
        };
    } | undefined;
    resolveMaxDepth(): number | undefined;
    startActivation(options: {
        parent: NonNullable<ToolRunContext['agent']>;
        provider: string;
        label: string;
        prompt: Array<{
            type: 'text';
            text: string;
        }>;
        delivery: 'parent';
        signal: AbortSignal;
        maxDepth?: number;
    }): Promise<{
        name: string;
    }>;
}
export declare function createSubagentTool(service: Delegation): ToolDefinition;
