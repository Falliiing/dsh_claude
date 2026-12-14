import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { createReadTool } from './read.js';
import { createEditTool } from './edit.js';
import { createSearchTool } from './search.js';
import { createBashTool } from './bash.js';
import { createSubagentTool, type Delegation } from './subagent.js';
import type { NativeCore } from '../native.js';
import type { SessionStateStore } from '../state.js';

export function createTools(ctx: Context, state: SessionStateStore, native: NativeCore | null) {
  const tools = new Set<ToolDefinition>();
  if (ctx.get('fs')) {
    tools.add(createReadTool(ctx, state));
    if (ctx.get('sandboxPolicy')) tools.add(createEditTool(ctx, state));
    if (native) {
      tools.add(createSearchTool(ctx, native, 'Grep'));
      tools.add(createSearchTool(ctx, native, 'Glob'));
    }
  }
  if (ctx.get('shell') && ctx.get('sandboxPolicy')) tools.add(createBashTool(ctx));
  const delegation = ctx.get('subagents') as Delegation | undefined;
  if (delegation?.getProvider?.('spawn')?.capabilities.depthLimit) tools.add(createSubagentTool(delegation));
  return tools;
}
