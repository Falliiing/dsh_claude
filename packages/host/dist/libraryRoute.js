import { applyChanges, mergeLegacyRows, parseChange, parseChanges, parseLibrary, readLegacyLibrary } from './libraryData.js';
const ROUTE_PATH = '/api/claude.library';
const DOMAIN_NAME = 'claude_code_organization';
const STATE_KEY = 'state';
const NO_STORE = { 'cache-control': 'no-store' };
function parseStoredState(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw Error('Invalid stored session organization');
    const value = input;
    if (typeof value.initialized !== 'boolean' || !Number.isSafeInteger(value.revision) ||
        value.revision < 0 || (value.applied !== undefined &&
        (!Array.isArray(value.applied) || value.applied.length > 20000 ||
            value.applied.some(opId => typeof opId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(opId))))) {
        throw Error('Invalid stored session organization');
    }
    return { initialized: value.initialized, revision: value.revision,
        rows: parseLibrary(value.rows), applied: Array.isArray(value.applied) ? value.applied : [] };
}
// Domain only relies on a record schema's parse method at its durable boundary.
// Validation itself is explicit in parseStoredState above, so the plugin does
// not need to load a second copy of Zod from the DSH installation.
const stateSpec = {
    name: DOMAIN_NAME,
    version: 1,
    layout: 'single',
    tables: { placements: { valueSchema: { parse: parseStoredState } } },
};
const initialState = { initialized: false, revision: 0, rows: Object.create(null), applied: [] };
const MAX_APPLIED_OPERATIONS = 20000;
function reply(status, body) {
    return Response.json(body, { status, headers: NO_STORE });
}
function stale(error) {
    return error instanceof Error ? error.message : 'Session organization request failed.';
}
function parseBody(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw Error('Invalid request');
    return value;
}
function nextState(current, rows, applied) {
    if (current.revision >= Number.MAX_SAFE_INTEGER)
        throw Error('Session organization revision overflow');
    return { initialized: true, revision: current.revision + 1, rows, applied };
}
function remember(current, changes) {
    const applied = new Set(current);
    const fresh = [];
    for (const change of changes) {
        if (change.opId && applied.has(change.opId))
            continue;
        fresh.push(change);
        if (change.opId)
            applied.add(change.opId);
    }
    return { fresh, applied: [...applied].slice(-MAX_APPLIED_OPERATIONS) };
}
function publicState(state) {
    return { initialized: state.initialized, revision: state.revision, rows: state.rows };
}
export function registerLibraryRoute(ctx, purgeHistory) {
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['storageDomain', 'connection'], scope => {
        const storage = scope.get('storageDomain');
        const connection = scope.get('connection');
        if (!storage?.open || !connection?.fetch?.register)
            return;
        let disposed = false;
        let table;
        let initializing;
        let opened;
        function open() {
            return opened ??= storage.open(stateSpec).then(domain => {
                table = domain.table('placements');
                return domain;
            }).catch(error => { opened = undefined; throw error; });
        }
        async function ensureState(active) {
            const current = active.get(STATE_KEY);
            if (current !== undefined)
                return parseStoredState(current);
            initializing ??= (async () => {
                const raced = active.get(STATE_KEY);
                if (raced !== undefined)
                    return parseStoredState(raced);
                await active.put(STATE_KEY, initialState);
                const created = active.get(STATE_KEY);
                if (created === undefined)
                    throw Error('Session organization state was not stored');
                return parseStoredState(created);
            })().finally(() => { initializing = undefined; });
            return initializing;
        }
        async function update(active, transform) {
            await ensureState(active);
            let saved;
            await active.update(STATE_KEY, value => {
                saved = transform(parseStoredState(value));
                return saved;
            });
            if (!saved)
                throw Error('Session organization update was not stored');
            return saved;
        }
        scope.effect(() => {
            const unregister = connection.fetch.register({
                path: ROUTE_PATH,
                methods: ['GET', 'POST'],
                requestBody: 'buffered',
                async fetch(request) {
                    try {
                        await open();
                        if (disposed || request.signal.aborted)
                            return reply(503, { ok: false, error: { message: 'Service unavailable.' } });
                        const active = table;
                        if (!active)
                            throw Error('Session organization storage is unavailable');
                        if (request.method === 'GET') {
                            const stored = active.get(STATE_KEY);
                            const state = stored === undefined ? initialState : parseStoredState(stored);
                            return reply(200, { ok: true, value: publicState(state) });
                        }
                        if (request.method !== 'POST' ||
                            request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
                            return reply(415, { ok: false, error: { message: 'JSON POST required.' } });
                        }
                        const body = parseBody(await request.json());
                        if (body.action === 'purge' && body.confirm === true && Object.keys(body).length === 3) {
                            const change = parseChange({ id: body.id, patch: null });
                            if (!purgeHistory)
                                return reply(503, { ok: false });
                            const state = await ensureState(active);
                            if (!state.rows[change.id]?.deleted)
                                return reply(409, { ok: false });
                            await purgeHistory(change.id);
                            const updated = await update(active, current => {
                                if (!current.rows[change.id]?.deleted)
                                    throw Error('The conversation was restored.');
                                return nextState(current, applyChanges(current.rows, [change]), current.applied);
                            });
                            return reply(200, { ok: true, value: publicState(updated) });
                        }
                        if (body.action === 'import' && Object.keys(body).length === 2) {
                            const backup = parseLibrary(body.rows);
                            const state = await update(active, current => {
                                // Keep complete local placements, including intentional removals.
                                const rows = Object.assign(Object.create(null), backup, current.rows);
                                return nextState(current, parseLibrary(rows), current.applied);
                            });
                            return reply(200, { ok: true, value: publicState(state) });
                        }
                        if (body.action === 'sync' && Object.keys(body).length === 3) {
                            const legacy = readLegacyLibrary(body.legacy);
                            const changes = parseChanges(body.changes);
                            const state = await update(active, current => {
                                const base = current.initialized ? current.rows : mergeLegacyRows(current.rows, legacy);
                                const remembered = remember(current.applied, changes);
                                return nextState(current, applyChanges(base, remembered.fresh), remembered.applied);
                            });
                            return reply(200, { ok: true, value: publicState(state) });
                        }
                        if (body.action === 'change' && Object.keys(body).length === 2) {
                            const change = parseChange(body.change);
                            const state = await update(active, current => {
                                if (change.opId && current.applied.includes(change.opId))
                                    return current;
                                if (current.revision >= Number.MAX_SAFE_INTEGER)
                                    throw Error('Session organization revision overflow');
                                const applied = change.opId
                                    ? [...current.applied, change.opId].slice(-MAX_APPLIED_OPERATIONS)
                                    : current.applied;
                                return { initialized: current.initialized, revision: current.revision + 1,
                                    rows: applyChanges(current.rows, [change]), applied };
                            });
                            return reply(200, { ok: true, value: publicState(state) });
                        }
                        return reply(400, { ok: false, error: { message: 'Invalid session organization action.' } });
                    }
                    catch (error) {
                        return reply(400, { ok: false, error: { message: stale(error) } });
                    }
                },
            });
            return async () => {
                disposed = true;
                await unregister();
                await opened?.then(domain => domain.close(), () => { });
            };
        });
    });
}
//# sourceMappingURL=libraryRoute.js.map