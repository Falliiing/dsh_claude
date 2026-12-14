import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { createGithub } from './github.js';

/**
 * Owner-only Skills management route for the Claude workspace.
 *
 * Reading uses DSH's own skill registry with the addressed session's Agent
 * scope. GitHub import only ever adds a new directory to this plugin's own
 * managed library, never writes to a user or project skill root, never
 * overwrites an existing skill and never runs repository code.
 */

const ROUTE_PATH = '/api/claude.skills';
const PROVIDER = 'claude-code-managed';
// Lower ranks win a duplicate name. Managed imports lose to every DSH root.
const MANAGED_RANK = 900;
const MAX_DOC = 128 * 1024;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface SkillInvocation {
  readonly modelInvocable: boolean;
  readonly userInvocable: boolean;
}
interface SkillSummary {
  readonly path?: string;
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation: SkillInvocation;
  readonly source: string;
  readonly provider: string;
  readonly resourceBase?: { readonly kind: 'directory'; readonly path: string };
}
interface SkillDefinition extends SkillSummary {
  readonly content: string;
}
interface SkillCandidate extends SkillSummary {
  readonly rank: number;
  readonly locator: unknown;
}
interface SkillLookupOptions {
  readonly cwd?: string;
  readonly host?: string;
  readonly signal?: AbortSignal;
}
interface SkillViewOptions extends SkillLookupOptions {
  readonly scope?: unknown;
}
interface SkillRegistry {
  registerProvider(create: (control: { signal: AbortSignal; invalidate(): void }) => {
    name: string;
    list(options: SkillLookupOptions): Promise<readonly SkillCandidate[]>;
    get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined>;
  }): () => void;
  list(options?: SkillViewOptions): Promise<readonly SkillSummary[]>;
  snapshot?(options?: SkillViewOptions): Promise<{ skills: readonly SkillSummary[]; complete: boolean }>;
  get(name: string, options?: SkillViewOptions): Promise<SkillDefinition | undefined>;
}
interface Agent {
  readonly id: string;
  readonly session: unknown;
}
interface AgentsService {
  get(id: string): Agent | undefined;
}
interface SessionsService {
  get(id: string): { readonly header?: { readonly cwd?: string } } | undefined;
}
interface WorkingDirectoryService {
  host?(session: unknown): { readonly id: string; readonly cwd: string } | undefined;
  ensure?(agent: unknown, signal: AbortSignal): Promise<string>;
  readonly defaultDirectory?: string;
}
interface AgentPresetsService {
  serviceFor?(agent: unknown, name: string): SkillRegistry | undefined;
}
interface ConnectionService {
  fetch: {
    register(route: {
      path: string;
      methods: readonly string[];
      requestBody: 'buffered';
      fetch(request: Request): Promise<Response>;
    }): (() => Promise<void>) | (() => void);
  };
}

class RouteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function service<T>(ctx: Context, key: string): T | undefined {
  return ctx.get(key) as T | undefined;
}

/** The plugin's own managed library, never a user or project skill root. */
export function managedSkillRoot(): string {
  const configured = process.env.DSH_HOME?.trim();
  const home = configured && isAbsolute(configured) ? resolve(configured) : join(homedir(), '.dsh');
  return join(home, 'claude-code', 'skills');
}

function scalar(value: string): string {
  const text = value.trim();
  if (text.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === 'string' ? parsed : '';
    } catch {
      return '';
    }
  }
  if (text.startsWith("'")) return text.endsWith("'") ? text.slice(1, -1).replaceAll("''", "'") : '';
  return text.replace(/\s+#.*$/, '').trim();
}

/** Parse the same deliberately small frontmatter subset the importer accepts. */
function parseSkill(text: string): { name: string; description: string; content: string } | undefined {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trimEnd() !== '---' || text.includes('\0')) return;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (end <= 1 || end > 500) return;
  const fields = new Map<string, string>();
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s|^#/.test(line)) continue;
    const field = /^([\w-]+)\s*:(?:\s+(.*))?$/.exec(line);
    if (!field) return;
    const key = field[1];
    if (key !== 'name' && key !== 'description') continue;
    if (fields.has(key)) return;
    let value = (field[2] || '').trim();
    if (key === 'description') {
      const block = /^[>|][-+0-9]*$/.test(value);
      if (block) value = '';
      while (i + 1 < end && /^\s/.test(lines[i + 1])) value += ' ' + lines[++i].trim();
      value = block ? value.trim() : scalar(value);
    } else value = scalar(value);
    fields.set(key, value);
  }
  const name = fields.get('name') ?? '';
  const description = (fields.get('description') ?? '').replace(/\s+/g, ' ').trim();
  if (!SKILL_NAME.test(name) || !description) return;
  return { name, description: description.slice(0, 1024), content: lines.slice(end + 1).join('\n').replace(/^\n+/, '') };
}

async function readSkill(file: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return;
    throw error;
  }
  // Imported skills are plain files written by this plugin. Never follow links.
  if (!info.isFile() || info.size === 0 || info.size > MAX_DOC) return;
  const parsed = parseSkill(await readFile(file, 'utf8'));
  if (!parsed) return;
  const directory = dirname(file);
  const summary = {
    name: parsed.name,
    description: parsed.description,
    path: file,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'custom',
    provider: PROVIDER,
    resourceBase: { kind: 'directory' as const, path: directory },
  };
  return { summary, content: parsed.content };
}

function createManagedProvider(root: string) {
  return {
    name: PROVIDER,
    async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[]> {
      let entries;
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const candidates: SkillCandidate[] = [];
      for (const entry of entries) {
        options.signal?.throwIfAborted();
        // Staging directories and links are never published as skills.
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const file = join(root, entry.name, 'SKILL.md');
        const skill = await readSkill(file, options.signal);
        if (skill) candidates.push({ ...skill.summary, rank: MANAGED_RANK, locator: { file } });
      }
      return candidates;
    },
    async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
      const locator = candidate.locator as { file?: unknown } | undefined;
      if (typeof locator?.file !== 'string') return;
      const skill = await readSkill(locator.file);
      return skill ? { ...skill.summary, content: skill.content } : undefined;
    },
  };
}

function json(value: unknown, status = 200): Response {
  return Response.json({ ok: true, value }, { status, headers: { 'cache-control': 'no-store' } });
}
function failure(status: number, message: string): Response {
  return Response.json({ ok: false, error: { message } }, { status, headers: { 'cache-control': 'no-store' } });
}

/** Resolve the registry view of one session, keeping its Agent scope when live. */
async function view(ctx: Context, sessionId: string, signal: AbortSignal) {
  const workingDirectory = service<WorkingDirectoryService>(ctx, 'workingDirectory');
  const agent = sessionId ? service<AgentsService>(ctx, 'agents')?.get(sessionId) : undefined;
  if (agent) {
    const host = workingDirectory?.host?.(agent.session);
    const cwd = host?.cwd ?? (workingDirectory?.ensure ? await workingDirectory.ensure(agent, signal) : undefined);
    if (!cwd) throw new RouteError(409, '无法解析该会话的工作目录。');
    return { options: { cwd, ...(host ? { host: host.id } : {}), signal, scope: agent } as SkillViewOptions, scoped: true };
  }
  const session = sessionId ? service<SessionsService>(ctx, 'sessions')?.get(sessionId) : undefined;
  const cwd = session?.header?.cwd ?? workingDirectory?.defaultDirectory;
  return { options: { ...(cwd ? { cwd } : {}), signal } as SkillViewOptions, scoped: false };
}

function registryFor(ctx: Context, scope: unknown): SkillRegistry {
  const presets = service<AgentPresetsService>(ctx, 'agentPresets');
  const scoped = scope === undefined ? undefined : presets?.serviceFor?.(scope, 'skills');
  const registry = scoped ?? service<SkillRegistry>(ctx, 'skills');
  if (!registry) throw new RouteError(503, '当前 DSH 配置未启用技能目录。');
  return registry;
}

function wire(skill: SkillSummary) {
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    ...(skill.path === undefined ? {} : { path: skill.path }),
    source: skill.source,
    provider: skill.provider,
    invocation: { modelInvocable: skill.invocation.modelInvocable, userInvocable: skill.invocation.userInvocable },
  };
}

async function catalog(ctx: Context, sessionId: string, signal: AbortSignal) {
  const { options, scoped } = await view(ctx, sessionId, signal);
  const registry = registryFor(ctx, options.scope);
  if (registry.snapshot) {
    const snapshot = await registry.snapshot(options);
    return { skills: snapshot.skills.map(wire), complete: scoped && snapshot.complete, readOnly: false };
  }
  return { skills: (await registry.list(options)).map(wire), complete: scoped, readOnly: false };
}

async function existingNames(ctx: Context, sessionId: string, signal: AbortSignal): Promise<Set<string>> {
  const { options } = await view(ctx, sessionId, signal);
  let registry: SkillRegistry | undefined;
  try {
    registry = registryFor(ctx, options.scope);
  } catch {
    registry = service<SkillRegistry>(ctx, 'skills');
  }
  const skills = registry ? await registry.list(options) : [];
  return new Set(skills.map(skill => skill.name));
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

async function handle(
  ctx: Context,
  request: Request,
  github: ReturnType<typeof createGithub>,
  invalidate: () => void,
): Promise<Response> {
  const signal = request.signal;
  const listing = request.method === 'GET';
  let body: Record<string, unknown> = {};
  if (!listing) {
    try {
      const parsed: unknown = await request.json();
      body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return failure(400, '请求格式无效。');
    }
  }
  const sessionId = listing ? new URL(request.url).searchParams.get('sessionId') ?? '' : text(body.sessionId);
  const action = listing ? 'list' : text(body.action);
  if (action === 'list') return json(await catalog(ctx, sessionId, signal));
  if (action === 'detail') {
    const name = text(body.name);
    if (!SKILL_NAME.test(name)) return failure(400, '技能名无效。');
    const { options } = await view(ctx, sessionId, signal);
    const definition = await registryFor(ctx, options.scope).get(name, options);
    if (!definition) return failure(404, '该技能不存在或当前不可用。');
    return json({ name: definition.name, content: definition.content });
  }
  if (action === 'toggle') return failure(409, '技能启停由其来源管理，此处只读。');
  if (action === 'preview') {
    const url = text(body.url);
    if (!url) return failure(400, '缺少仓库地址。');
    return json(await github.preview(url, await existingNames(ctx, sessionId, signal), signal));
  }
  if (action === 'install') {
    const input = { url: text(body.url), commit: text(body.commit), path: text(body.path), name: text(body.name) };
    if (!input.url || !input.commit || !input.path || !input.name) return failure(400, '安装参数不完整。');
    const result = await github.install(input, await existingNames(ctx, sessionId, signal), signal);
    invalidate();
    return json(result);
  }
  return failure(400, '未知的技能操作。');
}

/**
 * Register the managed provider and the owner-only route when DSH mounts the
 * matching services. Missing services leave the plugin's tools unaffected.
 */
export function registerSkillRoute(ctx: Context): void {
  // Headless harnesses without optional composition keep the plugin's tools only.
  if (typeof (ctx as { inject?: unknown }).inject !== 'function') return;
  const root = managedSkillRoot();
  // One importer instance keeps preview tickets and their install bound together.
  const github = createGithub(root);
  let invalidate = () => {};
  ctx.inject(['skills'], scope => {
    const registry = scope.get('skills') as SkillRegistry;
    scope.effect(() => registry.registerProvider(control => {
      invalidate = control.invalidate;
      return createManagedProvider(root);
    }));
  });
  ctx.inject(['connection'], scope => {
    const connection = scope.get('connection') as ConnectionService;
    const lifetime = new AbortController();
    scope.effect(() => {
      const dispose = connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async request => {
          try {
            const scoped = new Request(request, { signal: AbortSignal.any([request.signal, lifetime.signal]) });
            return await handle(scope, scoped, github, () => invalidate());
          } catch (error) {
            return failure(error instanceof RouteError ? error.status : 500, error instanceof Error ? error.message : '技能请求失败。');
          }
        },
      });
      return () => { lifetime.abort(); void dispose?.(); };
    });
  });
}
