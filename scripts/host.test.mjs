import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve, sep } from 'node:path';
import { apply, requireNative } from '@dsh-external/claude-code';
import { truncateOutput } from '../packages/host/dist/tools/bash.js';
import { consoleHint, consolePromptText, createConsoleProbe, registerConsoleRoute } from '../packages/host/dist/consoleEnv.js';

function mount(options = {}) {
  const tools = new Map(), listeners = new Map(), guards = [];
  const file = { text: 'one\r\ntwo\r\n', version: 'v1', mode: 'workspace-write' };
  const services = {
    sessions: { get: id => ({ id }) },
    workingDirectory: { get: () => process.cwd() },
    sandboxPolicy: { resolve: () => ({ mode: file.mode, workspaceRoot: process.cwd() }) },
    fs: {
      async resolve(path, { cwd = process.cwd() }) { return { targetKey: resolve(cwd, path), displayPath: path }; },
      contains(root, file) { return file.targetKey.startsWith(root.targetKey + sep); },
      processPath: target => target.targetKey,
      async stat() { return { version: file.version, type: 'file' }; },
      async *streamText() { yield file.text.slice(0, 4); yield file.text.slice(4); },
      async editText(_target, edit, expected, signal, policy) {
        assert.equal(policy.mode, 'workspace-write');
        assert.equal(expected.version, file.version);
        signal.throwIfAborted();
        const before = file.text;
        file.text = edit.replaceAll
          ? before.split(edit.oldString).join(edit.newString)
          : before.replace(edit.oldString, edit.newString);
        file.version += 'x';
        return { before, after: file.text, version: file.version };
      },
    },
    shell: { sandboxMode: 'workspace-write' },
  };
  apply({
    get: name => services[name], on: (name, fn) => listeners.set(name, fn),
    tools: { register: def => tools.set(def.name, def), guard: fn => guards.push(fn) },
    effect(fn) { fn(); }, emit(name) { assert.equal(name, 'fs/observed'); },
    waterfall: async (name, _target, _exec, next) => { assert.equal(name, 'fs/edit-intent'); return next(); },
  }, options);
  function exec(name, id = 'one') { return { name, definition: tools.get(name), agent: { id }, signal: new AbortController().signal }; }
  return { tools, exec, listeners, file, guards, services, gate: listeners.get('tools/pre-execute'),
    call: (name, args, id) => tools.get(name).execute(args, exec(name, id)) };
}

test('plugin registers headlessly, respects native search switch and validates configuration', () => {
  const { tools, listeners } = mount({ enableNativeSearch: false });
  assert.deepEqual([...tools.keys()], ['Read', 'Edit', 'Bash']);
  assert.deepEqual([...listeners.keys()].sort(), ['session/disposed', 'tools/pre-execute']);
  assert.throws(() => mount({ defaultPermissionMode: 'invalid' }), /defaultPermissionMode/);
  assert.equal(typeof requireNative().diffScreenBuffers, 'function');
});

test('plugin approvals delegate without overriding host decisions or waiting for an external UI', async () => {
  const allow = async () => ({kind:'allow'});
  const { gate, exec } = mount();
  assert.equal((await gate(exec('Read'), allow)).kind, 'allow');
  assert.equal((await gate(exec('Edit'), allow)).kind, 'ask');
  assert.equal((await gate({ ...exec('Edit'), definition: {name:'Edit'} }, allow)).kind, 'allow');
  assert.equal((await gate(exec('Bash'), async () => ({kind:'deny', reason:'policy'}))).kind, 'deny');
  assert.equal((await gate({ ...exec('Bash'), signal: AbortSignal.abort() }, allow)).kind, 'cancel');
  const plan = mount({ defaultPermissionMode: 'plan' });
  assert.equal((await plan.gate(plan.exec('Edit'), allow)).kind, 'deny');
  assert.match(plan.guards[0](plan.exec('Edit')), /Plan/);
  const auto = mount({ defaultPermissionMode: 'auto-edit' });
  assert.equal((await auto.gate(auto.exec('Edit'), allow)).kind, 'allow');
  assert.equal((await auto.gate(auto.exec('Bash'), allow)).kind, 'ask');
});

test('read, stale guard, read-only refusal and disposal are session scoped', async () => {
  const { call, listeners, file } = mount();
  const edit = {filePath: 'file', oldStr: 'two', newStr: 'updated'};
  assert.match(await call('Read', {filePath: 'file', offset: 2}), /2\ttwo\n\(End of file - total 2 lines\)/);
  await assert.rejects(call('Edit', edit, 'other'), /not been read/);
  file.mode = 'read-only';
  await assert.rejects(call('Edit', edit), /read-only/);
  file.mode = 'workspace-write';
  assert.deepEqual(await call('Edit', edit), { path: 'file', added: 1, removed: 1 });
  file.version = 'external';
  await assert.rejects(call('Edit', edit), /changed/);
  listeners.get('session/disposed')({id: 'one'});
  await assert.rejects(call('Edit', edit), /not been read/);
  await assert.rejects(call('Read', {filePath: 'file', limit: -1}), /integer/);
});

test('edit reports line changes from actual snapshots instead of match counts', async () => {
  async function edit(text, oldStr, newStr, replaceAll = false) {
    const fixture = mount();
    fixture.file.text = text;
    await fixture.call('Read', {filePath: 'file'});
    return fixture.call('Edit', {filePath: 'file', oldStr, newStr, replaceAll});
  }

  assert.deepEqual(await edit('token and token\r\n', 'token', 'value', true),
    {path: 'file', added: 1, removed: 1});
  assert.deepEqual(await edit('alpha\r\n', 'alpha', 'alpha\r\nbeta'),
    {path: 'file', added: 1, removed: 0});
  assert.deepEqual(await edit('alpha\r\nbeta\r\n', 'alpha\r\nbeta', 'alpha'),
    {path: 'file', added: 0, removed: 1});
});

test('workspace-write checks canonical roots and honors only explicitly granted extras', async () => {
  const { call, services } = mount();
  const filePath = '../sibling/file';
  const edit = {filePath, oldStr:'one', newStr:'updated'};
  await call('Read', {filePath});
  await assert.rejects(call('Edit', edit), /outside the writable workspace/);
  services.sandboxPolicy.resolve = () => ({mode: 'workspace-write', workspaceRoot: process.cwd(), additionalWritableRoots: [resolve('../sibling')]});
  assert.equal((await call('Edit', edit)).added, 1);
});

test('actual Rust search receives the session workspace, not the project root', async () => {
  const { call, services } = mount();
  services.workingDirectory.get = () => resolve('packages/shared/src');
  assert.equal(await call('Glob', {pattern:'*.ts'}), 'index.ts');
  assert.match(await call('Grep', {pattern:'interface SearchMatch'}), /^index.ts:\d+:\d+:/);
  services.workingDirectory.host = () => ({id:'other'});
  await assert.rejects(call('Glob', {pattern:'*.ts'}), /remote/);
});

test('UTF-8 output clipping keeps complete characters and correct omitted length', () => {
  const result = truncateOutput('中😀'.repeat(2000));
  assert.doesNotMatch(result, /�/);
  const [head, omitted, tail] = result.split(/\n… \[(\d+) bytes omitted\] …\n/);
  assert.equal(Buffer.byteLength(head + tail) + Number(omitted), 14000);
});

test('console inventory probes fixed argv once and shares one cached snapshot', async () => {
  const calls = [];
  const where = { node: 'C:\\Program Files\\nodejs\\node.exe', git: 'C:\\Program Files\\Git\\cmd\\git.exe' };
  const probe = createConsoleProbe(async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'where.exe' || command === 'which') {
      const found = where[String(args[0])];
      return found
        ? { code: 0, stdout: `${found}\n`, stderr: '', missing: false }
        : { code: 1, stdout: '', stderr: '', missing: false };
    }
    if (command === 'C:\\Program Files\\nodejs\\node.exe') return { code: 0, stdout: 'v22.19.0\n', stderr: '', missing: false };
    if (command === 'C:\\Program Files\\Git\\cmd\\git.exe') return { code: 1, stdout: '', stderr: 'fatal: not a git repository', missing: false };
    if (command === 'python') return { code: 9009, stdout: '', stderr: 'Python was not found; run without arguments to install from the Microsoft Store.', missing: false };
    return { code: null, stdout: '', stderr: '', missing: true };
  });
  const first = await probe.detect();
  assert.equal(await probe.detect(), first);
  assert.equal(probe.peek(), first);
  const byId = Object.fromEntries(first.consoles.map(row => [row.id, row]));
  assert.equal(byId.node.status, 'ready');
  assert.equal(byId.node.version, '22.19.0');
  assert.equal(byId.node.path, 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(byId.node.probe, 'C:\\Program Files\\nodejs\\node.exe --version');
  assert.equal(byId.python.status, 'missing');
  assert.equal(byId.git.status, 'error');
  assert.equal(byId.bash.status, 'missing');
  // One pass only: a second detect reuses the cache instead of spawning again.
  const made = calls.length;
  await probe.detect();
  assert.equal(calls.length, made);
  assert.match(consolePromptText(first), /- Node\.js: 22\.19\.0/);
  assert.doesNotMatch(consolePromptText(first), /Python|Git/);
  assert.equal(consolePromptText(undefined), '');
  assert.match(consoleHint('node build.js', first), /^\[console: Node\.js 22\.19\.0\]$/);
  assert.equal(consoleHint('ls -la', first), '');
});

test('console probe prefers the system install over sandbox runtime copies', async () => {
  const calls = [];
  const sandbox = 'C:\\Users\\Falling\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\python-3.10\\python.exe';
  const system = 'C:\\Python312\\python.exe';
  const probe = createConsoleProbe(async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'where.exe') {
      if (args[0] === 'python') return { code: 0, stdout: `${sandbox}\r\n${system}\r\n`, stderr: '', missing: false };
      if (args[0] === 'node') return { code: 0, stdout: 'C:\\Users\\Falling\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\node\\node.exe\n', stderr: '', missing: false };
      return { code: 1, stdout: '', stderr: '', missing: false };
    }
    if (command === system) return { code: 0, stdout: 'Python 3.12.1\n', stderr: '', missing: false };
    if (command === 'node') return { code: 0, stdout: 'v20.11.0\n', stderr: '', missing: false };
    return { code: null, stdout: '', stderr: '', missing: true };
  });
  const snapshot = await probe.detect();
  const byId = Object.fromEntries(snapshot.consoles.map(row => [row.id, row]));
  // The sandbox copy shadows PATH, but the probe executes and reports the system install.
  assert.equal(byId.python.status, 'ready');
  assert.equal(byId.python.version, '3.12.1');
  assert.equal(byId.python.path, system);
  assert.ok(calls.some(call => call[0] === system && call[1] === '--version'));
  assert.ok(!calls.some(call => call[0] === sandbox));
  // Only a sandbox copy exists: report the facts without presenting it as a system install.
  assert.equal(byId.node.status, 'sandbox');
  assert.equal(byId.node.version, '20.11.0');
  assert.match(byId.node.path, /sandbox_runtime/);
  assert.match(consolePromptText(snapshot), /- Node\.js: 20\.11\.0 \(app sandbox runtime copy at .+sandbox_runtime.+\)/);
  assert.match(consolePromptText(snapshot), /- Python: 3\.12\.1 \(C:\\Python312\\python\.exe\)/);
  assert.match(consoleHint('node build.js', snapshot), /^\[console: Node\.js 20\.11\.0 \(app sandbox runtime copy\)\]$/);
});

test('console probe checks standard PowerShell 7 installs when PATH only yields sandbox copies', async () => {
  const sandbox = 'C:\\Users\\Falling\\AppData\\Local\\Doubao\\User Data\\sandbox_runtime\\bases\\pwsh\\pwsh';
  const msi = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
  const store = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'pwsh.exe');
  const calls = [];
  const make = exists => createConsoleProbe(async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'where.exe') {
      if (args[0] === 'pwsh') return { code: 0, stdout: `${sandbox}\n`, stderr: '', missing: false };
      return { code: 1, stdout: '', stderr: '', missing: false };
    }
    if (command === msi) return { code: 0, stdout: '7.5.2\n', stderr: '', missing: false };
    if (command === store) return { code: 0, stdout: '7.6.4\n', stderr: '', missing: false };
    return { code: null, stdout: '', stderr: '', missing: true };
  }, exists);
  // The MSI install wins over the Store alias when both exist.
  let pwsh = (await make(async () => true).detect()).consoles.find(row => row.id === 'pwsh');
  assert.equal(pwsh.path, msi);
  assert.equal(pwsh.version, '7.5.2');
  // The Store alias is the fallback when there is no MSI install.
  pwsh = (await make(async path => path === store).detect()).consoles.find(row => row.id === 'pwsh');
  assert.equal(pwsh.path, store);
  assert.equal(pwsh.version, '7.6.4');
  assert.ok(!calls.some(call => call[0] === sandbox));
});

test('console route and model context mount only where DSH provides the services', async () => {
  const snapshot = { platform: 'win32', arch: 'x64', detectedAt: '2026-12-14T10:00:00.000Z', consoles: [
    { id: 'node', label: 'Node.js', command: 'node', probe: 'node --version', status: 'ready', version: '22.19.0' }] };
  const contexts = [], routes = [];
  const probe = { detect: async () => snapshot, peek: () => snapshot, reset: () => {} };
  const scope = {
    get: name => name === 'systemPrompt'
      ? { context: entry => { contexts.push(entry); return () => {}; }, getContextOrder: () => 220 }
      : name === 'connection'
        ? { fetch: { register: route => { routes.push(route); return () => {}; } } }
        : undefined,
    effect: fn => { fn(); },
  };
  registerConsoleRoute({ inject: (_deps, fn) => fn(scope) }, probe);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].name, 'claude-console-versions');
  assert.equal(contexts[0].order, 220);
  assert.equal(contexts[0].interpolate, false);
  assert.match(contexts[0].text({}), /- Node\.js: 22\.19\.0/);
  assert.equal(routes.length, 1);
  assert.deepEqual(routes[0].methods, ['GET']);
  const payload = await (await routes[0].fetch(new Request('http://local/api/claude.console'))).json();
  assert.equal(payload.ok, true);
  assert.equal(payload.value.consoles[0].version, '22.19.0');
  // A headless harness without inject keeps the plugin's tools untouched.
  registerConsoleRoute({}, probe);
});
