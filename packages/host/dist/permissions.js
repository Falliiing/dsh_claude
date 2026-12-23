import { isPlanReadOnlyBash } from './tools/bash.js';
/** 工具的默认变更分类；未列出的按 DSH 工具元数据 fallback */
const TOOL_KINDS = {
    read: 'readonly',
    grep: 'readonly',
    glob: 'readonly',
    edit: 'mutable',
    bash: 'mutable',
    // A delegated child can have write-capable tools, so it is never readonly.
    subagent: 'mutable',
};
export class PermissionEngine {
    ctx;
    ownedTools;
    mode;
    constructor(ctx, initialMode, ownedTools) {
        this.ctx = ctx;
        this.ownedTools = ownedTools;
        this.mode = initialMode;
    }
    /** Keep approval decisions with the DSH policy chain. */
    install() {
        if (this.mode === 'plan') {
            this.ctx.tools.guard(exec => this.isOwnedDefinition(exec.definition) && !this.isReadOnly(exec)
                ? `Plan mode: ${exec.name} is disabled.` : undefined);
        }
        this.ctx.on('tools/pre-execute', async (exec, next) => {
            if (!this.isOwnedDefinition(exec.definition))
                return next();
            if (exec.signal.aborted)
                return { kind: 'cancel' };
            if (this.mode === 'plan' && !this.isReadOnly(exec)) {
                return {
                    kind: 'deny',
                    reason: `Plan mode blocks ${exec.name}; only read-only operations are available.`,
                };
            }
            // DSH owns the complete approval chain, including any tool-specific
            // sandbox approval. Wrapping allow in another ask prompts for the same
            // operation twice. Preserve DSH's allow, ask, deny, and cancel unchanged.
            return next();
        });
    }
    isReadOnly(exec) {
        const kind = TOOL_KINDS[exec.name.toLowerCase()] ?? 'mutable';
        if (kind === 'readonly')
            return true;
        return kind === 'mutable' && exec.name.toLowerCase() === 'bash' && isPlanReadOnlyBash(exec.arguments);
    }
    isOwnedDefinition(definition) {
        const visited = new Set();
        let current = definition;
        while (current !== undefined && !visited.has(current)) {
            if (this.ownedTools.has(current))
                return true;
            visited.add(current);
            current = current.origin;
        }
        return false;
    }
}
//# sourceMappingURL=permissions.js.map