import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { requireObject, requireString } from './runtime.js';

export interface Delegation {
  getProvider(name: string): { capabilities: { depthLimit?: boolean } } | undefined;
  resolveMaxDepth(): number | undefined;
  startActivation(options: {
    parent: NonNullable<ToolRunContext['agent']>; provider: string; label: string;
    prompt: Array<{ type: 'text'; text: string }>; delivery: 'parent'; signal: AbortSignal; maxDepth?: number;
  }): Promise<{ name: string }>;
}

export function createSubagentTool(service: Delegation): ToolDefinition {
  return {
    name: 'Subagent', description: 'Delegate a task to a managed DSH child. Results arrive in this session.',
    parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'], additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
    async execute(raw, exec) {
      const prompt = requireString(requireObject(raw, 'Subagent'), 'prompt', 'Subagent');
      exec.signal.throwIfAborted();
      if (!exec.agent || !service.getProvider('spawn')?.capabilities.depthLimit) throw new Error('DSH delegation unavailable');
      const started = await service.startActivation({
        parent: exec.agent, provider: 'spawn', label: 'Claude workspace', delivery: 'parent',
        prompt: [{ type: 'text', text: prompt }], signal: exec.signal, maxDepth: service.resolveMaxDepth(),
      });
      return `Started ${started.name}`;
    },
  };
}
