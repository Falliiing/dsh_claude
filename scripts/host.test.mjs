import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { apply, requireNative } from '@dsh-external/claude-code';
import { truncateOutput } from '../packages/host/dist/tools/bash.js';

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
