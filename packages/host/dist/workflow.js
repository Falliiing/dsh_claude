// Only this fixed text can enter the runtime context. The browser sends IDs only.
const workflow = [
    'For independent parts of this task, use parallel work when useful and combine the results.',
    'Work in stages: requirements, plan, execution, verification. Track the plan and every verifiable step, name the exact files you touch, and end with what is completed and what is still open. Treat a skill description as context only; never create or write files from it unless the user confirms.',
].join('\n\n');
const key = (sessionId, requestId) => JSON.stringify([sessionId, requestId]);
const validId = (value) => typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value);
const reply = (status) => Response.json({ ok: status === 200 }, { status, headers: { 'cache-control': 'no-store' } });
export function registerWorkflow(ctx) {
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['systemPrompt', 'connection'], scope => {
        const prompt = scope.get('systemPrompt');
        const connection = scope.get('connection');
        if (!prompt?.context || !connection?.fetch?.register)
            return;
        // Unsubmitted registrations expire. Once DSH accepts a queued request, keep
        // its flag with that agent until DSH claims or discards the inbox entry.
        const pending = new Map();
        const queued = new WeakMap();
        const active = new WeakMap();
        function consume({ agent, message }) {
            const { kind, rpcId, principal } = message.source;
            if (kind !== 'user' || !rpcId || principal !== undefined)
                return false;
            const id = key(agent.session.id, rpcId);
            const expires = pending.get(id);
            pending.delete(id);
            return queued.get(agent)?.delete(rpcId) || (expires !== undefined && expires > Date.now());
        }
        scope.on('agent/inbox/inserted', (delivery) => {
            if (!consume(delivery))
                return;
            const { agent, message } = delivery;
            const ids = queued.get(agent) ?? new Set();
            ids.add(message.source.rpcId);
            queued.set(agent, ids);
        });
        scope.on('agent/inbox/discarded', (delivery) => { consume(delivery); });
        scope.on('agent/inbox/claimed', (delivery) => {
            const { agent, turn } = delivery;
            if (active.get(agent)?.turn !== turn)
                active.delete(agent);
            if (consume(delivery))
                active.set(agent, { turn });
        });
        scope.on('agent/status', ({ agent, status }) => {
            if (status === 'idle')
                active.delete(agent);
        });
        scope.effect(() => prompt.context({
            name: 'claude-code-workflow', order: 225, interpolate: false, required: true,
            text({ agent, signal }) {
                if (!agent || !signal || signal.aborted)
                    return '';
                const state = active.get(agent);
                if (!state)
                    return '';
                // DSH reuses the turn's signal for assembly, admission, tools and retries.
                state.signal ??= signal;
                return state.signal === signal ? workflow : '';
            },
        }));
        scope.effect(() => {
            let disposed = false;
            const unregister = connection.fetch.register({
                path: '/api/claude.workflow', methods: ['POST'], requestBody: 'buffered',
                async fetch(request) {
                    if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json')
                        return reply(400);
                    const body = await request.json().catch(() => null);
                    if (disposed || request.signal.aborted)
                        return reply(503);
                    if (!body || !validId(body.sessionId) || !validId(body.requestId) || Object.keys(body).length !== 2)
                        return reply(400);
                    const now = Date.now();
                    for (const [id, expires] of pending)
                        if (expires <= now)
                            pending.delete(id);
                    if (pending.size >= 512)
                        return reply(429);
                    pending.set(key(body.sessionId, body.requestId), now + 10 * 60_000);
                    return reply(200);
                },
            });
            return () => { disposed = true; pending.clear(); void unregister(); };
        });
    });
}
//# sourceMappingURL=workflow.js.map