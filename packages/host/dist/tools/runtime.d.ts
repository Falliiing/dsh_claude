import type { Context } from '@deepseek-ai/cordis';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
export interface SessionRef {
    readonly id: string;
    readonly header?: {
        readonly cwd?: string;
    };
}
export interface FsTarget {
    readonly targetKey: string;
    readonly displayPath: string;
}
export interface FsInfo {
    readonly version: string;
    readonly type: 'file' | 'directory' | 'other';
    readonly size?: number;
}
export interface FsDirEntry {
    readonly name: string;
    readonly type: 'file' | 'directory' | 'other';
}
export interface FsEditOutcome {
    readonly version: string;
    readonly before: string;
    readonly after: string;
}
export type FsEditGuard = {
    readonly version: string;
};
export interface DshFilesystem {
    resolve(path: string, options?: {
        cwd?: string;
        signal?: AbortSignal;
    }): Promise<FsTarget>;
    contains(parent: FsTarget, child: FsTarget): boolean;
    processPath?(target: FsTarget): string;
    stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>;
    listDir?(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>;
    readText(target: FsTarget, signal?: AbortSignal): Promise<string>;
    streamText?(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>;
    editText(target: FsTarget, edit: {
        oldString: string;
        newString: string;
        replaceAll: boolean;
    }, expected?: FsEditGuard, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsEditOutcome>;
}
export interface SandboxExecutionPolicy {
    readonly mode: 'read-only' | 'workspace-write' | 'danger-full-access';
    readonly workspaceRoot: string;
    readonly additionalWritableRoots?: readonly string[];
    readonly sessionId?: string;
}
interface ToolAgent {
    readonly id: string;
}
export interface ToolExecutionContext extends ToolRunContext {
    readonly agent?: ToolAgent;
}
export interface FileCallContext {
    readonly fs: DshFilesystem;
    readonly session: SessionRef;
    readonly cwd: string;
}
/** Require a live Agent/Session and resolve cwd from DSH's session services. */
export declare function fileCallContext(ctx: Context, exec: ToolExecutionContext): FileCallContext;
export declare function searchRoot(ctx: Context, exec: ToolExecutionContext): Promise<string>;
export declare function resolveSandboxPolicy(ctx: Context, session: SessionRef): SandboxExecutionPolicy;
/** The local backend canonicalizes targets, but relies on callers to enforce write roots. */
export declare function checkWriteTarget(fs: DshFilesystem, target: FsTarget, policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<void>;
/** Read-only operations still stay inside the DSH session's readable workspace. */
export declare function checkReadTarget(fs: DshFilesystem, target: FsTarget, policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<void>;
export declare function requireObject(value: unknown, toolName: string): Record<string, unknown>;
export declare function requireString(args: Record<string, unknown>, field: string, toolName: string): string;
export declare function optionalPositiveInteger(args: Record<string, unknown>, field: string, defaultValue: number, maxValue: number, toolName: string): number;
/** Read a bounded line window without buffering the entire file when streaming is available. */
export declare function readLineWindow(fs: DshFilesystem, target: FsTarget, info: FsInfo, exec: ToolExecutionContext, offset: number, limit: number, around?: string): Promise<{
    text: string;
    totalLines?: number;
    shown: number;
}>;
export {};
