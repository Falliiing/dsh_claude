import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, dirname, basename, parse, sep } from 'node:path';
// GitHub is a source of untrusted static files. No git checkout, archive
// extraction, install hooks, authorization header or client-selected host.
const MiB = 1024 * 1024;
const MAX_SKILLS = 48, MAX_FILES = 128, MAX_FILE = 2 * MiB, MAX_BUNDLE = 8 * MiB;
const MAX_DOC = 128 * 1024, MAX_PREVIEW = 2 * MiB, MAX_TREE = 16000;
const TTL = 10 * 60_000;
const SHA = /^[a-f0-9]{40}$/;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(?:[ .]|$)/i;
const utf8 = new TextDecoder('utf-8', { fatal: true });
function requireValue(ok, message) { if (!ok)
    throw Error(message); }
function safeName(name) { return name.length <= 64 && NAME.test(name) && !DEVICE.test(name); }
function segment(s) {
    return s.length > 0 && s.length <= 180 && s.trim() === s && !/[.]$/.test(s) &&
        !/[\u0000-\u001f\u007f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/u.test(s) &&
        !DEVICE.test(s) && !/^\.git$/i.test(s) && !/^git~\d+$/i.test(s);
}
function safePath(path) {
    const parts = path.split('/');
    return path.length <= 1024 && parts.length <= 24 && parts.every(segment);
}
function parseSource(raw) {
    requireValue(typeof raw === 'string' && raw.length <= 2048 && !/[\\\u0000-\u001f\u007f?#]/.test(raw), '请粘贴公开的 GitHub 仓库、目录或 SKILL.md 链接。');
    // Validate the unnormalized path: URL would silently collapse /../ and /%2e%2e/.
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)(?:\/(tree|blob)\/(.+?))?\/?$/i.exec(raw.trim());
    requireValue(match, '仅支持 https://github.com 下的公开仓库、tree 目录及 blob 技能文件。');
    const [, owner, rawRepo, kind, tail] = match;
    const repo = rawRepo.replace(/\.git$/i, '');
    requireValue(/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner) && /^[a-z\d_.-]{1,100}$/i.test(repo) && !/^\.{1,2}$/.test(repo), '仓库地址无效。');
    const parts = tail ? tail.split('/').map(part => {
        let decoded;
        try {
            decoded = decodeURIComponent(part);
        }
        catch {
            throw Error('GitHub 链接编码无效。');
        }
        requireValue(segment(decoded) && !/%[a-f\d]{2}/i.test(decoded), 'GitHub 链接中含有不安全的路径。');
        return decoded;
    }) : [];
    const blob = kind?.toLowerCase() === 'blob';
    requireValue(!blob || (parts.length >= 2 && parts.at(-1) === 'SKILL.md'), 'blob 链接必须指向 SKILL.md。');
    requireValue(parts.length <= 24, 'GitHub 路径过深。');
    return { repo: `${owner}/${repo}`, parts, blob };
}
function existing(names, name) {
    for (const key of names)
        if (key.toLowerCase() === name || key.toLowerCase() === `${name}.md`)
            return true;
    return false;
}
function scalar(value) {
    value = value.trim();
    if (value.startsWith('"')) {
        try {
            const s = JSON.parse(value);
            return typeof s === 'string' ? s : '';
        }
        catch {
            return '';
        }
    }
    if (value.startsWith("'"))
        return value.endsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : '';
    return value.replace(/\s+#.*$/, '').trim();
}
// Accept a deliberately small frontmatter subset. Do not deserialize YAML
// tags, merge keys, templates or references from third-party instructions.
function metadata(content) {
    const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
    const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
    requireValue(lines[0].trimEnd() === '---' && end > 1 && end <= 500 && !content.includes('\0'), '缺少有效的 SKILL.md 文件头。');
    const fields = new Map();
    for (let i = 1; i < end; i++) {
        const line = lines[i];
        if (!line.trim() || /^\s|^#/.test(line))
            continue;
        const field = /^([\w-]+)\s*:(?:\s+(.*))?$/.exec(line);
        requireValue(field, '技能文件头含不支持的 YAML 字段。');
        const key = field[1];
        if (key !== 'name' && key !== 'description')
            continue;
        requireValue(!fields.has(key), '技能文件头中存在重复字段。');
        let value = (field[2] || '').trim();
        if (key === 'description') {
            const block = /^[>|][-+0-9]*$/.test(value);
            if (block)
                value = '';
            while (i + 1 < end && /^\s/.test(lines[i + 1]))
                value += ' ' + lines[++i].trim();
            value = block ? value.trim() : scalar(value);
        }
        else
            value = scalar(value);
        fields.set(key, value);
    }
    const name = fields.get('name') || '', description = (fields.get('description') || '').replace(/\s+/g, ' ').trim();
    requireValue(safeName(name), '技能名须为 1–64 位小写字母、数字和单连字符。');
    requireValue(description && !/^[!&*[{]/.test(description), '技能描述缺失或格式不受支持。');
    return { name, description: description.slice(0, 1024) };
}
async function download(url, max, signal, optional = false) {
    signal.throwIfAborted();
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'User-Agent': 'DSH-Workspace-Skill-Importer', Accept: url.startsWith('https://api.github.com/') ? 'application/vnd.github+json' : 'application/octet-stream' } });
    if (!response.ok || response.redirected || !response.body || Number(response.headers.get('content-length')) > max) {
        await response.body?.cancel().catch(() => { });
        if (optional && (response.status === 404 || response.status === 422))
            return;
        if (response.status === 403 || response.status === 429)
            throw Error('GitHub 拒绝了匿名访问或已达限额，请稍后再试。');
        if (!response.ok)
            throw Error(`无法读取公开的 GitHub 内容（HTTP ${response.status}）。`);
        throw Error('GitHub 响应为空、被重定向或超过大小限制。');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const next = await reader.read();
            signal.throwIfAborted();
            if (next.done)
                break;
            total += next.value.length;
            requireValue(total <= max, 'GitHub 响应超过大小限制。');
            chunks.push(Buffer.from(next.value));
        }
        return Buffer.concat(chunks, total);
    }
    finally {
        await reader.cancel().catch(() => { });
        reader.releaseLock();
    }
}
async function raw(repo, commit, file, signal) {
    const url = `https://raw.githubusercontent.com/${repo}/${commit}/${file.path.split('/').map(encodeURIComponent).join('/')}`;
    const data = await download(url, file.size, signal);
    requireValue(data && data.length === file.size && createHash('sha1').update(`blob ${file.size}\0`).update(data).digest('hex') === file.sha, 'GitHub 文件与固定提交不一致，已中止。请重新预览。');
    return data;
}
async function directory(url, signal) {
    const { repo, parts, blob } = parseSource(url);
    const base = `https://api.github.com/repos/${repo}`;
    const meta = JSON.parse(utf8.decode(await download(base, 256 * 1024, signal)));
    requireValue(meta?.private === false && typeof meta.default_branch === 'string' && meta.default_branch.split('/').every(segment), '仅支持有默认分支的公开 GitHub 仓库。');
    // Prefer an explicit ref. For a branch containing slashes try progressively
    // longer refs only when GitHub cannot resolve the first path component.
    for (let depth = 1; depth <= Math.max(1, Math.min(5, parts.length - (blob ? 1 : 0))); depth++) {
        const ref = parts.length ? parts.slice(0, depth).join('/') : meta.default_branch;
        const commitData = await download(`${base}/commits/${encodeURIComponent(ref)}?per_page=1`, MiB, signal, true);
        if (!commitData)
            continue;
        const info = JSON.parse(utf8.decode(commitData));
        const commit = info?.sha, treeId = info?.commit?.tree?.sha;
        requireValue(typeof commit === 'string' && SHA.test(commit) && typeof treeId === 'string' && SHA.test(treeId), 'GitHub 未提供有效的提交或目录标识。');
        if (SHA.test(ref.toLowerCase()))
            requireValue(commit === ref.toLowerCase(), 'GitHub 返回了不同的提交。');
        const tree = JSON.parse(utf8.decode(await download(`${base}/git/trees/${treeId}?recursive=1`, 6 * MiB, signal)));
        requireValue(tree?.sha === treeId && tree.truncated === false && Array.isArray(tree.tree) && tree.tree.length <= MAX_TREE, 'GitHub 目录不完整或超过扫描上限。');
        const entries = tree.tree;
        const seen = new Set();
        for (const e of entries) {
            requireValue(typeof e?.path === 'string' && !seen.has(e.path), 'GitHub 目录数据无效。');
            seen.add(e.path);
        }
        const scope = parts.slice(depth).join('/');
        const docs = entries.filter(e => blob ? e.path === scope : (e.path === 'SKILL.md' || e.path.endsWith('/SKILL.md')) && (!scope || e.path.startsWith(scope + '/')));
        requireValue(docs.length, '在指定位置没有找到 SKILL.md。');
        requireValue(docs.length <= MAX_SKILLS, `找到超过 ${MAX_SKILLS} 个技能，请粘贴更具体的 tree 目录或 SKILL.md 链接。`);
        return { repo, commit: commit, entries, docs };
    }
    throw Error('无法匹配公开的分支、标签或技能路径。请使用固定提交的链接重试。');
}
function bundle(entries, doc) {
    requireValue(safePath(doc.path), '不安全的技能路径。');
    requireValue(doc.type === 'blob' && ['100644', '100755'].includes(doc.mode), 'SKILL.md 必须是普通文件。');
    const prefix = doc.path.slice(0, -'SKILL.md'.length);
    const files = [];
    const seen = new Set();
    let bytes = 0;
    for (const e of entries) {
        if (!e.path.startsWith(prefix))
            continue;
        const part = e.path.slice(prefix.length);
        requireValue(safePath(part), '技能包含不安全的文件路径。');
        const key = part.normalize('NFC').toLowerCase();
        requireValue(!seen.has(key), '技能中有大小写或 Unicode 冲突的路径。');
        seen.add(key);
        if (e.type === 'tree' && e.mode === '040000')
            continue;
        requireValue(e.type === 'blob' && (e.mode === '100644' || e.mode === '100755'), '技能目录中包含符号链接、子模块或不支持的文件。');
        requireValue(part === 'SKILL.md' || !part.toLowerCase().endsWith('/skill.md'), '包含多个嵌套技能，请单独选择子技能。');
        requireValue(typeof e.sha === 'string' && SHA.test(e.sha) && Number.isSafeInteger(e.size) && e.size >= 0 && e.size <= MAX_FILE, '技能中存在无效文件或单个文件超过 2 MiB。');
        bytes += e.size;
        requireValue(bytes <= MAX_BUNDLE && files.length < MAX_FILES, '一个技能最多可导入 128 个文件，共 8 MiB。');
        files.push({ path: e.path, size: e.size, sha: e.sha });
    }
    requireValue(doc.size > 0 && doc.size <= MAX_DOC, 'SKILL.md 不能为空或超过 128 KiB。');
    return { files, bytes };
}
async function stat(path) {
    try {
        return await lstat(path);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return;
        throw error;
    }
}
async function checkRoot(root, create) {
    const anchor = parse(root).root;
    requireValue(root !== anchor, '不能将磁盘根目录作为技能目录。');
    let path = anchor;
    for (const part of root.slice(anchor.length).split(sep)) {
        path = join(path, part);
        let current = await stat(path);
        if (!current) {
            if (!create)
                return;
            try {
                await mkdir(path, { mode: 0o700 });
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
            }
            current = await stat(path);
        }
        requireValue(current?.isDirectory() && !current.isSymbolicLink(), '技能根目录包含链接或非目录路径。');
    }
    const canonical = await realpath(root);
    requireValue(canonical === root || (process.platform === 'win32' && canonical.toLowerCase() === root.toLowerCase()), '技能根目录已被重定向。');
}
async function exists(root, name, names) {
    return existing(names, name) || !!await stat(join(root, name)) || !!await stat(join(root, name + '.md'));
}
async function runLimited(parent, ms, work) {
    parent.throwIfAborted();
    const deadline = AbortSignal.timeout(ms);
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, deadline, controller.signal]);
    try {
        return await work(signal);
    }
    catch (error) {
        if (deadline.aborted)
            throw Error('访问 GitHub 超时，请重试。');
        parent.throwIfAborted();
        throw error;
    }
    finally {
        controller.abort();
    }
}
async function pool(items, work, signal) {
    const results = [];
    let cursor = 0;
    const worker = async () => { while (cursor < items.length) {
        signal.throwIfAborted();
        const i = cursor++;
        results[i] = await work(items[i]);
    } };
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
    return results;
}
export function createGithub(root) {
    requireValue(isAbsolute(root), '技能根目录必须使用绝对路径。');
    root = resolve(root);
    const plans = new Map();
    const key = (input) => JSON.stringify([input.url.trim(), input.commit, input.path, input.name]);
    const importing = new Set();
    return {
        async preview(url, existingNames, parent) {
            return runLimited(parent, 30000, async (signal) => {
                const { repo, commit, docs, entries } = await directory(url, signal);
                await checkRoot(root, false);
                const pending = new Map();
                const candidates = docs.map(doc => {
                    try {
                        return { doc, ...bundle(entries, doc) };
                    }
                    catch (e) {
                        return { doc, conflict: e instanceof Error ? e.message : '不支持的目录。' };
                    }
                });
                requireValue(candidates.reduce((n, c) => n + (c.files ? c.doc.size : 0), 0) <= MAX_PREVIEW, '技能预览超过 2 MiB，请指定更小的目录。');
                const skills = await pool(candidates, async ({ doc, files, bytes, conflict }) => {
                    const path = doc.path;
                    const fallback = { name: path.split('/').at(-2) || repo.split('/')[1], description: '', path, files: files?.length ?? 0, bytes: bytes ?? 0 };
                    if (!files)
                        return { ...fallback, conflict };
                    const data = await raw(repo, commit, doc, signal);
                    let content, fields;
                    try {
                        content = utf8.decode(data);
                        fields = metadata(content);
                    }
                    catch (e) {
                        return { ...fallback, conflict: e instanceof Error ? e.message : '无法解析技能文件。' };
                    }
                    const result = { ...fallback, ...fields, content };
                    if (await exists(root, fields.name, existingNames))
                        return { ...result, conflict: '同名技能已存在，无法覆盖。' };
                    pending.set(path, { repo, commit, path, name: fields.name, files, expires: Date.now() + TTL });
                    return result;
                }, signal);
                signal.throwIfAborted();
                for (const [id, plan] of plans)
                    if (plan.expires < Date.now())
                        plans.delete(id);
                for (const skill of skills) {
                    const plan = pending.get(skill.path);
                    if (!plan)
                        continue;
                    plans.set(key({ url, commit, name: skill.name, path: skill.path }), plan);
                    while (plans.size > 160)
                        plans.delete(plans.keys().next().value);
                }
                return { commit, skills };
            });
        },
        async install(input, existingNames, parent) {
            return runLimited(parent, 60000, async (signal) => {
                const { name, commit, path, url } = input;
                requireValue([name, commit, path, url].every(x => typeof x === 'string') && safeName(name) && SHA.test(commit) && safePath(path), '无效的技能安装参数。');
                const id = key(input), plan = plans.get(id);
                requireValue(plan && plan.expires > Date.now(), '预览已过期或安装参数发生变化，请重新预览。');
                requireValue(!importing.has(name), '该技能正在安装中。');
                importing.add(name);
                const dest = join(root, name);
                let stage;
                try {
                    await checkRoot(root, false);
                    requireValue(!await exists(root, name, existingNames), '同名技能已存在，无法覆盖。');
                    const blobs = await pool(plan.files, async (file) => raw(plan.repo, commit, file, signal), signal);
                    signal.throwIfAborted();
                    await checkRoot(root, true);
                    stage = await mkdtemp(join(root, '.github-preview-'));
                    const folder = join(stage, 'bundle');
                    await mkdir(folder, { mode: 0o700 });
                    // A nested staging directory is invisible to DSH's one-level scan.
                    for (const [i, file] of plan.files.entries()) {
                        signal.throwIfAborted();
                        const relative = file.path.slice(path.length - 'SKILL.md'.length);
                        const target = resolve(folder, relative);
                        requireValue(target.startsWith(folder + sep) && safePath(relative), '技能文件路径越界。');
                        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
                        requireValue(await realpath(dirname(target)) === dirname(target), '技能暂存目录已被重定向。');
                        await writeFile(target, blobs[i], { flag: 'wx', mode: 0o600, signal });
                    }
                    await checkRoot(root, false);
                    requireValue(await realpath(folder) === folder && !await exists(root, name, existingNames), '安装位置已改变或已有同名技能。');
                    signal.throwIfAborted();
                    await rename(folder, dest);
                    plans.delete(id);
                    return { name, path: join(dest, 'SKILL.md') };
                }
                finally {
                    importing.delete(name);
                    if (stage && dirname(stage) === root && /^\.github-preview-[a-z0-9]{6}$/i.test(basename(stage)) && await realpath(stage).catch(() => null) === stage) {
                        await rm(stage, { recursive: true, force: true, maxRetries: 2 });
                    }
                }
            });
        },
    };
}
//# sourceMappingURL=github.js.map