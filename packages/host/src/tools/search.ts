import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { NativeCore } from '../native.js';
import { optionalPositiveInteger, requireObject, requireString, searchRoot } from './runtime.js';
import { truncateOutput } from './bash.js';

export function createSearchTool(ctx: Context, native: NativeCore, name: 'Grep' | 'Glob'): ToolDefinition {
  const grep = name === 'Grep';
  return {
    name,
    description: grep ? 'Search the current workspace by regex. Returns path:line:byte-column and text.'
      : 'List files in the current workspace matching a glob, respecting ignore files.',
    parameters: {
      type: 'object', required: ['pattern'], additionalProperties: false,
      properties: {
        pattern: { type: 'string', description: grep ? 'Regular expression' : 'Glob, e.g. src/**/*.ts' },
        ...(grep ? { glob: { type: 'string' }, maxResults: { type: 'integer' } } : { limit: { type: 'integer' } }),
      },
    },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    isConcurrencySafe: () => true,
    async execute(raw, exec) {
      const args = requireObject(raw, name);
      const pattern = requireString(args, 'pattern', name);
      const limit = optionalPositiveInteger(args, grep ? 'maxResults' : 'limit', grep ? 200 : 1000, 5000, name);
      const root = await searchRoot(ctx, exec);
      const lines = grep
        ? (await native.fastGrep(root, pattern, args.glob === undefined ? undefined : requireString(args, 'glob', name), limit))
          .map(m => `${m.path}:${m.line}:${m.column}: ${m.content}`)
        : await native.fastGlob(root, pattern, limit);
      exec.signal.throwIfAborted();
      return truncateOutput(lines.join('\n') || 'No matches');
    },
  };
}
