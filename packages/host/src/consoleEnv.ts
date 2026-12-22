/**
 * Local console inventory shared by the Claude workspace page and the model.
 *
 * One detection pass serves every consumer: the UI reads it through the
 * owner-only route, and the model reads the cached snapshot through a
 * synchronous system prompt context, so no turn pays for probing again.
 * Every probe is a fixed argv with no user input and no shell, so nothing a
 * session types can reach the command line.
 */
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';

export type ConsoleStatus = 'ready' | 'sandbox' | 'missing' | 'error';

export interface ConsoleEntry {
  readonly id: string;
  readonly label: string;
  /** Human facing command name, also used to resolve the executable path. */
  readonly command: string;
  /** The exact argv this plugin ran, shown so a version is reproducible. */
  readonly probe: string;
  readonly status: ConsoleStatus;
  readonly version?: string;
  readonly path?: string;
  readonly detail?: string;
  readonly error?: string;
}

export interface ConsoleSnapshot {
  readonly platform: string;
  readonly arch: string;
  readonly detectedAt: string;
  readonly consoles: readonly ConsoleEntry[];
}

export interface ConsoleRunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly missing: boolean;
}

export type ConsoleRunner = (command: string, args: readonly string[]) => Promise<ConsoleRunResult>;

interface ConsoleDefinition {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly exec: string;
  readonly args: readonly string[];
  readonly windowsOnly?: boolean;
  /** Standard install locations to probe when PATH only yields sandbox copies. */
  readonly wellKnown?: readonly string[];
}

const ROUTE_PATH = '/api/claude.console';
const TIMEOUT_MS = 8_000;
const MAX_DETAIL = 400;
const VERSION = /(\d+\.\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?)/;
const ABSENT = /not recognized|was not found|no such file|command not found|cannot find|is not installed/i;
/** App sandbox runtime copies (e.g. Doubao bases) shadow PATH but are not the system install. */
const SANDBOX_PATH = /[\\/]sandbox_runtime[\\/]/i;
const WINDOWS_EXECUTABLE = /\.(?:exe|cmd|bat|com)$/i;

const defaultRunner: ConsoleRunner = (command, args) => new Promise(resolve => {
  execFile(command, [...args], { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 256 * 1024, encoding: 'utf8' },
    (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? null : 0;
      resolve({
        code,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        missing: !!error && (error as NodeJS.ErrnoException).code === 'ENOENT',
      });
    });
});

function definitions(): ConsoleDefinition[] {
  const windows = platform() === 'win32';
  const powershell = ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'];
  // Standard PowerShell 7 channels (MSI, then the Store alias) count even when PATH misses them.
  const pwshWellKnown = windows
    ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
        ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe')] : [])]
    : [];
  const all: ConsoleDefinition[] = [
    { id: 'powershell', label: 'Windows PowerShell', command: 'powershell', exec: 'powershell.exe', args: powershell, windowsOnly: true },
    { id: 'pwsh', label: 'PowerShell 7', command: 'pwsh', exec: 'pwsh', args: powershell, wellKnown: pwshWellKnown },
    { id: 'cmd', label: 'Command Prompt', command: 'cmd', exec: 'cmd.exe', args: ['/d', '/c', 'ver'], windowsOnly: true },
    { id: 'bash', label: 'Bash', command: 'bash', exec: 'bash', args: ['--version'] },
    { id: 'python', label: 'Python', command: 'python', exec: 'python', args: ['--version'] },
    { id: 'py', label: 'Python launcher', command: 'py', exec: 'py', args: ['-3', '--version'], windowsOnly: true },
    { id: 'node', label: 'Node.js', command: 'node', exec: 'node', args: ['--version'] },
    // npm ships as a .cmd shim on Windows, which only a command interpreter can start.
    windows
      ? { id: 'npm', label: 'npm', command: 'npm', exec: 'cmd.exe', args: ['/d', '/s', '/c', 'npm --version'] }
      : { id: 'npm', label: 'npm', command: 'npm', exec: 'npm', args: ['--version'] },
    { id: 'git', label: 'Git', command: 'git', exec: 'git', args: ['--version'] },
  ];
  return all.filter(item => !item.windowsOnly || windows);
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '';
}

function parseVersion(text: string): string | undefined {
  return VERSION.exec(firstLine(text))?.[1];
}

export interface ConsoleProbe {
  detect(): Promise<ConsoleSnapshot>;
  peek(): ConsoleSnapshot | undefined;
  reset(): void;
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

/** Every path the command resolves to, in PATH order. */
async function candidates(run: ConsoleRunner, command: string): Promise<string[]> {
  const result = await run(platform() === 'win32' ? 'where.exe' : 'which', [command]);
  if (result.missing || result.code !== 0) return [];
  return lines(result.stdout);
}

/** Prefer the system install over sandbox copies; on Windows also prefer executable extensions. */
function pickCandidate(paths: string[]): string | undefined {
  const system = paths.filter(path => !SANDBOX_PATH.test(path));
  return platform() === 'win32'
    ? system.find(path => WINDOWS_EXECUTABLE.test(path)) ?? system[0]
    : system[0];
}

export type PathCheck = (path: string) => Promise<boolean>;

const defaultExists: PathCheck = async path => {
  try { await access(path); return true; } catch { return false; }
};

export function createConsoleProbe(run: ConsoleRunner = defaultRunner, exists: PathCheck = defaultExists): ConsoleProbe {
  let cached: ConsoleSnapshot | undefined;
  let pending: Promise<ConsoleSnapshot> | undefined;

  async function probeOne(definition: ConsoleDefinition): Promise<ConsoleEntry> {
    // Resolve first: the bare command may point at a sandbox runtime copy, so the
    // probe executes the system install itself and reports that exact path and argv.
    const where = await candidates(run, definition.command).catch(() => [] as string[]);
    let resolved = pickCandidate(where);
    if (!resolved) {
      // Standard install channels still count when PATH only has sandbox copies.
      for (const known of definition.wellKnown ?? []) {
        if (await exists(known)) { resolved = known; break; }
      }
    }
    let exec = definition.exec;
    let args: readonly string[] = definition.args;
    if (resolved) {
      // npm ships as a .cmd shim on Windows, which only a command interpreter can start.
      if (definition.id === 'npm' && platform() === 'win32') args = ['/d', '/s', '/c', `"${resolved}" --version`];
      else exec = resolved;
    }
    const base = {
      id: definition.id,
      label: definition.label,
      command: definition.command,
      probe: `${exec} ${args.join(' ')}`,
    };
    let result: ConsoleRunResult;
    try {
      result = await run(exec, args);
    } catch (error) {
      return { ...base, status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const detail = output.slice(0, MAX_DETAIL);
    const version = parseVersion(result.stdout) ?? parseVersion(result.stderr);
    if (version) {
      const shown = resolved ?? where[0];
      // PATH's only hit is an app sandbox copy: report the facts without
      // presenting it as an installed system console.
      const status: ConsoleStatus = !resolved && shown && SANDBOX_PATH.test(shown) ? 'sandbox' : 'ready';
      return { ...base, status, version, detail, ...(shown ? { path: shown } : {}) };
    }
    if (result.missing || ABSENT.test(output)) return { ...base, status: 'missing', detail };
    return { ...base, status: 'error', detail, error: firstLine(output) || `exit ${result.code ?? 'unknown'}` };
  }

  async function detect(): Promise<ConsoleSnapshot> {
    if (cached) return cached;
    pending ??= (async () => {
      const consoles = await Promise.all(definitions().map(probeOne));
      cached = { platform: platform(), arch: arch(), detectedAt: new Date().toISOString(), consoles };
      return cached;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  return { detect, peek: () => cached, reset: () => { cached = undefined; } };
}

/** The single inventory every consumer shares. */
export const consoleProbe = createConsoleProbe();

/** Model facing facts. Empty text contributes nothing to an assembly. */
export function consolePromptText(snapshot: ConsoleSnapshot | undefined): string {
  const rows = (snapshot?.consoles ?? []).filter(row => row.status === 'ready' || row.status === 'sandbox');
  if (!rows.length) return '';
  return [
    'Local console versions already detected on this machine. Reuse them instead of probing again:',
    ...rows.map(row => `- ${row.label}: ${row.version}${row.status === 'sandbox'
      ? ` (app sandbox runtime copy${row.path ? ` at ${row.path}` : ''}, not a system install)`
      : row.path ? ` (${row.path})` : ''}`),
  ].join('\n');
}

const MATCHERS: Readonly<Record<string, RegExp>> = {
  powershell: /(?:^|[\s;&|("'`])powershell(?:\.exe)?\b/i,
  pwsh: /(?:^|[\s;&|("'`])pwsh(?:\.exe)?\b/i,
  cmd: /(?:^|[\s;&|("'`])cmd(?:\.exe)?\b/i,
  bash: /(?:^|[\s;&|("'`])(?:ba|z)?sh(?:\.exe)?\b/i,
  python: /(?:^|[\s;&|("'`])python(?:3(?:\.\d+)?)?(?:\.exe)?\b/i,
  py: /(?:^|[\s;&|("'`])py(?:\.exe)?\b/i,
  node: /(?:^|[\s;&|("'`])node(?:\.exe)?\b/i,
  npm: /(?:^|[\s;&|("'`])npm(?:\.cmd)?\b/i,
  git: /(?:^|[\s;&|("'`])git(?:\.exe)?\b/i,
};

/** One line appended to a shell result, so a tool call also states the versions it ran against. */
export function consoleHint(command: string, snapshot: ConsoleSnapshot | undefined): string {
  const rows = (snapshot?.consoles ?? []).filter(row => (row.status === 'ready' || row.status === 'sandbox') && MATCHERS[row.id]?.test(command));
  if (!rows.length) return '';
  return `[console: ${rows.map(row => `${row.label} ${row.version}${row.status === 'sandbox' ? ' (app sandbox runtime copy)' : ''}`).join('; ')}]`;
}

interface SystemPromptService {
  context(entry: {
    name: string;
    order: number;
    text: string | ((context: unknown) => string);
    interpolate?: boolean;
    required?: boolean;
  }): () => void;
  getContextOrder?(name: string): number;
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

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * Mount the read-only route and the model context where DSH provides the
 * matching services. Headless harnesses keep the plugin's tools untouched.
 */
export function registerConsoleRoute(ctx: Context, probe: ConsoleProbe = consoleProbe): void {
  if (typeof (ctx as { inject?: unknown }).inject !== 'function') return;
  ctx.inject(['systemPrompt'], scope => {
    const prompt = scope.get('systemPrompt') as SystemPromptService | undefined;
    if (!prompt?.context) return;
    // Detection is fire and forget: the provider below stays synchronous and
    // simply contributes nothing until the first pass lands.
    void probe.detect().catch(() => {});
    scope.effect(() => prompt.context({
      name: 'claude-console-versions',
      order: prompt.getContextOrder?.('PLUGIN_CLIS') ?? 220,
      interpolate: false,
      text: () => consolePromptText(probe.peek()),
    }));
  });
  ctx.inject(['connection'], scope => {
    const connection = scope.get('connection') as ConnectionService | undefined;
    if (!connection?.fetch?.register) return;
    const lifetime = new AbortController();
    scope.effect(() => {
      const dispose = connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async request => {
          try {
            const signal = AbortSignal.any([request.signal, lifetime.signal]);
            signal.throwIfAborted();
            return Response.json({ ok: true, value: await probe.detect() }, { headers: NO_STORE });
          } catch (error) {
            return Response.json(
              { ok: false, error: { message: error instanceof Error ? error.message : '控制台检测失败。' } },
              { status: 500, headers: NO_STORE },
            );
          }
        },
      });
      return () => { lifetime.abort(); void dispose?.(); };
    });
  });
}
