import type { Context } from '@deepseek-ai/cordis';
import { applyChanges, mergeLegacyRows, parseChange, parseChanges, parseLibrary, readLegacyLibrary, type Change, type Library } from './libraryData.js';

const ROUTE_PATH = '/api/claude.library';
const DOMAIN_NAME = 'claude_code_organization';
const STATE_KEY = 'state';
const NO_STORE = { 'cache-control': 'no-store' };

type StoredState = { initialized: boolean; revision: number; rows: Library; applied: string[] };
type Table = {
  get(key: string): unknown;
  put(key: string, value: unknown): Promise<void>;
  update(key: string, transform: (current: unknown) => unknown): Promise<unknown>;
};
type Domain = { table(name: string): Table; close(): Promise<void> };
type StorageDomain = { open(spec: unknown): Promise<Domain> };
type Connection = {
  fetch: { register(route: {
    path: string; methods: readonly ('GET' | 'HEAD' | 'POST')[]; requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
  }): () => Promise<void> | void };
};

function parseStoredState(input: unknown): StoredState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid stored session organization');
  const value = input as Record<string, unknown>;
  if (typeof value.initialized !== 'boolean' || !Number.isSafeInteger(value.revision) ||
      (value.revision as number) < 0 || (value.applied !== undefined &&
        (!Array.isArray(value.applied) || value.applied.length > 20000 ||
          value.applied.some(opId => typeof opId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(opId))))) {
    throw Error('Invalid stored session organization');
  }
  return { initialized: value.initialized, revision: value.revision as number,
    rows: parseLibrary(value.rows), applied: Array.isArray(value.applied) ? value.applied as string[] : [] };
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

const initialState: StoredState = { initialized: false, revision: 0, rows: Object.create(null) as Library, applied: [] };
const MAX_APPLIED_OPERATIONS = 20000;

function reply(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: NO_STORE });
}
function stale(error: unknown): string {
  return error instanceof Error ? error.message : 'Session organization request failed.';
}
function parseBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid request');
  return value as Record<string, unknown>;
}
function nextState(current: StoredState, rows: Library, applied: string[]): StoredState {
  if (current.revision >= Number.MAX_SAFE_INTEGER) throw Error('Session organization revision overflow');
  return { initialized: true, revision: current.revision + 1, rows, applied };
}
function remember(current: readonly string[], changes: readonly Change[]): { fresh: Change[]; applied: string[] } {
  const applied = new Set(current);
  const fresh: Change[] = [];
  for (const change of changes) {
    if (change.opId && applied.has(change.opId)) continue;
    fresh.push(change);
    if (change.opId) applied.add(change.opId);
  }
  return { fresh, applied: [...applied].slice(-MAX_APPLIED_OPERATIONS) };
}
function publicState(state: StoredState) {
  return { initialized: state.initialized, revision: state.revision, rows: state.rows };
}

export function registerLibraryRoute(ctx: Context, purgeHistory?: (sessionId: string) => Promise<void>): void {
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['storageDomain', 'connection'], scope => {
    const storage = scope.get('storageDomain') as StorageDomain | undefined;
    const connection = scope.get('connection') as Connection | undefined;
    if (!storage?.open || !connection?.fetch?.register) return;

    let disposed = false;
    let table: Table | undefined;
    let initializing: Promise<StoredState> | undefined;
    let opened: Promise<Domain> | undefined;
    function open() {
      return opened ??= storage!.open(stateSpec).then(domain => {
        table = domain.table('placements');
        return domain;
      }).catch(error => { opened = undefined; throw error; });
    }

    async function ensureState(active: Table): Promise<StoredState> {
      const current = active.get(STATE_KEY);
      if (current !== undefined) return parseStoredState(current);
      initializing ??= (async () => {
        const raced = active.get(STATE_KEY);
        if (raced !== undefined) return parseStoredState(raced);
        await active.put(STATE_KEY, initialState);
        const created = active.get(STATE_KEY);
        if (created === undefined) throw Error('Session organization state was not stored');
        return parseStoredState(created);
      })().finally(() => { initializing = undefined; });
      return initializing;
    }

    async function update(active: Table, transform: (current: StoredState) => StoredState): Promise<StoredState> {
      await ensureState(active);
      let saved: StoredState | undefined;
      await active.update(STATE_KEY, value => {
        saved = transform(parseStoredState(value));
        return saved;
      });
      if (!saved) throw Error('Session organization update was not stored');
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
            if (disposed || request.signal.aborted) return reply(503, { ok: false, error: { message: 'Service unavailable.' } });
            const active = table;
            if (!active) throw Error('Session organization storage is unavailable');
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
              if (!purgeHistory) return reply(503, { ok: false });
              const state = await ensureState(active);
              if (!state.rows[change.id]?.deleted) return reply(409, { ok: false });
              await purgeHistory(change.id);
              const updated = await update(active, current => {
                if (!current.rows[change.id]?.deleted) throw Error('The conversation was restored.');
                return nextState(current, applyChanges(current.rows, [change]), current.applied);
              });
              return reply(200, { ok: true, value: publicState(updated) });
            }
            if (body.action === 'import' && Object.keys(body).length === 2) {
              const backup = parseLibrary(body.rows);
              const state = await update(active, current => {
                // Keep complete local placements, including intentional removals.
                const rows = Object.assign(Object.create(null) as Library, backup, current.rows);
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
              const change: Change = parseChange(body.change);
              const state = await update(active, current => {
                if (change.opId && current.applied.includes(change.opId)) return current;
                if (current.revision >= Number.MAX_SAFE_INTEGER) throw Error('Session organization revision overflow');
                const applied = change.opId
                  ? [...current.applied, change.opId].slice(-MAX_APPLIED_OPERATIONS)
                  : current.applied;
                return { initialized: current.initialized, revision: current.revision + 1,
                  rows: applyChanges(current.rows, [change]), applied };
              });
              return reply(200, { ok: true, value: publicState(state) });
            }
            return reply(400, { ok: false, error: { message: 'Invalid session organization action.' } });
          } catch (error) {
            return reply(400, { ok: false, error: { message: stale(error) } });
          }
        },
      });
      return async () => {
        disposed = true;
        await unregister();
        await opened?.then(domain => domain.close(), () => {});
      };
    });
  });
}

