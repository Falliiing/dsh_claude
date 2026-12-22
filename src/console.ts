// The console inventory comes from this plugin's own host route, never from a
// session shell, so opening the page never runs a command inside a workspace.
export type ConsoleStatus = 'ready' | 'sandbox' | 'missing' | 'error';
export type ConsoleRow = {
  id: string; label: string; command: string; probe?: string; status: ConsoleStatus;
  version?: string; path?: string; detail?: string; error?: string;
};
export type ConsoleSnapshot = { platform: string; arch: string; detectedAt: string; consoles: ConsoleRow[] };
export type ConsoleService = { load(signal?: AbortSignal): Promise<ConsoleSnapshot> };

const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const optional = (value: unknown) => text(value) || undefined;

export function snapshotOf(raw: unknown): ConsoleSnapshot {
  const body = obj(raw);
  const rows = Array.isArray(body.consoles) ? body.consoles : [];
  const consoles: ConsoleRow[] = [];
  for (const value of rows) {
    const row = obj(value), id = text(row.id);
    if (!id) continue;
    consoles.push({
      id, label: text(row.label) || id, command: text(row.command), probe: optional(row.probe),
      status: row.status === 'ready' || row.status === 'sandbox' || row.status === 'missing' ? row.status : 'error',
      version: optional(row.version), path: optional(row.path), detail: optional(row.detail), error: optional(row.error),
    });
  }
  return { platform: text(body.platform), arch: text(body.arch), detectedAt: text(body.detectedAt), consoles };
}

export function createConsoleService(transport: typeof fetch = globalThis.fetch): ConsoleService {
  return {
    async load(signal) {
      signal?.throwIfAborted();
      const response = await transport('/api/claude.console', {
        method: 'GET', mode: 'same-origin', redirect: 'error', cache: 'no-store', credentials: 'same-origin',
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30000)]),
      });
      const payload: unknown = await response.json().catch(() => undefined);
      signal?.throwIfAborted();
      const body = obj(payload);
      // A refusal carries the reason; keep it instead of collapsing to a status code.
      if (body.ok === false || body.error) throw Error(text(obj(body.error).message) || text(body.error) || 'DSH request failed');
      if (!response.ok || payload === undefined) throw Error(`DSH ${response.status}`);
      return snapshotOf('value' in body ? body.value : payload);
    },
  };
}
