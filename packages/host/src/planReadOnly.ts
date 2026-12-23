import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import {
  checkReadTarget,
  fileCallContext,
  resolveSandboxPolicy,
  type DshFilesystem,
  type FsDirEntry,
  type FsTarget,
  type SandboxExecutionPolicy,
  type ToolExecutionContext,
} from './tools/runtime.js';

const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_LINE_CHARS = 2000;
const MAX_MATCHES = 200;
const MAX_WALK_ENTRIES = 2000;
const MAX_DEPTH = 12;
const MAX_OUTPUT_CHARS = 24000;

export type PlanReadOnlyOperation =
  | { readonly kind: 'pwd' }
  | { readonly kind: 'ls'; readonly path?: string }
  | { readonly kind: 'head'; readonly path: string; readonly limit: number }
  | { readonly kind: 'grep'; readonly path: string; readonly pattern: string; readonly recursive: boolean; readonly ignoreCase: boolean; readonly lineNumbers: boolean }
  | { readonly kind: 'find'; readonly path: string; readonly pattern: string; readonly type?: 'file' | 'directory' };

const PLAN_READ_LIMIT = 120;
const PLAN_MAX_READ_LIMIT = 2000;

/** Tokenize plain words and complete single or double quoted arguments only. */
function planCommandTokens(command: string): string[] | undefined {
  if (/[\r\n\0;&|<>`$()]/u.test(command)) return undefined;
  const tokens: string[] = [];
  let index = 0;
  while (index < command.length) {
    while (/\s/u.test(command[index] ?? '')) index++;
    if (index >= command.length) break;
    const quote = command[index] === "'" || command[index] === '"' ? command[index] : undefined;
    if (quote !== undefined) {
      index++;
      const end = command.indexOf(quote, index);
      if (end < 0 || end === index) return undefined;
      tokens.push(command.slice(index, end));
      index = end + 1;
      if (index < command.length && !/\s/u.test(command[index] ?? '')) return undefined;
      continue;
    }
    const start = index;
    while (index < command.length && !/\s/u.test(command[index] ?? '')) {
      if (command[index] === "'" || command[index] === '"') return undefined;
      index++;
    }
    tokens.push(command.slice(start, index));
  }
  return tokens.length > 0 ? tokens : undefined;
}

export function parsePlanReadOnlyOperation(command: string): PlanReadOnlyOperation | undefined {
  const tokens = planCommandTokens(command.trim());
  if (tokens === undefined) return undefined;
  if (tokens.length === 1 && tokens[0]?.toLowerCase() === 'pwd') return { kind: 'pwd' };
  if (tokens.length === 1 && tokens[0]?.toLowerCase() === 'ls') return { kind: 'ls' };
  if (tokens.length === 2 && tokens[0]?.toLowerCase() === 'ls' && tokens[1]) {
    return { kind: 'ls', path: tokens[1] };
  }
  if (tokens.length === 2 && tokens[0]?.toLowerCase() === 'cat' && tokens[1]) {
    return { kind: 'head', path: tokens[1], limit: PLAN_READ_LIMIT };
  }
  if (tokens.length === 4 && tokens[0]?.toLowerCase() === 'head'
    && tokens[1] === '-n' && tokens[2] && tokens[3]) {
    const limit = Number(tokens[2]);
    if (Number.isSafeInteger(limit) && limit >= 1 && limit <= PLAN_MAX_READ_LIMIT) {
      return { kind: 'head', path: tokens[3], limit };
    }
  }
  if (tokens[0]?.toLowerCase() === 'grep') {
    let recursive = false, ignoreCase = false, lineNumbers = false, at = 1;
    while (at < tokens.length) {
      const flag = tokens[at]?.toLowerCase();
      if (flag === '-r' || flag === '-R' || flag === '--recursive') recursive = true;
      else if (flag === '-i' || flag === '--ignore-case') ignoreCase = true;
      else if (flag === '-n' || flag === '--line-number') lineNumbers = true;
      else if (flag === '-f' || flag === '--fixed-strings') { /* literal matching is always used */ }
      else if (flag === '--') { at++; break; }
      else if (flag?.startsWith('-')) return undefined;
      else break;
      at++;
    }
    const pattern = tokens[at++], path = tokens[at++];
    if (pattern && pattern.length <= 256 && path && at === tokens.length) {
      return { kind: 'grep', path, pattern, recursive, ignoreCase, lineNumbers };
    }
    return undefined;
  }
  if (tokens[0]?.toLowerCase() === 'find') {
    let at = 1, path = '.';
    if (tokens[at] && !tokens[at]?.startsWith('-')) path = tokens[at++]!;
    let pattern: string | undefined, type: 'file' | 'directory' | undefined;
    while (at < tokens.length) {
      const option = tokens[at++]?.toLowerCase();
      if (option === '-name' && pattern === undefined) pattern = tokens[at++];
      else if (option === '-type' && type === undefined) {
        const value = tokens[at++];
        if (value === 'f') type = 'file';
        else if (value === 'd') type = 'directory';
        else return undefined;
      } else return undefined;
    }
    if (pattern && pattern.length <= 256 && !/[\\/]/u.test(pattern) && !pattern.includes('\0')) {
      return { kind: 'find', path, pattern, ...(type ? { type } : {}) };
    }
  }
  return undefined;
}

export function isPlanReadOnlyBash(rawArgs: unknown): boolean {
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return false;
  const command = (rawArgs as Record<string, unknown>).command;
  return typeof command === 'string' && parsePlanReadOnlyOperation(command) !== undefined;
}

async function checkedTarget(fs: DshFilesystem, path: string, cwd: string, policy: SandboxExecutionPolicy, signal: AbortSignal) {
  const target = await fs.resolve(path, { cwd, signal });
  await checkReadTarget(fs, target, policy, signal);
  return target;
}

async function walk(
  fs: DshFilesystem,
  startPath: string,
  cwd: string,
  policy: Parameters<typeof checkReadTarget>[2],
  signal: AbortSignal,
  recursive: boolean,
): Promise<{ files: Array<{ target: FsTarget; info: NonNullable<Awaited<ReturnType<DshFilesystem['stat']>>> }>; directories: Array<{ target: FsTarget; info: NonNullable<Awaited<ReturnType<DshFilesystem['stat']>>> }>; truncated: boolean }> {
  const first = await checkedTarget(fs, startPath, cwd, policy, signal);
  const firstInfo = await fs.stat(first, signal);
  if (!firstInfo) throw new Error(`plan read: no such path: ${first.displayPath}`);
  const files: Array<{ target: FsTarget; info: NonNullable<typeof firstInfo> }> = [];
  const directories: Array<{ target: FsTarget; info: NonNullable<typeof firstInfo> }> = [];
  const visited = new Set<string>();
  const queue: Array<{ target: FsTarget; info: NonNullable<typeof firstInfo>; depth: number; path: string }> = [{ target: first, info: firstInfo, depth: 0, path: startPath }];
  let truncated = false, inspected = 0;
  while (queue.length) {
    signal.throwIfAborted();
    const row = queue.shift()!;
    if (row.info.type === 'file') files.push({ target: row.target, info: row.info });
    else if (row.info.type === 'directory') directories.push({ target: row.target, info: row.info });
    if (row.info.type !== 'directory' || !recursive) continue;
    if (row.depth >= MAX_DEPTH || !fs.listDir) { truncated = true; continue; }
    if (visited.has(row.target.targetKey)) continue;
    visited.add(row.target.targetKey);
    for (const entry of await fs.listDir(row.target, signal)) {
      signal.throwIfAborted();
      if (++inspected > MAX_WALK_ENTRIES) { truncated = true; queue.length = 0; break; }
      const child = await checkedTarget(fs, join(row.path, entry.name), cwd, policy, signal);
      if (!fs.contains(row.target, child)) continue;
      const info = await fs.stat(child, signal);
      if (!info || (entry.type !== info.type && entry.type !== 'other')) continue;
      if (info.type === 'directory' || info.type === 'file') queue.push({ target: child, info, depth: row.depth + 1, path: join(row.path, entry.name) });
    }
  }
  return { files, directories, truncated };
}

function globMatch(name: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'iu').test(name);
}

async function grepFile(
  fs: DshFilesystem, target: FsTarget, info: NonNullable<Awaited<ReturnType<DshFilesystem['stat']>>>,
  pattern: string, ignoreCase: boolean, lineNumbers: boolean, signal: AbortSignal,
): Promise<{ lines: string[]; truncated: boolean; bytes: number }> {
  const stream = await fs.streamText?.(target, signal);
  if (!stream && (info.size === undefined || info.size > MAX_READ_BYTES)) throw new Error(`grep: ${target.displayPath} requires a streaming DSH reader`);
  const chunks = stream ?? [await fs.readText(target, signal)];
  const lines: string[] = [];
  const needle = ignoreCase ? pattern.toLocaleLowerCase() : pattern;
  let line = '', lineNumber = 0, bytes = 0, truncated = false, lineTruncated = false;
  const finish = () => {
    lineNumber++;
    const visible = line.replace(/\r$/u, '');
    const comparable = ignoreCase ? visible.toLocaleLowerCase() : visible;
    if (comparable.includes(needle) && lines.length < MAX_MATCHES) {
      lines.push(`${lineNumbers ? `${lineNumber}:` : ''}${visible}${lineTruncated ? '… [line truncated]' : ''}`);
    }
    line = '';
    lineTruncated = false;
  };
  outer: for await (const chunk of chunks) {
    signal.throwIfAborted();
    const remaining = MAX_READ_BYTES - bytes;
    if (remaining <= 0) { truncated = true; break; }
    const chunkBytes = Buffer.byteLength(chunk);
    const scan = chunkBytes > remaining ? chunk.slice(0, remaining) : chunk;
    bytes += Math.min(chunkBytes, remaining);
    for (let at = 0; at < scan.length;) {
      const newline = scan.indexOf('\n', at);
      const end = newline < 0 ? scan.length : newline;
      const length = end - at;
      const room = MAX_LINE_CHARS - line.length;
      if (length > room) lineTruncated = true;
      if (room > 0 && length > 0) line += scan.slice(at, Math.min(end, at + room));
      if (newline < 0) break;
      finish();
      if (lines.length >= MAX_MATCHES) { truncated = true; break outer; }
      at = end + 1;
    }
    if (chunkBytes > remaining) { truncated = true; break; }
  }
  if (line || lineTruncated) finish();
  if (bytes >= MAX_READ_BYTES) truncated = true;
  return { lines, truncated, bytes };
}

export async function executePlanReadOnlyBash(
  ctx: Context,
  operation: PlanReadOnlyOperation,
  exec: ToolExecutionContext,
): Promise<string> {
  const { fs, session, cwd } = fileCallContext(ctx, exec);
  const sandboxPolicy = resolveSandboxPolicy(ctx, session);
  exec.signal.throwIfAborted();
  if (operation.kind === 'pwd') return `${cwd}\n[exit code: 0]`;
  if (operation.kind === 'ls') {
    const target = await checkedTarget(fs, operation.path ?? '.', cwd, sandboxPolicy, exec.signal);
    const info = await fs.stat(target, exec.signal);
    if (!info) throw new Error(`ls: no such path: ${target.displayPath}`);
    if (info.type !== 'directory' || !fs.listDir) throw new Error(`ls: not a directory: ${target.displayPath}`);
    const entries = await fs.listDir(target, exec.signal);
    const listing = entries.slice(0, 500);
    if (entries.length > 500) listing.push({ name: `… ${entries.length - 500} more entries`, type: 'other' });
    return `${listing.map(entry => entry.type === 'directory' ? `${entry.name}/` : entry.name).join('\n') || '(empty directory)'}\n[exit code: 0]`;
  }
  if (operation.kind === 'head') {
    const target = await checkedTarget(fs, operation.path, cwd, sandboxPolicy, exec.signal);
    const info = await fs.stat(target, exec.signal);
    if (!info) throw new Error(`head: no such file: ${target.displayPath}`);
    if (info.type !== 'file') throw new Error(`head: not a regular file: ${target.displayPath}`);
    const { readLineWindow } = await import('./tools/runtime.js');
    const window = await readLineWindow(fs, target, info, exec, 1, operation.limit);
    exec.signal.throwIfAborted();
    if ((await fs.stat(target, exec.signal))?.version !== info.version) throw new Error('Bash plan read: file changed while reading, retry');
    ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec);
    return `${window.text}\n[exit code: 0]`;
  }
  if (operation.kind === 'find') {
    const result = await walk(fs, operation.path, cwd, sandboxPolicy, exec.signal, true);
    const rows = [...(operation.type === 'directory' ? result.directories : operation.type === 'file' ? result.files : [...result.directories, ...result.files])]
      .filter(row => globMatch(row.target.displayPath.split(/[\\/]/u).at(-1) ?? '', operation.pattern))
      .map(row => row.target.displayPath);
    const output = rows.slice(0, 500);
    if (rows.length > 500 || result.truncated) output.push('… [search limit reached]');
    return `${output.join('\n') || '(no matches)'}\n[exit code: 0]`;
  }
  const result = await walk(fs, operation.path, cwd, sandboxPolicy, exec.signal, operation.recursive);
  if (!operation.recursive && result.files.length === 0) throw new Error('grep: directory requires -R');
  const output: string[] = [];
  let bytes = 0, truncated = result.truncated;
  for (const row of result.files) {
    exec.signal.throwIfAborted();
    if (bytes >= MAX_READ_BYTES * 4) { truncated = true; break; }
    const searched = await grepFile(fs, row.target, row.info, operation.pattern, operation.ignoreCase, operation.lineNumbers, exec.signal);
    bytes += searched.bytes;
    if (searched.lines.length) {
      output.push(`// ${row.target.displayPath}`, ...searched.lines);
      if (output.join('\n').length > MAX_OUTPUT_CHARS) { truncated = true; break; }
    }
    if (searched.truncated) { truncated = true; break; }
  }
  let text = output.length ? output.join('\n') : 'No matches.';
  if (text.length > MAX_OUTPUT_CHARS) text = `${text.slice(0, MAX_OUTPUT_CHARS)}…`;
  if (truncated) text += '\n… [search bounded; rerun on a narrower path]';
  return `${text}\n[exit code: 0]`;
}
