import { createReadTool } from './read.js';
import { createEditTool } from './edit.js';
import { createSearchTool } from './search.js';
import { createBashTool } from './bash.js';
import { createSubagentTool } from './subagent.js';
export function createTools(ctx, state, native) {
    const tools = new Set();
    if (ctx.get('fs')) {
        tools.add(createReadTool(ctx, state));
        if (ctx.get('sandboxPolicy'))
            tools.add(createEditTool(ctx, state));
        if (native) {
            tools.add(createSearchTool(ctx, native, 'Grep'));
            tools.add(createSearchTool(ctx, native, 'Glob'));
        }
    }
    if (ctx.get('shell') && ctx.get('sandboxPolicy'))
        tools.add(createBashTool(ctx));
    const delegation = ctx.get('subagents');
    if (delegation?.getProvider?.('spawn')?.capabilities.depthLimit)
        tools.add(createSubagentTool(delegation));
    return tools;
}
//# sourceMappingURL=index.js.map