import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import type TS from 'typescript-host';

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
export interface Query {
  root: string;
  file: string;
  text: string;
  method: 'textDocument/definition' | 'textDocument/diagnostic';
  position?: Position;
}
export interface Analysis {
  definitions: { path: string; range: Range }[];
  diagnostics: { range: Range; severity: number; source: 'ts'; code: number; message: string }[];
  truncated: boolean;
}

// Never resolve the compiler through the session's dependencies or load a
// project's plugins. The standalone bundle carries the exact build compiler.
const vendor = fileURLToPath(new URL('../vendor/typescript.cjs', import.meta.url));
const compiler = existsSync(vendor) ? vendor :
  fileURLToPath(new URL('../../../node_modules/typescript-host/lib/typescript.js', import.meta.url));
const ts = createRequire(import.meta.url)(compiler) as typeof TS;
const lib = realpathSync.native(dirname(compiler));
const same = (a: string, b: string) => relative(a, b) === '';
function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}
const caseSensitive = process.platform !== 'win32';
const isLib = (path: string) => same(dirname(path), lib) && /^lib(?:\.[a-z0-9.]+)?\.d\.ts$/i.test(basename(path));
const cacheKey = (path: string) => caseSensitive ? path : path.toLowerCase();

function analyze({ root, file, text, method, position }: Query): Analysis {
  root = realpathSync.native(root);
  file = realpathSync.native(file);
  if (!inside(root, file)) throw Error();
  const result: Analysis = { definitions: [], diagnostics: [], truncated: false };
  const contents = new Map<string, string>([[cacheKey(file), text]]);
  const paths = new Map<string, string | undefined>();
  let budget = 16 * 1024 * 1024;
  // This is the only project filesystem adapter provided to the compiler. No
  // directory walks, package installation, emit, tsserver or project processes.
  function local(name: string) {
    if (name.length > 4096 || /^[\\/]{2}/.test(name) || /[\0-\x1f:]/.test(name.replace(/^[a-z]:[\\/]/i, ''))) return;
    const path = resolve(root, name);
    if (!inside(root, path) && !isLib(path) && !same(path, lib)) return;
    if (paths.has(path)) return paths.get(path);
    if (paths.size >= 16000) { result.truncated = true; return; }
    let target: string | undefined;
    try {
      const canonical = realpathSync.native(path);
      if (inside(root, canonical) || (same(path, canonical) && (isLib(canonical) || same(lib, canonical)))) {
        target = canonical;
      }
    } catch { /* A missing module is a normal compiler lookup. */ }
    paths.set(path, target);
    return target;
  }
  function readFile(name: string) {
    const target = local(name);
    if (!target || !/\.(?:[cm]?[jt]sx?|json)$/i.test(target)) return;
    const key = cacheKey(target);
    if (contents.has(key)) return contents.get(key);
    try {
      const stat = statSync(target);
      if (!stat.isFile()) return;
      if (stat.size > Math.min(2 * 1024 * 1024, budget) || contents.size >= 600) {
        result.truncated = true;
        return;
      }
      budget -= stat.size;
      const value = readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
      contents.set(key, value);
      return value;
    } catch { return; }
  }
  function stat(name: string) {
    const target = local(name);
    if (!target) return;
    try { return statSync(target); } catch { return; }
  }
  const files = {
    fileExists: (name: string) => !!stat(name)?.isFile(),
    directoryExists: (name: string) => !!stat(name)?.isDirectory(),
    realpath: (name: string) => local(name) ?? name,
    readFile,
    getDirectories: () => [],
    readDirectory: () => [],
  };
  // Respect the nearest project options (including paths, baseUrl, and
  // extended JSON configs), but only analyze the active buffer and its imports.
  let settings: TS.CompilerOptions = {};
  for (let dir = dirname(file); inside(root, dir); dir = dirname(dir)) {
    const config = ['tsconfig.json', 'jsconfig.json'].map(name => join(dir, name)).find(files.fileExists);
    if (config) {
      const loaded = ts.readConfigFile(config, readFile);
      if (loaded.error) result.truncated = true;
      else {
        const parsed = ts.parseJsonConfigFileContent(loaded.config, { ...files, useCaseSensitiveFileNames: caseSensitive }, dir, {}, config);
        settings = parsed.options;
        if (parsed.errors.some(error => error.code !== 18003)) result.truncated = true;
      }
      break;
    }
    if (same(root, dir)) break;
  }
  const options: TS.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve,
    ...settings, allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true,
    plugins: [], traceResolution: false, types: settings.types ?? [],
  };
  if (options.moduleResolution === undefined && options.module === ts.ModuleKind.ESNext) {
    options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  }
  const host: TS.LanguageServiceHost = {
    ...files,
    useCaseSensitiveFileNames: () => caseSensitive,
    getCompilationSettings: () => options,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: settings => join(lib, ts.getDefaultLibFileName(settings)),
    getScriptFileNames: () => [file],
    getScriptVersion: () => '1',
    getScriptSnapshot(name) {
      const source = readFile(name);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
  };
  const service = ts.createLanguageService(host);
  try {
    const program = service.getProgram();
    const document = program?.getSourceFile(file);
    if (!document) throw Error();
    function range(source: TS.SourceFile, start: number, length: number): Range {
      return { start: source.getLineAndCharacterOfPosition(start), end: source.getLineAndCharacterOfPosition(start + length) };
    }
    if (method === 'textDocument/definition' && position) {
      const starts = document.getLineStarts();
      const start = starts[position.line];
      if (start === undefined || position.character > document.getLineEndOfPosition(start) - start) throw Error();
      for (const definition of service.getDefinitionAtPosition(file, start + position.character) ?? []) {
        if (result.definitions.length >= 32) { result.truncated = true; break; }
        const path = local(definition.fileName);
        const source = program?.getSourceFile(definition.fileName);
        if (!path || !source || !inside(root, path) || isLib(path)) continue;
        result.definitions.push({ path, range: range(source, definition.textSpan.start, definition.textSpan.length) });
      }
    } else {
      for (const diagnostic of [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)]) {
        if (result.diagnostics.length >= 100) { result.truncated = true; break; }
        const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
        if (message.length > 2000) result.truncated = true;
        const severity = diagnostic.category === ts.DiagnosticCategory.Error ? 1 :
          diagnostic.category === ts.DiagnosticCategory.Warning ? 2 : diagnostic.category === ts.DiagnosticCategory.Suggestion ? 4 : 3;
        result.diagnostics.push({ range: range(document, diagnostic.start ?? 0, diagnostic.length ?? 0),
          severity, source: 'ts', code: diagnostic.code, message: message.slice(0, 2000) });
      }
    }
    return result;
  } finally { service.dispose(); }
}

// The MessagePort preserves JSON-RPC message boundaries. Keep the protocol on
// the private port, including standard Location[] and FullDocumentDiagnosticReport.
// Truncation is optional metadata for our client and never changes either shape.
type Id = number | string;
const capabilities = {
  positionEncoding: 'utf-16', textDocumentSync: { openClose: true, change: 1 },
  definitionProvider: true, diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
} as const;
type Result = { capabilities: typeof capabilities } | { uri: string; range: Range }[]
  | { kind: 'full'; items: Analysis['diagnostics'] };
export type RpcReply = { jsonrpc: '2.0' } & (
  | { id: Id; result: Result }
  | { id: Id; error: { code: number; message: string } }
  | { method: '$/claudeTruncated'; params: { id: Id } }
);
interface Message {
  jsonrpc: string;
  id?: Id;
  method: string;
  params?: {
    rootUri?: string;
    textDocument?: { uri: string; text?: string; version?: number };
    contentChanges?: { text: string; range?: unknown }[];
    position?: Position;
  };
}

function serve(port: NonNullable<typeof parentPort>, root: string) {
  // Bind the compiler root to the host-validated value, never to an arbitrary
  // initialize parameter. The host synchronizes exactly one open editor.
  const rootUri = pathToFileURL(root).href;
  let state: 'new' | 'starting' | 'ready' | 'stopped' = 'new';
  let document: { uri: string; file: string; version: number; text: string } | undefined;
  const validText = (value: unknown): value is string =>
    typeof value === 'string' && !value.includes('\0') && Buffer.byteLength(value) <= 1024 * 1024;
  function dispatch(message: Message) {
    const { id, method, params } = message;
    const error = (code: number, message: string) => {
      if (id !== undefined) port.postMessage({ jsonrpc: '2.0', id, error: { code, message } });
    };
    const result = (result: Result | null) => port.postMessage({ jsonrpc: '2.0', id, result });
    if (message.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, '无效的 JSON-RPC 请求。');
    if (method === 'exit' && id === undefined) { port.close(); return; }
    if (state === 'stopped') return error(-32600, '语言服务已关闭。');
    if (method === 'initialize' && id !== undefined) {
      if (state !== 'new') return error(-32600, '语言服务已经初始化。');
      if (params?.rootUri !== rootUri) return error(-32602, '工作区不匹配。');
      state = 'starting';
      return result({ capabilities });
    }
    if (method === 'initialized' && id === undefined && state === 'starting') { state = 'ready'; return; }
    if (state !== 'ready') return error(-32002, '请先初始化语言服务。');
    if (method === 'shutdown' && id !== undefined) {
      state = 'stopped';
      document = undefined;
      return result(null);
    }

    const item = params?.textDocument;
    if (id === undefined) {
      if (!item || typeof item.uri !== 'string') return;
      if (method === 'textDocument/didOpen') {
        document = undefined;
        if (!Number.isSafeInteger(item.version) || !validText(item.text)) return;
        const file = fileURLToPath(item.uri);
        if (!inside(root, file) || !/\.[cm]?[jt]sx?$/i.test(file) || /^[\\/]{2}/.test(file) ||
            /[\0-\x1f:]/.test(file.replace(/^[a-z]:[\\/]/i, ''))) return;
        document = { uri: item.uri, file, version: item.version!, text: item.text };
      } else if (document && item.uri === document.uri) {
        if (method === 'textDocument/didClose') document = undefined;
        else if (method === 'textDocument/didChange') {
          if (!Number.isSafeInteger(item.version) || item.version! <= document.version) return;
          const changes = params?.contentChanges;
          if (!changes?.length || changes.some(change => change.range !== undefined || !validText(change.text))) {
            document = undefined;
            return;
          }
          document.version = item.version!;
          document.text = changes[changes.length - 1].text;
        }
      }
      return;
    }
    if (method !== 'textDocument/diagnostic' && method !== 'textDocument/definition') {
      return error(-32601, '不支持的语言服务请求。');
    }
    if (!document || document.uri !== item?.uri) return error(-32602, '请先打开工作区内的文档。');
    const position = params?.position;
    if (method === 'textDocument/definition' && (!position || !Number.isSafeInteger(position.line) ||
        position.line < 0 || !Number.isSafeInteger(position.character) || position.character < 0)) {
      return error(-32602, '请指定有效的光标位置。');
    }
    const value = analyze({ root, file: document.file, text: document.text, method, position });
    if (value.truncated) port.postMessage({ jsonrpc: '2.0', method: '$/claudeTruncated', params: { id } });
    if (method === 'textDocument/diagnostic') return result({ kind: 'full', items: value.diagnostics });
    return result(value.definitions.map(({ path, range }) => ({ uri: pathToFileURL(path).href, range })));
  }
  port.on('message', (message: Message) => {
    try { dispatch(message); }
    catch {
      if (message?.id !== undefined) port.postMessage({ jsonrpc: '2.0', id: message.id,
        error: { code: -32603, message: '无法分析此文档，请检查文件和光标位置。' } });
    }
  });
}
if (parentPort) serve(parentPort, workerData.root);
