import { checkWriteTarget, fileCallContext, requireObject, requireString, resolveSandboxPolicy, } from './runtime.js';
function countLines(value) {
    return value.length === 0 ? 0 : value.split('\n').length;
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
            const matches = args.replaceAll ? outcome.before.split(oldStr.replaceAll('\r\n', '\n')).length - 1 : 1;
            return {
                path: target.displayPath,
                added: matches * countLines(newStr),
                removed: matches * countLines(oldStr),
            };
        },
    };
}
//# sourceMappingURL=edit.js.map