/** Permission gate limited to the exact tool definitions registered by this plugin. */
import type { Context } from '@deepseek-ai/cordis';
import type { PermissionMode, ToolKind } from '@dsh-external/cc-shared';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import { isPlanReadOnlyBash } from './tools/bash.js';

/** 工具的默认变更分类；未列出的按 DSH 工具元数据 fallback */
const TOOL_KINDS: Record<string, ToolKind> = {
  read: 'readonly',
  grep: 'readonly',
  glob: 'readonly',
  edit: 'mutable',
  bash: 'mutable',
  // A delegated child can have write-capable tools, so it is never readonly.
  subagent: 'mutable',
};

export class PermissionEngine {
  readonly mode: PermissionMode;

  constructor(
    private ctx: Context,
    initialMode: PermissionMode,
    private readonly ownedTools: ReadonlySet<ToolDefinition>,
  ) {
    this.mode = initialMode;
  }

  /** Keep approval decisions with the DSH policy chain. */
  install(): void {
    if (this.mode === 'plan') {
      this.ctx.tools.guard(exec => this.isOwnedDefinition(exec.definition) && !this.isReadOnly(exec)
        ? `Plan mode: ${exec.name} is disabled.` : undefined);
    }
    this.ctx.on('tools/pre-execute', async (
      exec: ToolExecution,
      next: () => Promise<PreToolDecision>,
    ): Promise<PreToolDecision> => {
      if (!this.isOwnedDefinition(exec.definition)) return next();
      if (exec.signal.aborted) return { kind: 'cancel' };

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

  private isReadOnly(exec: ToolExecution): boolean {
    const kind = TOOL_KINDS[exec.name.toLowerCase()] ?? 'mutable';
    if (kind === 'readonly') return true;
    return kind === 'mutable' && exec.name.toLowerCase() === 'bash' && isPlanReadOnlyBash(exec.arguments);
  }

  private isOwnedDefinition(definition: ToolDefinition | undefined): boolean {
    const visited = new Set<ToolDefinition>();
    let current = definition;
    while (current !== undefined && !visited.has(current)) {
      if (this.ownedTools.has(current)) return true;
      visited.add(current);
      current = current.origin;
    }
    return false;
  }
}

type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string; displayReason?: { readonly en: string; readonly [locale: string]: string } };
