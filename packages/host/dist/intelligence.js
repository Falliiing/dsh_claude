import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { checkReadTarget, resolveSandboxPolicy } from './tools/runtime.js';
const MAX_BYTES = 1024 * 1024;
const source = /\.[cm]?[jt]sx?$/i;
function invalidPath(path) {
    return !source.test(path) || path.length > 4096 || /[\0-\x1f]/.test(path) ||
        /^[\\/]{2}/.test(path) || path.replace(/^[a-z]:[\\/]/i, '').includes(':');
}
function fail(status, message) {
    return Response.json({ ok: false, error: { message } }, { status, headers: { 'cache-control': 'no-store' } });
}
// LSP client on a private Node MessagePort. No project commands, stdio process
// or listening socket. The HTTP caller cannot supply JSON-RPC methods or URIs.
class LanguageClient {
    root;
    worker;
    document;
    nextId = 1;
    ready = false;
    constructor(root) {
        this.root = root;
        this.worker = new Worker(new URL('./intelligenceWorker.js', import.meta.url), {
            workerData: { root }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16 },
        });
    }
    notify(method, params) {
        this.worker.postMessage({ jsonrpc: '2.0', method, params });
    }
    request(method, params, id) {
        this.worker.postMessage({ jsonrpc: '2.0', method, id, params });
    }
    closeDocument() {
        if (!this.document)
            return;
        this.notify('textDocument/didClose', { textDocument: { uri: this.document.uri } });
        this.document = undefined;
    }
    sync(uri, file, text) {
        if (uri !== this.document?.uri)
            this.closeDocument();
        if (!this.document) {
            const languageId = /\.[cm]?tsx?$/i.test(file) ? 'typescript' : 'javascript';
            this.document = { uri, version: 1, text };
            this.notify('textDocument/didOpen', {
                textDocument: { ...this.document, languageId: /x$/i.test(file) ? languageId + 'react' : languageId },
            });
        }
        else if (this.document.text !== text) {
            this.document.text = text;
            this.notify('textDocument/didChange', {
                textDocument: { uri, version: ++this.document.version }, contentChanges: [{ text }],
            });
        }
    }
    stop(graceful = false) {
        if (!graceful || !this.ready) {
            void this.worker.terminate();
            return;
        }
        this.closeDocument();
        const timeout = setTimeout(() => void this.worker.terminate(), 1000).unref();
        this.worker.once('exit', () => clearTimeout(timeout));
        this.worker.once('message', () => this.notify('exit'));
        this.request('shutdown', null, this.nextId++);
    }
    // Analyzer serializes calls. Only one request and its optional initialization
    // handshake can be in flight. Cancellation interrupts synchronous TS work.
    run(query, signal) {
        const thread = this.worker;
        const uri = pathToFileURL(query.file).href;
        return new Promise((resolve, reject) => {
            let id = this.nextId++;
            let truncated = false;
            const done = () => {
                clearTimeout(timeout);
                signal.removeEventListener('abort', abort);
                thread.off('message', message);
                thread.off('error', failure);
                thread.off('exit', failure);
            };
            const cancel = (reason) => { done(); reject(new Error(reason)); };
            const abort = () => cancel('代码分析已取消。');
            const failure = () => cancel('代码分析服务不可用或超出内存限制。');
            const timeout = setTimeout(() => cancel('代码分析超时，请缩小项目范围。'), 12000);
            const send = () => {
                this.sync(uri, query.file, query.text);
                const textDocument = { uri };
                this.request(query.method, query.position ? { textDocument, position: query.position } : { textDocument }, id);
            };
            const message = (response) => {
                if (response.jsonrpc !== '2.0')
                    return;
                if ('method' in response) {
                    if (response.method === '$/claudeTruncated' && response.params.id === id)
                        truncated = true;
                    return;
                }
                if (response.id !== id)
                    return;
                if ('error' in response)
                    return cancel(response.error.message);
                try {
                    if (!this.ready) {
                        if (!('capabilities' in response.result) || !response.result.capabilities.definitionProvider ||
                            !response.result.capabilities.diagnosticProvider)
                            return failure();
                        this.ready = true;
                        this.notify('initialized', {});
                        id = this.nextId++;
                        send();
                        return;
                    }
                    if ('capabilities' in response.result)
                        return failure();
                    const value = { truncated, diagnostics: [], definitions: [] };
                    if (Array.isArray(response.result)) {
                        value.definitions = response.result.map(({ uri, range }) => ({ path: fileURLToPath(uri), range }));
                    }
                    else
                        value.diagnostics = response.result.items;
                    done();
                    resolve(value);
                }
                catch {
                    failure();
                }
            };
            signal.addEventListener('abort', abort, { once: true });
            thread.on('message', message);
            thread.once('error', failure);
            thread.once('exit', failure);
            try {
                if (this.ready)
                    send();
                else
                    this.request('initialize', {
                        processId: process.pid, rootUri: pathToFileURL(this.root).href,
                        capabilities: { general: { positionEncodings: ['utf-16'] }, textDocument: { diagnostic: {}, definition: {} } },
                    }, id);
            }
            catch {
                failure();
            }
        });
    }
}
// One bounded server per plugin. A workspace change starts a new server so
// unsaved buffers and compiler state never cross the workspace boundary.
class Analyzer {
    client;
    idle;
    pending = 0;
    tail = Promise.resolve();
    close(graceful = false) {
        clearTimeout(this.idle);
        this.client?.stop(graceful);
        this.client = undefined;
    }
    run(query, signal) {
        if (this.pending >= 3)
            return Promise.reject(new Error('代码分析繁忙，请稍后重试。'));
        ++this.pending;
        const result = this.tail.then(async () => {
            signal.throwIfAborted();
            clearTimeout(this.idle);
            if (this.client?.root !== query.root)
                this.close();
            if (!this.client) {
                const client = this.client = new LanguageClient(query.root);
                const reset = () => { if (this.client === client)
                    this.client = undefined; };
                client.worker.once('exit', reset);
                client.worker.on('error', reset);
            }
            try {
                const value = await this.client.run(query, signal);
                this.idle = setTimeout(() => this.close(true), 15000);
                this.idle.unref();
                return value;
            }
            catch (error) {
                this.close();
                throw error;
            }
        });
        this.tail = result.then(() => { --this.pending; }, () => { --this.pending; });
        return result;
    }
}
async function analyze(ctx, engine, request, signal) {
    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        return fail(415, '请使用 JSON POST 请求。');
    }
    if (Number(request.headers.get('content-length')) > 7 * MAX_BYTES)
        return fail(413, '请求过大。');
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return fail(400, '无效的代码分析请求。');
    const { sessionId, method, path, text } = body;
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 ||
        typeof path !== 'string' || invalidPath(path) || typeof text !== 'string' || text.includes('\0') ||
        (method !== 'textDocument/definition' && method !== 'textDocument/diagnostic')) {
        return fail(400, '请在当前工作区打开 TypeScript 或 JavaScript 文件。');
    }
    if (Buffer.byteLength(text) > MAX_BYTES)
        return fail(413, '代码分析仅支持 1 MiB 以内的文件。');
    const pos = body.position;
    if (method === 'textDocument/definition' && (!pos || !Number.isSafeInteger(pos.line) || pos.line < 0 ||
        !Number.isSafeInteger(pos.character) || pos.character < 0 || pos.line > text.length || pos.character > text.length)) {
        return fail(400, '请指定有效的光标位置。');
    }
    const session = ctx.get('sessions')?.get(sessionId);
    const fs = ctx.get('fs');
    const directory = ctx.get('workingDirectory');
    if (!session || session.id !== sessionId || !fs?.processPath || directory?.host?.(session)) {
        return fail(403, '代码分析仅支持当前本地会话。');
    }
    const cwd = directory?.get(session) ?? session.header?.cwd;
    if (!cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd))
        return fail(403, '未找到本地工作区。');
    let root, file;
    try {
        signal.throwIfAborted();
        const workspace = await fs.resolve('.', { cwd, signal });
        const target = await fs.resolve(path, { cwd, signal });
        if (!fs.contains(workspace, target))
            throw Error();
        const policy = resolveSandboxPolicy(ctx, session);
        await checkReadTarget(fs, workspace, policy, signal);
        await checkReadTarget(fs, target, policy, signal);
        if ((await fs.stat(target, signal))?.type !== 'file')
            throw Error();
        root = fs.processPath(workspace);
        file = fs.processPath(target);
        if (!isAbsolute(root) || !isAbsolute(file) || invalidPath(file))
            throw Error();
    }
    catch {
        return fail(403, '无法访问工作区内的此文件。');
    }
    try {
        const value = await engine.run({ root, file, text, method,
            position: method === 'textDocument/definition' ? { line: pos.line, character: pos.character } : undefined }, signal);
        return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } });
    }
    catch (error) {
        return fail(503, signal.aborted ? '代码分析已取消。' : error instanceof Error ? error.message : '代码分析失败。');
    }
}
export function registerIntelligence(ctx) {
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['connection'], scope => {
        const connection = scope.get('connection');
        if (!connection?.fetch?.register)
            return;
        scope.effect(() => {
            const engine = new Analyzer();
            const lifetime = new AbortController();
            const unregister = connection.fetch.register({
                path: '/api/claude.intelligence', methods: ['POST'], requestBody: 'buffered',
                fetch: async (request) => {
                    if (lifetime.signal.aborted)
                        return fail(503, '代码分析服务已关闭。');
                    try {
                        return await analyze(scope, engine, request, AbortSignal.any([request.signal, lifetime.signal]));
                    }
                    catch {
                        return fail(503, '代码分析服务暂时不可用。');
                    }
                },
            });
            return () => { lifetime.abort(); engine.close(); void unregister(); };
        });
    });
}
//# sourceMappingURL=intelligence.js.map