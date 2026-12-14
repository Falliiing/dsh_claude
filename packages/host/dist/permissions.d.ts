/** Permission gate limited to the exact tool definitions registered by this plugin. */
import type { Context } from '@deepseek-ai/cordis';
import type { PermissionMode } from '@dsh-external/cc-shared';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
export declare class PermissionEngine {
    private ctx;
    private readonly ownedTools;
    readonly mode: PermissionMode;
    constructor(ctx: Context, initialMode: PermissionMode, ownedTools: ReadonlySet<ToolDefinition>);
    /** Register DSH's allow/deny/ask waterfall. `next()` delegates to DSH policy. */
    install(): void;
    private isOwnedDefinition;
}
