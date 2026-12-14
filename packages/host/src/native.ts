import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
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

const require = createRequire(import.meta.url);
let cached: NativeCore | undefined;
let lastError: unknown;
export function loadNative(): NativeCore | null {
  if (cached) return cached;
  try {
    const path = fileURLToPath(new URL('../../../crates/dsh-cc-core/index.js', import.meta.url));
    const core = require(path) as NativeCore;
    if (typeof core.fastGlob !== 'function' || typeof core.fastGrep !== 'function') throw new Error('Unsupported core');
    return cached = core;
  } catch (error) {
    lastError = error;
    return null;
  }
}

export function requireNative(): NativeCore {
  const core = loadNative();
  if (!core) {
    throw new Error(
      `当前平台 ${process.platform}-${process.arch} 没有可用的原生内核；请执行 npm run build:native 构建。`,
      { cause: lastError },
    );
  }
  return core;
}
