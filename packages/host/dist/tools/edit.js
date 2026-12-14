import { checkWriteTarget, fileCallContext, requireObject, requireString, resolveSandboxPolicy, } from './runtime.js';
function splitLines(value) {
    if (!value)
        return [];
    const lines = value.split(/\r\n|[\n\r]/);
    if (/(?:\r\n|[\n\r])$/.test(value))
        lines.pop();
    return lines;
}
/** Count the minimal line-based edit between the actual file snapshots. */
function countLineChanges(before, after) {
    const oldLines = splitLines(before);
    const newLines = splitLines(after);
    let oldStart = 0;
    let newStart = 0;
    while (oldStart < oldLines.length && newStart < newLines.length && oldLines[oldStart] === newLines[newStart]) {
        oldStart++;
        newStart++;
    }
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > oldStart && newEnd > newStart && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
        oldEnd--;
        newEnd--;
    }
    const oldCount = oldEnd - oldStart;
    const newCount = newEnd - newStart;
    if (oldCount === 0)
        return { added: newCount, removed: 0 };
    if (newCount === 0)
        return { added: 0, removed: oldCount };
    // Myers' algorithm: d is the minimal number of inserted plus deleted lines.
    // Together with the line-count delta, that determines each side's total without a backtrack matrix.
    const max = oldCount + newCount;
    const offset = max;
    const furthest = new Array(2 * max + 2).fill(-1);
    furthest[offset + 1] = 0;
    for (let d = 0; d <= max; d++) {
        for (let diagonal = -d; diagonal <= d; diagonal += 2) {
            const index = offset + diagonal;
            let x = diagonal === -d || (diagonal !== d && furthest[index - 1] < furthest[index + 1])
                ? furthest[index + 1]
                : furthest[index - 1] + 1;
            let y = x - diagonal;
            while (x < oldCount && y < newCount && oldLines[oldStart + x] === newLines[newStart + y]) {
                x++;
                y++;
            }
            furthest[index] = x;
            if (x >= oldCount && y >= newCount) {
                return { added: (d + newCount - oldCount) / 2, removed: (d + oldCount - newCount) / 2 };
            }
        }
    }
    throw new Error('Edit: failed to calculate line changes');
}
export function createEditTool(ctx, state) {
    return {
        name: 'Edit',
        description: 'Replace a literal string in a file. Read the file first; one match is required unless replaceAll is true.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                filePath: { type: 'string', description: 'File path, absolute or relative to the current session workspace.' },
                oldStr: { type: 'string', description: 'Exact text to replace; must not be empty.' },
                newStr: { type: 'string', description: 'Replacement text.' },
                replaceAll: { type: 'boolean', description: 'Replace every occurrence rather than requiring exactly one.' },
            },
            required: ['filePath', 'oldStr', 'newStr'],
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    path: { type: 'string' },
                    added: { type: 'integer' },
                    removed: { type: 'integer' },
                },
                required: ['path', 'added', 'removed'],
            },
            render: (_args, value) => [{
                    type: 'text',
                    text: `Updated ${value.path} (+${value.added}, -${value.removed}).`,
                }],
        },
        async execute(rawArgs, rawExec) {
            const args = requireObject(rawArgs, 'Edit');
            const filePath = requireString(args, 'filePath', 'Edit');
            const oldStr = args.oldStr;
            const newStr = args.newStr;
            if (typeof oldStr !== 'string' || oldStr.length === 0) {
                throw new TypeError('Edit: oldStr must be a non-empty string');
            }
            if (typeof newStr !== 'string')
                throw new TypeError('Edit: newStr must be a string');
            if (newStr === oldStr)
                throw new TypeError('Edit: oldStr and newStr must differ');
            if (args.replaceAll !== undefined && typeof args.replaceAll !== 'boolean') {
                throw new TypeError('Edit: replaceAll must be a boolean');
            }
            const exec = rawExec;
            exec.signal.throwIfAborted();
            const { fs, session, cwd } = fileCallContext(ctx, exec);
            const target = await fs.resolve(filePath, { cwd, signal: exec.signal });
            const observedVersion = state.readVersion(session.id, target.targetKey);
            if (observedVersion === undefined) {
                throw new Error(`cannot modify "${target.displayPath}": file has not been read — read it, then retry`);
            }
            const info = await fs.stat(target, exec.signal);
            if (info === undefined || info.type !== 'file') {
                throw new Error(`cannot modify "${target.displayPath}": file is no longer available — read it again`);
            }
            if (info.version !== observedVersion) {
                throw new Error(`cannot modify "${target.displayPath}": file changed since it was read — re-read it, then retry`);
            }
            // A missing DSH policy is a fail-closed condition; never perform a direct host write.
            const sandboxPolicy = resolveSandboxPolicy(ctx, session);
            await checkWriteTarget(fs, target, sandboxPolicy, exec.signal);
            const intent = await ctx.waterfall('fs/edit-intent', target, exec, () => undefined);
            if (intent && intent.version !== observedVersion)
                throw new Error('Edit: stale file, read it again');
            const outcome = await fs.editText(target, { oldString: oldStr, newString: newStr, replaceAll: args.replaceAll === true }, intent ?? { version: observedVersion }, exec.signal, sandboxPolicy);
            exec.signal.throwIfAborted();
            state.recordRead(session.id, target.targetKey, outcome.version);
            ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, exec);
            return {
                path: target.displayPath,
                ...countLineChanges(outcome.before, outcome.after),
            };
        },
    };
}
//# sourceMappingURL=edit.js.map