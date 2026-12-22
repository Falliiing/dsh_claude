// Runtime compatibility helpers. These avoid importing DSH internals so the
// same client bundle can run against older and newer DSH shells.

export interface ObservableLike<T> {
  getSnapshot(): T;
  subscribe(fn: () => void): () => void;
}

export type AnyContext = {
  get?(name: string): unknown;
  inject?(names: string[], callback: (scope: unknown) => unknown): unknown;
};

/** Resolve an optional Cordis service without requiring it in `inject`. */
export function service<T = unknown>(ctx: AnyContext, name: string): T | undefined {
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name);
      if (value !== undefined && value !== null) return value as T;
    }
  } catch { /* absent or not ready */ }
  try {
    const direct = (ctx as Record<string, unknown>)[name];
    if (direct !== undefined && direct !== null) return direct as T;
  } catch { /* absent or not ready */ }
  return undefined;
}

export function observable<T = unknown>(value: unknown): ObservableLike<T> | undefined {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  const candidate = value as Partial<ObservableLike<T>>;
  return typeof candidate.getSnapshot === 'function' && typeof candidate.subscribe === 'function'
    ? candidate as ObservableLike<T> : undefined;
}

export function read<T = unknown>(value: unknown): T | undefined {
  try { return observable<T>(value)?.getSnapshot(); } catch { return undefined; }
}

export function call<T>(run: (() => T) | undefined): T | undefined {
  try { return run?.(); } catch { return undefined; }
}

export function projection<T = unknown>(session: unknown, key: string): ObservableLike<T> | undefined {
  try {
    const projections = (session as { projections?: { faceOf?(name: string): unknown } } | undefined)?.projections;
    return observable<T>(projections?.faceOf?.(key));
  } catch { return undefined; }
}

/**
 * Run `operation` with a retained session. DSH 0.2.x-0.3.x expose `using`; if a
 * later shell keeps `retain` or only `binding`, the same operation still works.
 */
export async function withSession<T>(
  sessions: any, id: string, options: { source: string; signal?: AbortSignal; facets?: Record<string, true> },
  operation: (reference: { binding: any }) => T | Promise<T>,
): Promise<T> {
  if (!sessions) throw new Error('Session service unavailable');
  if (typeof sessions.using === 'function') return await sessions.using(id, options, operation);
  if (typeof sessions.retain === 'function') {
    const reference = sessions.retain(id, options);
    try {
      if (reference?.ready) await reference.ready;
      return await operation(reference);
    } finally {
      try { reference?.release?.(); } catch { /* already released */ }
    }
  }
  const binding = sessions.binding?.(id);
  if (!binding) throw new Error('Session unavailable');
  return await operation({ binding });
}