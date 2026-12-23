import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { checkReadTarget, resolveSandboxPolicy } from './tools/runtime.js';
const pack = promisify(deflateRaw), unpack = promisify(inflateRaw);
const hash = (text) => createHash('sha256').update(text).digest('hex');
const FILE_LIMIT = 1024 * 1024;
const MAX_PER_SCOPE = 80, MAX_TOTAL = 480;
const TOTAL_LIMIT = 32 * 1024 * 1024; // compressed, base64-encoded data in the DSH profile table
const MAX_PENDING = 4 * FILE_LIMIT;
const recorders = new WeakMap();
/** Reuse the successful provider result. Never send the snapshots back to the model. */
export function rememberEdit(ctx, sessionId, change) {
    recorders.get(ctx)?.(sessionId, change);
}
function validPath(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
        !/[\0-\x1f]/.test(value) && !/^[\\/]{2}/.test(value) && !value.replace(/^[a-z]:[\\/]/i, '').includes(':') &&
        !/(?:^|[\\/])(?:\.git|\.ssh|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|[^\\/]+\.(?:pem|key|p12|pfx))(?:[\\/]|$)/i.test(value);
}
function parseRevision(raw) {
    const item = raw;
    if (!item || !validPath(item.path) || !isAbsolute(item.path) ||
        ![item.session, item.root, item.target, item.digest].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)) ||
        !Number.isSafeInteger(item.at) || item.at <= 0 || item.at > 8.64e15 ||
        !Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > FILE_LIMIT ||
        typeof item.data !== 'string' || item.data.length > FILE_LIMIT * 2 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(item.data) ||
        (item.version !== undefined && (typeof item.version !== 'string' || item.version.length > 512)) ||
        (item.source !== undefined && item.source !== 'tool' && item.source !== 'external')) {
        throw Error('Invalid local history record');
    }
    return item;
}
const spec = {
    name: 'claude_code_history', version: 1, layout: 'per-record', invalidRecords: 'backup-and-skip',
    tables: { revisions: { valueSchema: { parse: parseRevision } } },
};
function workspace(ctx, id) {
    const session = ctx.get('sessions')?.get(id);
    const directory = ctx.get('workingDirectory');
    const fs = ctx.get('fs');
    if (!fs?.processPath || !session || session.id !== id || directory?.host?.(session))
        return;
    const cwd = directory?.get(session) ?? session.header?.cwd;
    if (cwd && isAbsolute(cwd) && validPath(cwd))
        return { fs, session, cwd };
}
async function scopeOf(current, signal) {
    const base = await current.fs.resolve('.', { cwd: current.cwd, signal });
    return { ...current, owner: hash(current.session.id), root: hash(base.targetKey), base };
}
async function resolveFile(ctx, current, path, signal) {
    const { fs, session, cwd, base } = current;
    const file = await fs.resolve(path, { cwd, signal });
    if (!fs.contains(base, file))
        return;
    await checkReadTarget(fs, file, resolveSandboxPolicy(ctx, session), signal);
    const absolute = fs.processPath(file);
    if (!validPath(absolute) || !isAbsolute(absolute))
        return;
    const info = await fs.stat(file, signal);
    if (!info || info.type !== 'file')
        return;
    return { path: absolute, target: hash(file.targetKey), version: info.version };
}
const belongs = (item, scope) => item.session === scope.owner && item.root === scope.root;
function revisions(table) {
    return [...table.entries()].reverse().sort(([, a], [, b]) => b.at - a.at);
}
async function trim(table) {
    const remove = [], counts = new Map();
    let size = 0, kept = 0;
    for (const [id, row] of revisions(table)) {
        const key = row.session + row.root;
        const n = counts.get(key) ?? 0;
        if (n >= MAX_PER_SCOPE || kept >= MAX_TOTAL || size + row.data.length > TOTAL_LIMIT)
            remove.push(id);
        else {
            counts.set(key, n + 1);
            size += row.data.length;
            kept++;
        }
    }
    if (remove.length)
        await table.deleteMany(remove);
}
function response(status, value = null) {
    return Response.json({ value }, { status, headers: { 'cache-control': 'no-store' } });
}
/** DSH owns both the profile storage and the owner-only request transport.
 * The optional service stays cold until an actual edit or an explicit history request. */
export function registerHistory(ctx) {
    let purge;
    ctx.inject?.(['storageDomain', 'connection'], scope => {
        const storage = scope.get('storageDomain');
        const connection = scope.get('connection');
        if (!storage?.open || !connection?.fetch?.register)
            return;
        const open = () => storage.open(spec);
        const lifetime = new AbortController();
        let opened, last = Promise.resolve();
        let pending = 0, pendingBytes = 0, lastTime = 0, closed = false;
        const overflow = new Map();
        function run(work) {
            if (closed)
                return Promise.reject(Error('Local history closed'));
            const task = last.then(async () => {
                opened ??= open().catch(error => { opened = undefined; throw error; });
                return work((await opened).table('revisions'));
            });
            last = task.then(() => { }, () => { });
            return task;
        }
        function enqueue(id, { path, before, after }) {
            if (closed || before === after || !validPath(path))
                return;
            const texts = [before, after].filter((value) => typeof value === 'string' && value.length <= FILE_LIMIT && !value.includes('\0') && Buffer.byteLength(value) <= FILE_LIMIT);
            if (!texts.length)
                return;
            const bytes = texts.reduce((n, s) => n + Buffer.byteLength(s), 0);
            const key = `${id}\0${path}`;
            if (pending >= 64 || pendingBytes + bytes > MAX_PENDING) {
                // Keep the newest change for each path instead of silently dropping it.
                // The bounded overflow map is drained when an in-flight write finishes.
                overflow.set(key, { id, change: { path, before, after } });
                return;
            }
            // Capture the original cwd synchronously, before a later turn can move the session.
            const current = workspace(scope, id);
            if (!current)
                return;
            pending++;
            pendingBytes += bytes;
            void run(async (table) => {
                const signal = lifetime.signal;
                const owner = await scopeOf(current, signal);
                const destination = await resolveFile(scope, owner, path, signal);
                if (!destination)
                    return;
                // Consecutive edits share the previous 'after' as the next 'before'.
                // Avoid both a second compression and a second storage write.
                const existing = revisions(table);
                lastTime = Math.max(lastTime, existing[0]?.[1].at ?? 0);
                const latest = existing.find(([, r]) => belongs(r, owner) && r.target === destination.target)?.[1];
                let previous = latest?.digest;
                for (const text of texts) {
                    const digest = hash(text);
                    if (previous === digest)
                        continue;
                    const data = (await pack(Buffer.from(text), { level: 1 })).toString('base64');
                    lastTime = Math.max(Date.now(), lastTime + 1);
                    await table.put(randomUUID(), { ...destination, session: owner.owner, root: owner.root, digest,
                        data, bytes: Buffer.byteLength(text), at: lastTime, source: 'tool' });
                    previous = digest;
                }
                await trim(table);
            }).catch(() => scope.logger('claude-history').warn('无法记录本地文件历史，文件编辑已完成。'))
                .finally(() => {
                pending--;
                pendingBytes -= bytes;
                if (!closed && overflow.size && pending < 64 && pendingBytes < MAX_PENDING) {
                    const next = overflow.values().next().value;
                    if (next) {
                        overflow.delete(`${next.id}\0${next.change.path}`);
                        enqueue(next.id, next.change);
                    }
                }
            });
        }
        const record = (id, change) => {
            try {
                enqueue(id, change);
            }
            catch { /* Optional history must not turn an applied edit into a failure. */ }
        };
        scope.on('tools/result', (exec, result) => {
            if (exec.host !== undefined || !exec.agent || result.isError || !result.value)
                return;
            if (/^(?:edit|write)$/i.test(exec.name))
                record(exec.agent.id, result.value);
            else if (exec.name === 'apply_patch' && Array.isArray(result.value.operations)) {
                for (const op of result.value.operations) {
                    // DSH may report a failed move whose destination was already written.
                    if (!['completed', 'failed'].includes(op.status) || !Array.isArray(op.changes))
                        continue;
                    for (const change of op.changes)
                        record(exec.agent.id, change);
                }
            }
        });
        scope.effect(() => {
            const unregister = connection.fetch.register({
                path: '/api/claude.history', methods: ['POST'], requestBody: 'buffered',
                async fetch(request) {
                    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
                        return response(415);
                    }
                    try {
                        const body = await request.json();
                        if (!body || typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 256)
                            return response(400);
                        const current = workspace(scope, body.sessionId);
                        if (!current)
                            return response(403);
                        const signal = request.signal;
                        return await run(async (table) => {
                            signal.throwIfAborted();
                            const now = workspace(scope, current.session.id);
                            if (!now || now.cwd !== current.cwd)
                                return response(409);
                            const owner = await scopeOf(now, signal);
                            try {
                                await checkReadTarget(now.fs, owner.base, resolveSandboxPolicy(scope, now.session), signal);
                            }
                            catch {
                                return response(403);
                            }
                            if (body.action === 'scan') {
                                const currentRows = revisions(table).filter(([, row]) => belongs(row, owner));
                                const latest = new Map();
                                for (const [, row] of currentRows)
                                    if (!latest.has(row.target))
                                        latest.set(row.target, row);
                                let added = 0;
                                for (const row of latest.values()) {
                                    const file = await resolveFile(scope, owner, row.path, signal);
                                    if (!file || (row.version && row.version === file.version))
                                        continue;
                                    const info = await now.fs.stat(await now.fs.resolve(row.path, { cwd: now.cwd, signal }), signal);
                                    if (!info || info.type !== 'file' || (info.size !== undefined && info.size > FILE_LIMIT))
                                        continue;
                                    const text = await now.fs.readText(await now.fs.resolve(row.path, { cwd: now.cwd, signal }), signal);
                                    if (text.includes('\0') || Buffer.byteLength(text) > FILE_LIMIT)
                                        continue;
                                    const digest = hash(text);
                                    if (digest === row.digest)
                                        continue;
                                    const data = (await pack(Buffer.from(text), { level: 1 })).toString('base64');
                                    lastTime = Math.max(Date.now(), lastTime + 1);
                                    await table.put(randomUUID(), { ...file, session: owner.owner, root: owner.root, digest,
                                        data, bytes: Buffer.byteLength(text), at: lastTime, source: 'external' });
                                    added++;
                                }
                                if (added)
                                    await trim(table);
                                return response(200, { added, entries: revisions(table).filter(([, row]) => belongs(row, owner))
                                        .map(([id, { path, at, bytes, source }]) => ({ id, path, at, bytes, source })) });
                            }
                            if (body.action === 'list') {
                                return response(200, revisions(table).filter(([, row]) => belongs(row, owner))
                                    .map(([id, { path, at, bytes, source }]) => ({ id, path, at, bytes, source })));
                            }
                            if (body.action === 'clear' && body.confirm === true) {
                                const ids = revisions(table).filter(([, row]) => belongs(row, owner)).map(([key]) => key);
                                if (!ids.length || ids[0] !== body.head)
                                    return response(409);
                                signal.throwIfAborted();
                                if (ids.length)
                                    await table.deleteMany(ids);
                                return response(200, []);
                            }
                            if (body.action !== 'read' || typeof body.id !== 'string')
                                return response(400);
                            const item = table.get(body.id);
                            if (!item || !belongs(item, owner))
                                return response(404);
                            const file = await resolveFile(scope, owner, item.path, signal);
                            if (!file || file.target !== item.target)
                                return response(403);
                            const data = await unpack(Buffer.from(item.data, 'base64'), { maxOutputLength: FILE_LIMIT }).catch(() => undefined);
                            if (!data)
                                return response(422);
                            const text = data.toString('utf8');
                            if (data.length !== item.bytes || hash(text) !== item.digest)
                                return response(422);
                            signal.throwIfAborted();
                            return response(200, { path: file.path, text });
                        });
                    }
                    catch {
                        return response(503);
                    }
                },
            });
            recorders.set(ctx, record);
            purge = async (id) => {
                const session = hash(id);
                await run(async (table) => {
                    const ids = [...table.entries()].filter(([, r]) => r.session === session).map(([key]) => key);
                    if (ids.length)
                        await table.deleteMany(ids);
                });
            };
            return async () => {
                closed = true;
                recorders.delete(ctx);
                purge = undefined;
                await unregister();
                await last;
                lifetime.abort();
                await (await opened)?.close();
            };
        });
    });
    return async (id) => {
        if (!purge)
            throw Error('Local history unavailable');
        await purge(id);
    };
}
//# sourceMappingURL=history.js.map