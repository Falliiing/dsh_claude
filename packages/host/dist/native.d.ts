import type { DiffHunk, SearchMatch } from '@dsh-external/cc-shared';
export interface NativeCore {
    fastGlob(root: string, pattern: string, limit?: number): Promise<string[]>;
    fastGrep(root: string, regex: string, glob?: string, maxResults?: number): Promise<SearchMatch[]>;
    rebuildFileIndex(root: string, limit?: number): Promise<number>;
    fuzzyMatchFiles(query: string, limit?: number): string[];
    atomicEditAndDiff(filePath: string, oldStr: string, newStr: string, replaceAll?: boolean): Promise<DiffHunk[]>;
    createCheckpoint(sessionId: string, paths: string[]): Promise<string>;
    restoreCheckpoint(sessionId: string, checkpointId: string): Promise<string[]>;
    listCheckpoints(sessionId: string): Promise<string[]>;
    diffScreenBuffers(commands: Uint8Array, cols: number, rows: number): Buffer;
}
export declare function loadNative(): NativeCore | null;
export declare function requireNative(): NativeCore;
