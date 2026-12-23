import { rememberEdit } from '../history.js';
import { editIntent, readMatch } from '../nativeEdit.js';
import { checkWriteTarget, fileCallContext, requireObject, requireString, resolveSandboxPolicy, } from './runtime.js';
function splitLines(value) {
    if (!value)
        return [];
    const lines = value.split(/\r\n|[\n\r]/);
    if (/(?:\r\n|[\n\r])$/.test(value))
        lines.pop();
    return lines;
}
function lineCount(text) {
    let count = 0, start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch !== 10 && ch !== 13)
            continue;
        if (ch === 13 && text.charCodeAt(i + 1) === 10)
            i++;
        count++;
        start = i + 1;
    }
    return count + Number(start < text.length);
}
/** Bound memory for minified files and time for wholesale replacements. */
function countLineChanges(before, after) {
    if (before.length + after.length > 1024 * 1024) {
        let start = 0, prefix = 0;
        while (start < before.length && before[start] === after[start]) {
            if (before[start] === '\n')
                prefix = start + 1;
            start++;
        }
        let a = before.length, b = after.length, endA = a, endB = b;
        while (a > start && b > start && before[a - 1] === after[b - 1]) {
            if (before[a - 1] === '\n') {
                endA = a;
                endB = b;
            }
            a--;
            b--;
        }
        return { added: lineCount(after.slice(prefix, endB)), removed: lineCount(before.slice(prefix, endA)), approximate: true };
    }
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
    const max = Math.min(oldCount + newCount, 768);
    const estimate = { added: newCount, removed: oldCount, approximate: true };
    if (Math.abs(oldCount - newCount) > max)
        return estimate;
    let budget = 1000000;
    const offset = max;
    const furthest = new Int32Array(2 * max + 2).fill(-1);
    furthest[offset + 1] = 0;
    for (let d = 0; d <= max; d++) {
        for (let diagonal = -d; diagonal <= d; diagonal += 2) {
            const index = offset + diagonal;
            let x = diagonal === -d || (diagonal !== d && furthest[index - 1] < furthest[index + 1])
                ? furthest[index + 1]
                : furthest[index - 1] + 1;
            let y = x - diagonal;
            while (x < oldCount && y < newCount && oldLines[oldStart + x] === newLines[newStart + y]) {
                if (--budget < 0)
                    return estimate;
                x++;
                y++;
            }
            furthest[index] = x;
            if (x >= oldCount && y >= newCount) {
                return { added: (d + newCount - oldCount) / 2, removed: (d + oldCount - newCount) / 2 };
            }
        }
    }
    return estimate;
}
export function createEditTool(ctx, state) {
    return {
        name: 'Edit',
        description: 'Replace a literal string in a file. The replacement must match once unless replaceAll is true. A prior Read is optional.',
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
                    approximate: { type: 'boolean' },
                },
                required: ['path', 'added', 'removed'],
            },
            render: (_args, value) => [{
                    type: 'text',
                    text: (value.approximate ? 'Estimated changed lines. ' : '') + `Updated ${value.path} (+${value.added}, -${value.removed}).`,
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
            // Check authorization before probing the target. This keeps even stat
            // and observation metadata inside the DSH writable boundary.
            const sandboxPolicy = resolveSandboxPolicy(ctx, session);
            await checkWriteTarget(fs, target, sandboxPolicy, exec.signal);
            const info = await fs.stat(target, exec.signal);
            if (info === undefined || info.type !== 'file') {
                throw new Error(`cannot modify "${target.displayPath}": file is no longer available`);
            }
            // The host may already know about a read from another provider, or a
            // confirmed absence. Never replace that observation with an unguarded stat.
            const previous = state.readVersion(session.id, target.targetKey);
            const intent = await editIntent(ctx, target, exec, session, () => ctx.waterfall('fs/edit-intent', target, exec, () => undefined), () => previous === undefined ? readMatch(fs, target, exec.signal, oldStr, info.version)
                : Promise.resolve(previous === info.version ? previous : undefined));
            const observedVersion = intent?.version ?? previous ?? info.version;
            if (info.version !== observedVersion) {
                throw new Error('Edit: file changed since the last read. Read a small window near the match (around if supported, or offset and limit), check the new content, then retry.');
            }
            exec.signal.throwIfAborted();
            const outcome = await fs.editText(target, { oldString: oldStr, newString: newStr, replaceAll: args.replaceAll === true }, intent ?? { version: observedVersion }, exec.signal, sandboxPolicy);
            exec.signal.throwIfAborted();
            rememberEdit(ctx, session.id, { path: target.displayPath, before: outcome.before, after: outcome.after });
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