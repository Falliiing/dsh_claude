/** Require a live Agent/Session and resolve cwd from DSH's session services. */
export function fileCallContext(ctx, exec) {
    if (exec.agent === undefined)
        throw new Error('filesystem tool requires a calling DSH Agent');
    const sessions = ctx.get('sessions');
    const session = sessions?.get(exec.agent.id);
    if (session === undefined)
        throw new Error('filesystem tool requires the live DSH session service');
    const fs = ctx.get('fs');
    if (fs === undefined)
        throw new Error('filesystem tool unavailable: DSH fs service is not mounted');
    const workingDirectory = ctx.get('workingDirectory');
    if (workingDirectory?.host?.(session))
        throw new Error('Use DSH workspace tools for a remote execution host');
    let cwd = workingDirectory?.get(session) ?? session.header?.cwd;
    if (cwd === undefined) {
        const policy = ctx.get('sandboxPolicy');
        cwd = policy?.workspaceRoot;
    }
    if (cwd === undefined || cwd.length === 0) {
        throw new Error('filesystem tool unavailable: no DSH session working directory is available');
    }
    return { fs, session, cwd };
}
export async function searchRoot(ctx, exec) {
    exec.signal.throwIfAborted();
    const { fs, cwd } = fileCallContext(ctx, exec);
    if (!fs.processPath)
        throw new Error('Native search requires a local filesystem');
    return fs.processPath(await fs.resolve('.', { cwd, signal: exec.signal }));
}
export function resolveSandboxPolicy(ctx, session) {
    const service = ctx.get('sandboxPolicy');
    if (service === undefined) {
        throw new Error('file mutation refused: DSH sandboxPolicy service is not mounted');
    }
    return service.resolve({ session });
}
/** The local backend canonicalizes targets, but relies on callers to enforce write roots. */
export async function checkWriteTarget(fs, target, policy, signal) {
    if (policy.mode === 'danger-full-access')
        return;
    if (policy.mode === 'read-only')
        throw new Error('Edit refused: read-only sandbox');
    if (policy.mode === 'workspace-write') {
        for (const root of [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])]) {
            signal.throwIfAborted();
            if (fs.contains(await fs.resolve(root, { signal }), target))
                return;
        }
    }
    throw new Error('Edit refused: file outside the writable workspace');
}
export function requireObject(value, toolName) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`${toolName}: arguments must be an object`);
    }
    return value;
}
export function requireString(args, field, toolName) {
    const value = args[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new TypeError(`${toolName}: ${field} must be a non-empty string`);
    }
    return value;
}
export function optionalPositiveInteger(args, field, defaultValue, maxValue, toolName) {
    const value = args[field] ?? defaultValue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maxValue) {
        throw new TypeError(`${toolName}: ${field} must be an integer from 1 to ${maxValue}`);
    }
    return value;
}
/** Read a bounded line window without buffering the entire file when streaming is available. */
export async function readLineWindow(fs, target, info, exec, offset, limit) {
    const stream = fs.streamText === undefined
        ? undefined
        : await fs.streamText(target, exec.signal);
    if (stream === undefined) {
        const maxFallbackBytes = 4 * 1024 * 1024;
        if (info.size !== undefined && info.size > maxFallbackBytes) {
            throw new Error(`cannot read "${target.displayPath}": the DSH filesystem backend has no streaming reader for this large file`);
        }
        const content = await fs.readText(target, exec.signal);
        const lines = content.split(/\r?\n/);
        if (lines.at(-1) === '')
            lines.pop();
        return renderWindow(lines, target.displayPath, offset, limit);
    }
    const selected = [];
    let totalLines = 0;
    let current = '';
    let lineTruncated = false;
    const maxLineLength = 2000;
    const acceptLine = () => {
        totalLines += 1;
        if (totalLines >= offset && totalLines < offset + limit) {
            selected.push(`${totalLines}\t${current.replace(/\r$/, '')}${lineTruncated ? '… [line truncated]' : ''}`);
        }
        current = '';
        lineTruncated = false;
    };
    for await (const chunk of stream) {
        exec.signal.throwIfAborted();
        for (const char of chunk) {
            if (char === '\n') {
                acceptLine();
            }
            else {
                if (current.length < maxLineLength)
                    current += char;
                else
                    lineTruncated = true;
            }
        }
    }
    if (current.length > 0 || lineTruncated)
        acceptLine();
    const shown = selected.length;
    const lines = selected.join('\n');
    const endLine = shown === 0 ? offset - 1 : Math.min(totalLines, offset + shown - 1);
    const footer = endLine < totalLines
        ? `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`
        : `(End of file - total ${totalLines} lines)`;
    return {
        text: `// ${target.displayPath}\n${lines}${lines.length > 0 ? '\n' : ''}${footer}`,
        totalLines,
        shown,
    };
}
function renderWindow(lines, path, offset, limit) {
    const selected = lines.slice(offset - 1, offset - 1 + limit).map((line, index) => {
        const clipped = line.length > 2000 ? `${line.slice(0, 2000)}… [line truncated]` : line;
        return `${offset + index}\t${clipped}`;
    });
    const totalLines = lines.length;
    const endLine = selected.length === 0 ? offset - 1 : Math.min(totalLines, offset + selected.length - 1);
    const footer = endLine < totalLines
        ? `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`
        : `(End of file - total ${totalLines} lines)`;
    const body = selected.join('\n');
    return { text: `// ${path}\n${body}${body.length > 0 ? '\n' : ''}${footer}`, totalLines, shown: selected.length };
}
//# sourceMappingURL=runtime.js.map