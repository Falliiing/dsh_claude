import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { createReadTool } from './read.js';
import { createEditTool } from './edit.js';
import { createSearchTool } from './search.js';
import { createBashTool } from './bash.js';
import { createSubagentTool, type Delegation } from './subagent.js';
import type { NativeCore } from '../native.js';
import type { SessionStateStore } from '../state.js';
import type { PermissionMode } from '@dsh-external/cc-shared';

// Reconcile against the visible registry, including providers mounted after us.
// A tool registration emits tools/change synchronously. Defer the next pass so
// we never mutate a registry during its own traversal or while unloading.
export function installTools(ctx: Context, candidates: Set<ToolDefinition>) {
  const installed = new Map<ToolDefinition, () => void>();
  let closed = false, queued = false;
  const reconcile = () => {
    const registry = ctx.tools as typeof ctx.tools & { get?(name: string): ToolDefinition | undefined };
    const otherNames = new Set<string>();
    let entries: readonly ToolDefinition[] | undefined;
    try { entries = registry.getAll?.(); } catch { /* Registry root is not selected yet. */ }
    if (entries) {
      for (const def of entries) {
        if (!candidates.has(def) && !(def.origin && candidates.has(def.origin))) otherNames.add(def.name.toLowerCase());
      }
    } else if (registry.get) {
      for (const def of candidates) {
        try {
          const other = registry.get(def.name.toLowerCase()) ?? registry.get(def.name);
          if (other && !candidates.has(other)) otherNames.add(def.name.toLowerCase());
        } catch { /* Retry at the next registry change. */ }
      }
    }
    for (const def of candidates) {
      if (otherNames.has(def.name.toLowerCase())) {
        installed.get(def)?.();
        installed.delete(def);
      } else if (!installed.has(def)) installed.set(def, ctx.tools.register(def));
    }
  };
  reconcile();
  ctx.on('tools/change', () => {
    if (queued || closed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (closed) return;
      try { reconcile(); }
      catch { ctx.logger('claude-code').warn('工具注册表更新失败，保留已注册工具。'); }
    });
  });
  ctx.effect(() => () => { closed = true; installed.clear(); });
}

export function createTools(
  ctx: Context,
  state: SessionStateStore,
  native: NativeCore | null,
  mode: PermissionMode = 'default',
) {
  const tools = new Set<ToolDefinition>();
  if (ctx.get('fs')) {
    tools.add(createReadTool(ctx, state));
    if (ctx.get('sandboxPolicy')) tools.add(createEditTool(ctx, state));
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
  const delegation = ctx.get('subagents') as Delegation | undefined;
  if (delegation?.getProvider?.('spawn')?.capabilities.depthLimit) {
    tools.add(createSubagentTool(delegation));
  }
  return tools;
}
