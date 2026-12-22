/** 工具的默认变更分类；未列出的按 DSH 工具元数据 fallback */
const TOOL_KINDS = {
    Read: 'readonly',
    Grep: 'readonly',
    Glob: 'readonly',
    Edit: 'mutable',
    Bash: 'mutable',
    // A delegated child can have write-capable tools, so it is never readonly.
    Subagent: 'mutable',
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
    /** Register DSH's allow/deny/ask waterfall. `next()` delegates to DSH policy. */
    install() {
        if (this.mode === 'plan') {
            this.ctx.tools.guard(exec => this.isOwnedDefinition(exec.definition) && TOOL_KINDS[exec.name] !== 'readonly'
                ? `Plan mode: ${exec.name} is disabled.` : undefined);
        }
        this.ctx.on('tools/pre-execute', async (exec, next) => {
            if (!this.isOwnedDefinition(exec.definition))
                return next();
            if (exec.signal.aborted)
                return { kind: 'cancel' };
            const kind = TOOL_KINDS[exec.name] ?? 'mutable';
            if (this.mode === 'plan' && kind !== 'readonly') {
                return {
                    kind: 'deny',
                    reason: `Plan mode only permits readonly tools owned by this plugin; ${exec.name} was not run.`,
                };
            }
            if (kind === 'readonly' || this.mode === 'bypass')
                return next();
            if (this.mode === 'auto-edit' && exec.name === 'Edit')
                return next();
            const decision = await next();
            if (exec.signal.aborted)
                return { kind: 'cancel' };
            if (decision.kind !== 'allow')
                return decision;
            // The host resolves ask, including rejection when no answerer is available.
            return {
                kind: 'ask',
                reason: `Permission mode ${this.mode} requires approval before running ${exec.name}.`,
                displayReason: {
                    en: `Allow ${exec.name} to run?`,
                },
            };
        });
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