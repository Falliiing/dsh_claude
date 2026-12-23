import { createReadTool } from './read.js';
import { createEditTool } from './edit.js';
import { createSearchTool } from './search.js';
import { createBashTool } from './bash.js';
import { createSubagentTool } from './subagent.js';
// Reconcile against the visible registry, including providers mounted after us.
// A tool registration emits tools/change synchronously. Defer the next pass so
// we never mutate a registry during its own traversal or while unloading.
export function installTools(ctx, candidates) {
    const installed = new Map();
    let closed = false, queued = false;
    const reconcile = () => {
        const registry = ctx.tools;
        const otherNames = new Set();
        let entries;
        try {
            entries = registry.getAll?.();
        }
        catch { /* Registry root is not selected yet. */ }
        if (entries) {
            for (const def of entries) {
                if (!candidates.has(def) && !(def.origin && candidates.has(def.origin)))
                    otherNames.add(def.name.toLowerCase());
            }
        }
        else if (registry.get) {
            for (const def of candidates) {
                try {
                    const other = registry.get(def.name.toLowerCase()) ?? registry.get(def.name);
                    if (other && !candidates.has(other))
                        otherNames.add(def.name.toLowerCase());
                }
                catch { /* Retry at the next registry change. */ }
            }
        }
        for (const def of candidates) {
            if (otherNames.has(def.name.toLowerCase())) {
                installed.get(def)?.();
                installed.delete(def);
            }
            else if (!installed.has(def))
                installed.set(def, ctx.tools.register(def));
        }
    };
    reconcile();
    ctx.on('tools/change', () => {
        if (queued || closed)
            return;
        queued = true;
        queueMicrotask(() => {
            queued = false;
            if (closed)
                return;
            try {
                reconcile();
            }
            catch {
                ctx.logger('claude-code').warn('工具注册表更新失败，保留已注册工具。');
            }
        });
    });
    ctx.effect(() => () => { closed = true; installed.clear(); });
}
export function createTools(ctx, state, native, mode = 'default') {
    const tools = new Set();
    if (ctx.get('fs')) {
        tools.add(createReadTool(ctx, state));
        if (ctx.get('sandboxPolicy'))
            tools.add(createEditTool(ctx, state));
        if (native) {
            tools.add(createSearchTool(ctx, native, 'Grep'));
        }
        if (native) {
            tools.add(createSearchTool(ctx, native, 'Glob'));
        }
    }
    if (ctx.get('shell') && ctx.get('sandboxPolicy')) {
        tools.add(createBashTool(ctx, mode === 'plan'));
    }
    const delegation = ctx.get('subagents');
    if (delegation?.getProvider?.('spawn')?.capabilities.depthLimit) {
        tools.add(createSubagentTool(delegation));
    }
    return tools;
}
//# sourceMappingURL=index.js.map