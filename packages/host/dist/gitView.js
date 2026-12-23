import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { checkReadTarget, resolveSandboxPolicy } from './tools/runtime.js';
const run = promisify(execFile);
const limit = 30;
const local = (path) => isAbsolute(path) && !/^[\\/]{2}|[\x00-\x1f]/.test(path);
function response(status, value = null) {
    return Response.json({ value }, { status, headers: { 'cache-control': 'no-store' } });
}
function plain(text, size) {
    return text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, size).replace(/[\ud800-\udbff]$/, '');
}
function parse(stdout) {
    const rows = [];
    if (!stdout)
        return rows;
    const fields = stdout.split('\0');
    if (fields.pop() !== '' || fields.length % 4 || fields.length > limit * 4)
        throw Error('Invalid Git output');
    for (let i = 0; i < fields.length; i += 4) {
        const hash = fields[i], at = Number(fields[i + 1]) * 1000;
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash) || !Number.isSafeInteger(at) || Math.abs(at) > 8.64e15) {
            throw Error('Invalid Git record');
        }
        rows.push({ hash, at, label: plain(fields[i + 2], 100), title: plain(fields[i + 3], 300) });
    }
    return rows;
}
// Resolve against installed locations and absolute PATH entries only. Never
// let an executable in the opened project shadow the host Git installation.
async function executable(root, signal) {
    const windows = process.platform === 'win32';
    const dirs = (process.env.PATH ?? '').split(delimiter);
    if (windows)
        dirs.unshift(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd'));
    for (const directory of dirs) {
        signal.throwIfAborted();
        if (!local(directory))
            continue;
        const file = await realpath(join(directory, windows ? 'git.exe' : 'git')).catch(() => undefined);
        if (!file || !local(file))
            continue;
        const rel = relative(root, file);
        if (isAbsolute(rel) || /^\.\.[\\/]/.test(rel))
            return file;
    }
    throw Error('Git unavailable');
}
// Discard inherited Git redirects, disable lazy fetch and do not discover a
// parent repository if the workspace changes while the request is running.
async function list(root, kind, signal) {
    const env = {};
    for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'SYSTEMDRIVE'])
        env[name] = process.env[name];
    Object.assign(env, {
        LC_ALL: 'C', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0',
        GIT_CEILING_DIRECTORIES: dirname(root),
    });
    const args = [
        '--no-pager', '--no-optional-locks', '--no-replace-objects', '-C', root,
        '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false',
        ...(kind === 'log' ? ['log'] : ['stash', 'list']),
        '--no-show-signature', '--no-color', '--no-decorate', '--no-notes', '--max-count=' + limit,
        kind === 'log' ? '--format=%H%x00%ct%x00%an%x00%s' : '--format=%H%x00%ct%x00%gd%x00%gs', '-z',
    ];
    try {
        const { stdout } = await run(await executable(root, signal), args, {
            windowsHide: true, shell: false, env, signal, timeout: 6000, maxBuffer: 256 * 1024, encoding: 'utf8',
        });
        return parse(stdout);
    }
    catch (e) {
        const failure = e;
        if (kind === 'log' && failure.code === 128 && failure.stderr?.includes('does not have any commits yet'))
            return [];
        throw e;
    }
}
async function query(ctx, id, kind, signal) {
    const sessions = ctx.get('sessions');
    const session = sessions?.get(id);
    const directory = ctx.get('workingDirectory');
    const fs = ctx.get('fs');
    if (!session || session.id !== id || !fs?.processPath || directory?.host?.(session))
        return response(403);
    const cwd = directory?.get(session) ?? session.header?.cwd;
    if (!cwd || !local(cwd))
        return response(403);
    // Never let Git discover a repository above the approved workspace, or
    // follow a worktree gitfile / junction into unrelated history.
    let root;
    try {
        const workspace = await fs.resolve('.', { cwd, signal });
        const policy = resolveSandboxPolicy(ctx, session);
        await checkReadTarget(fs, workspace, policy, signal);
        root = fs.processPath(workspace);
        if (!local(root))
            return response(403);
        const path = join(root, '.git');
        const meta = await lstat(path).catch(() => undefined);
        if (!meta)
            return response(404);
        if (!meta.isDirectory() || meta.isSymbolicLink() || relative(path, await realpath(path)))
            return response(403);
        const git = await fs.resolve('.git', { cwd, signal });
        if (!fs.contains(workspace, git) || relative(path, fs.processPath(git)))
            return response(403);
        await checkReadTarget(fs, git, policy, signal);
        const redirected = await Promise.all(['commondir', 'objects/info/alternates', 'objects', 'refs', 'logs', 'config', 'HEAD'].map(async (name) => {
            const item = await lstat(join(path, name)).catch(error => {
                if (error.code !== 'ENOENT')
                    throw error;
            });
            return !!item && (name === 'commondir' || name === 'objects/info/alternates' || item.isSymbolicLink());
        }));
        if (redirected.some(Boolean))
            return response(403);
    }
    catch {
        return response(403);
    }
    signal.throwIfAborted();
    const value = await list(root, kind, signal);
    signal.throwIfAborted();
    const now = sessions?.get(id);
    if (!now || now.id !== id || directory?.host?.(now) || (directory?.get(now) ?? now.header?.cwd) !== cwd)
        return response(409);
    return response(200, value);
}
export function registerGitView(ctx) {
    ctx.inject?.(['connection'], scope => {
        const connection = scope.get('connection');
        if (!connection?.fetch?.register)
            return;
        scope.effect(() => {
            const lifetime = new AbortController();
            const busy = new Set();
            const unregister = connection.fetch.register({
                path: '/api/claude.git', methods: ['POST'], requestBody: 'buffered',
                async fetch(request) {
                    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
                        return response(415);
                    }
                    if (Number(request.headers.get('content-length')) > 2048)
                        return response(413);
                    const body = await request.json().catch(() => null);
                    if (!body || typeof body !== 'object' || Object.keys(body).length !== 2)
                        return response(400);
                    const { sessionId, kind } = body;
                    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || (kind !== 'log' && kind !== 'stash')) {
                        return response(400);
                    }
                    if (busy.size >= 3 || busy.has(sessionId))
                        return response(429);
                    busy.add(sessionId);
                    try {
                        const signal = AbortSignal.any([request.signal, lifetime.signal]);
                        signal.throwIfAborted();
                        return await query(scope, sessionId, kind, signal);
                    }
                    catch {
                        return response(503);
                    }
                    finally {
                        busy.delete(sessionId);
                    }
                },
            });
            return () => { lifetime.abort(); return unregister(); };
        });
    });
}
//# sourceMappingURL=gitView.js.map