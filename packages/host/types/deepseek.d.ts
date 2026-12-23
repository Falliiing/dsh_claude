/**
 * @deepseek-ai/* 本地开发类型桩（stub）。
 *
 * 这些包由 deepseek-harness 仓库 vendored 提供、未发布到 npm，
 * 本地独立 typecheck 时以本文件提供最小类型形状；
 * 接入真实 DSH 仓库构建时，真实包的类型会替代本桩（本文件仅含 ambient 声明，不参与运行时）。
 */

declare module '@deepseek-ai/cordis' {
  import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
  export interface CordisLogger {
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
    success?(msg: string): void;
  }

  export interface Context {
    /** 按事件名注册监听器，返回取消函数 */
    on(event: string, listener: (...args: any[]) => unknown, options?: { prepend?: boolean }): () => void;
    emit(event: string, ...args: any[]): void;
    /** 可选取用服务；未挂载时返回 undefined */
    get(key: string): unknown;
    /** 可逆副作用：插件卸载时执行返回的清理函数 */
    effect(fn: () => (() => void) | void, label?: string): void;
    /** 仅在依赖服务就绪后运行回调；服务缺失时回调不执行，插件本身仍可加载 */
    inject(deps: readonly string[], callback: (scope: Context) => void): { dispose(): Promise<void> };
    plugin(...args: any[]): void;
    logger(name: string): CordisLogger;
    waterfall(event: string, ...args: any[]): Promise<any>;
    tools: {
      register(tool: ToolDefinition): () => void;
      guard(guard: (exec: ToolExecution) => string | undefined): () => void;
      getAll?(): readonly ToolDefinition[];
    };
  }

  export class Service {
    constructor(ctx: Context, name: string);
  }
}

declare module '@deepseek-ai/dsh-tools' {
  export interface ToolExecution {
    readonly name: string;
    readonly arguments: unknown;
    readonly signal: AbortSignal;
    readonly agent?: { readonly id: string };
    readonly definition?: ToolDefinition;
  }

  export interface ToolRunContext extends ToolExecution {
    readonly callId: string;
    deferContext(context: unknown): void;
    concludeTurn(): void;
  }

  export interface ToolOutputDefinition {
    readonly schema: Record<string, unknown>;
    render(args: unknown, value: any): Array<{ type: 'text'; text: string }>;
    presentationMeta?(args: unknown, value: any): unknown;
  }

  export interface ToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: ToolOutputDefinition;
    readonly origin?: ToolDefinition;
    readonly host?: 'bound' | 'explicit' | 'independent';
    execute(args: unknown, exec: ToolRunContext): Promise<any>;
    isConcurrencySafe?(args: unknown): boolean;
  }

}
