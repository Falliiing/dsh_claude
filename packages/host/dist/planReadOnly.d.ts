import type { Context } from '@deepseek-ai/cordis';
import { type ToolExecutionContext } from './tools/runtime.js';
export type PlanReadOnlyOperation = {
    readonly kind: 'pwd';
} | {
    readonly kind: 'ls';
    readonly path?: string;
} | {
    readonly kind: 'head';
    readonly path: string;
    readonly limit: number;
} | {
    readonly kind: 'grep';
    readonly path: string;
    readonly pattern: string;
    readonly recursive: boolean;
    readonly ignoreCase: boolean;
    readonly lineNumbers: boolean;
} | {
    readonly kind: 'find';
    readonly path: string;
    readonly pattern: string;
    readonly type?: 'file' | 'directory';
};
export declare function parsePlanReadOnlyOperation(command: string): PlanReadOnlyOperation | undefined;
export declare function isPlanReadOnlyBash(rawArgs: unknown): boolean;
export declare function executePlanReadOnlyBash(ctx: Context, operation: PlanReadOnlyOperation, exec: ToolExecutionContext): Promise<string>;
