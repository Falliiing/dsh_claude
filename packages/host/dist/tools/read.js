import { checkReadTarget, resolveSandboxPolicy, fileCallContext, optionalPositiveInteger, readLineWindow, requireObject, requireString, } from './runtime.js';
const READ_LIMIT = 120;
const MAX_READ_LIMIT = 2000;
export function createReadTool(ctx, state) {
    return {
        name: 'Read',
        description: 'Read a UTF-8 file from the current session workspace and return bounded, numbered lines.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                filePath: { type: 'string', description: 'File path, absolute or relative to the current session workspace.' },
                offset: { type: 'integer', description: 'First line to return, starting at 1 (default 1).' },
                around: { type: 'string', description: 'Show a short window around the first literal match at or after offset. Single-line text, 1–512 characters. Searches the first 2000 characters per line. Defaults to 9 lines, with up to 4 before the match.' },
                limit: { type: 'integer', description: `Lines to return, 1 to ${MAX_READ_LIMIT} (default ${READ_LIMIT}).` },
            },
            required: ['filePath'],
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: String(value) }],
        },
        isConcurrencySafe: () => true,
        async execute(rawArgs, rawExec) {
            const args = requireObject(rawArgs, 'Read');
            const filePath = requireString(args, 'filePath', 'Read');
            const offset = optionalPositiveInteger(args, 'offset', 1, Number.MAX_SAFE_INTEGER, 'Read');
            const around = args.around === undefined ? undefined : requireString(args, 'around', 'Read');
            if (around && (around.length > 512 || /[\r\n\0]/.test(around)))
                throw Error('Read: around must be a single line of 1–512 characters');
            const limit = optionalPositiveInteger(args, 'limit', around ? 9 : READ_LIMIT, MAX_READ_LIMIT, 'Read');
            const exec = rawExec;
            exec.signal.throwIfAborted();
            const { fs, session, cwd } = fileCallContext(ctx, exec);
            const target = await fs.resolve(filePath, { cwd, signal: exec.signal });
            await checkReadTarget(fs, target, resolveSandboxPolicy(ctx, session), exec.signal);
            const info = await fs.stat(target, exec.signal);
            if (info === undefined) {
                ctx.emit('fs/observed', target, { kind: 'absent' }, exec);
                throw new Error(`cannot read "${target.displayPath}": not found`);
            }
            if (info.type !== 'file')
                throw new Error(`cannot read "${target.displayPath}": not a regular file`);
            const window = await readLineWindow(fs, target, info, exec, offset, limit, around);
            exec.signal.throwIfAborted();
            if (window.shown === 0)
                return window.text;
            if ((await fs.stat(target, exec.signal))?.version !== info.version) {
                throw new Error('Read: file changed while reading, retry');
            }
            state.recordRead(session.id, target.targetKey, info.version);
            // DSH's observation policy owns read-before-edit state and remains active independently.
            ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec);
            return window.text;
        },
    };
}
//# sourceMappingURL=read.js.map