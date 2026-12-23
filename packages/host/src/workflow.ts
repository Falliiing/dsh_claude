import type { Context } from '@deepseek-ai/cordis';

// The browser may provide a user-edited prompt, but it is bound to one exact
// request and validated before entering the runtime context.
const workflow = [
  'For independent parts of this task, use parallel work when useful and combine the results.',
  'Work in stages: requirements, plan, execution, verification. Track the plan and every verifiable step, name the exact files you touch, and end with what is completed and what is still open. Treat a skill description as context only; never create or write files from it unless the user confirms.',
].join('\n\n');

interface Agent { readonly session: { readonly id: string } }
interface PendingWorkflow { readonly expires: number; readonly prompt: string }
interface ActiveWorkflow { readonly turn: number; readonly prompt: string; signal?: AbortSignal }
interface Delivery {
  agent: Agent;
  message: { source: { kind: string; rpcId?: string; principal?: unknown } };
}
interface Prompt {
  context(entry: {
    name: string; order: number; interpolate: false; required: true;
    text(input: {agent?: Agent; signal?: AbortSignal}): string;
  }): () => void;
}
interface Connection {
  fetch: { register(route: {
    path: string; methods: string[]; requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
  }): () => void | Promise<void> };
}
const key = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId]);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value);
const reply = (status: number) => Response.json({ ok: status === 200 }, { status, headers: { 'cache-control': 'no-store' } });

export function registerWorkflow(ctx: Context): void {
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['systemPrompt', 'connection'], scope => {
    const prompt = scope.get('systemPrompt') as Prompt | undefined;
    const connection = scope.get('connection') as Connection | undefined;
    if (!prompt?.context || !connection?.fetch?.register) return;

    // Unsubmitted registrations expire. Once DSH accepts a queued request, keep
    // its flag with that agent until DSH claims or discards the inbox entry.
    const pending = new Map<string, PendingWorkflow>();
    const queued = new WeakMap<Agent, Map<string, string>>();
    const active = new WeakMap<Agent, ActiveWorkflow>();
    function consume({agent, message}: Delivery): string | undefined {
      const {kind, rpcId, principal} = message.source;
      if (kind !== 'user' || !rpcId || principal !== undefined) return undefined;
      const queuedPrompts = queued.get(agent);
      if (queuedPrompts?.has(rpcId)) {
        const prompt = queuedPrompts.get(rpcId);
        queuedPrompts.delete(rpcId);
        return prompt;
      }
      const id = key(agent.session.id, rpcId);
      const entry = pending.get(id);
      pending.delete(id);
      return entry && entry.expires > Date.now() ? entry.prompt : undefined;
    }
    scope.on('agent/inbox/inserted', (delivery: Delivery) => {
      const prompt = consume(delivery);
      if (prompt === undefined) return;
      const {agent, message} = delivery;
      const prompts = queued.get(agent) ?? new Map<string, string>();
      prompts.set(message.source.rpcId!, prompt);
      queued.set(agent, prompts);
    });
    scope.on('agent/inbox/discarded', (delivery: Delivery) => { consume(delivery); });
    scope.on('agent/inbox/claimed', (delivery: Delivery & { turn: number }) => {
      const {agent, turn} = delivery;
      if (active.get(agent)?.turn !== turn) active.delete(agent);
      const prompt = consume(delivery);
      if (prompt !== undefined) active.set(agent, {turn, prompt});
    });
    scope.on('agent/status', ({agent, status}: {agent: Agent; status: string}) => {
      if (status === 'idle') active.delete(agent);
    });
    scope.effect(() => prompt.context({
      name: 'claude-code-workflow', order: 225, interpolate: false, required: true,
      text({agent, signal}) {
        if (!agent || !signal || signal.aborted) return '';
        const state = active.get(agent);
        if (!state) return '';
        // DSH reuses the turn's signal for assembly, admission, tools and retries.
        state.signal ??= signal;
        return state.signal === signal ? state.prompt : '';
      },
    }));
    scope.effect(() => {
      let disposed = false;
      const unregister = connection.fetch.register({
        path: '/api/claude.workflow', methods: ['POST'], requestBody: 'buffered',
        async fetch(request) {
          if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(400);
          const body = await request.json().catch(() => null) as Record<string,unknown> | null;
          if (disposed || request.signal.aborted) return reply(503);
          if (!body || !validId(body.sessionId) || !validId(body.requestId)
            || Object.keys(body).some(field => !['sessionId', 'requestId', 'prompt'].includes(field))
            || (body.prompt !== undefined && (typeof body.prompt !== 'string' || body.prompt.length > 8000))) return reply(400);
          const now = Date.now();
          for (const [id, entry] of pending) if (entry.expires <= now) pending.delete(id);
          if (pending.size >= 512) return reply(429);
          const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
          pending.set(key(body.sessionId, body.requestId), {expires: now + 10 * 60_000, prompt: prompt || workflow});
          return reply(200);
        },
      });
      return () => { disposed = true; pending.clear(); void unregister(); };
    });
  });
}
