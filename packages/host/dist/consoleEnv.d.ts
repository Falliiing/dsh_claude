import type { Context } from '@deepseek-ai/cordis';
export type ConsoleStatus = 'ready' | 'sandbox' | 'missing' | 'error';
export interface ConsoleEntry {
    readonly id: string;
    readonly label: string;
    /** Human facing command name, also used to resolve the executable path. */
    readonly command: string;
    /** The exact argv this plugin ran, shown so a version is reproducible. */
    readonly probe: string;
    readonly status: ConsoleStatus;
    readonly version?: string;
    readonly path?: string;
    readonly detail?: string;
    readonly error?: string;
}
export interface ConsoleSnapshot {
    readonly platform: string;
    readonly arch: string;
    readonly detectedAt: string;
    readonly consoles: readonly ConsoleEntry[];
}
export interface ConsoleRunResult {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly missing: boolean;
}
export type ConsoleRunner = (command: string, args: readonly string[]) => Promise<ConsoleRunResult>;
export interface ConsoleProbe {
    detect(): Promise<ConsoleSnapshot>;
    peek(): ConsoleSnapshot | undefined;
    reset(): void;
}
export type PathCheck = (path: string) => Promise<boolean>;
export declare function createConsoleProbe(run?: ConsoleRunner, exists?: PathCheck): ConsoleProbe;
/** The single inventory every consumer shares. */
export declare const consoleProbe: ConsoleProbe;
/** Model facing facts. Empty text contributes nothing to an assembly. */
export declare function consolePromptText(snapshot: ConsoleSnapshot | undefined): string;
/** One line appended to a shell result, so a tool call also states the versions it ran against. */
export declare function consoleHint(command: string, snapshot: ConsoleSnapshot | undefined): string;
/**
 * Mount the read-only route and the model context where DSH provides the
 * matching services. Headless harnesses keep the plugin's tools untouched.
 */
export declare function registerConsoleRoute(ctx: Context, probe?: ConsoleProbe): void;
