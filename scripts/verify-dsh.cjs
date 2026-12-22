// Run using DSH Desktop's Electron in Node mode. No user profile, credentials or model requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');

const install = process.env.DSH_INSTALL_DIR;
if (!install) throw new Error('Run this check in the DSH Desktop environment');
const dsh = name => require(require.resolve(`@deepseek-ai/${name}`, { paths: [install] }));

async function verify(temp) {
  const bundle = path.join(temp, 'bundle');
  const cwd = path.join(temp, 'work');
  fs.cpSync(path.join(__dirname, '../release'), bundle, { recursive: true });
  fs.mkdirSync(cwd);
  const manifest = require(path.join(bundle, 'package.json'));
  const local = createRequire(path.join(bundle, 'package.json'));
  const plugin = local(manifest.name);
  assert.equal(plugin.name, manifest.name);
  assert.equal(typeof plugin.requireNative().diffScreenBuffers, 'function');
  assert.ok(fs.readFileSync(path.join(bundle, manifest.dsh.bundle.patch), 'utf8').includes(`name: "${manifest.name}"`));
  for (const lang of ['zh', 'en']) assert.ok(local(`${manifest.name}/locale/${lang}.json`).meta.title);
  assert.ok(fs.statSync(local.resolve(`${manifest.name}/icon`)).size < 256 * 1024);
  assert.ok(!fs.existsSync(path.join(bundle, 'node_modules')));

  const rows = new Map(), loaded = new Map();
  globalThis.window = { __ModuleLoader__: { load: row => rows.set(row.chunk ? `./${row.chunk}` : row.id, row) } };
  try {
    // Desktop ships React in the browser module table.
    const provider = '@deepseek-ai/dsh-client-ui-react';
    const entry = require.resolve(`${provider}/client`, { paths: [install] });
    await import(pathToFileURL(entry).href);
    for (const chunk of ['client.rolldown-runtime.js', 'client.react.js', 'client.react-jsx-runtime.js']) {
      await import(pathToFileURL(path.join(path.dirname(entry), chunk)).href);
    }
    function load(id) {
      if (!loaded.has(id)) {
        const factory = rows.get(id)?.factory ?? rows.get(provider).provides[id];
        assert.equal(typeof factory, 'function', `Unknown browser dependency ${id}`);
        loaded.set(id, factory(load));
      }
      return loaded.get(id);
    }
    await import(pathToFileURL(local.resolve(`${manifest.name}/client`)).href);
    const client = load(manifest.name);
    assert.equal(typeof client.apply, 'function');
    console.log(`PASS client factory with DSH React ${load('react').version}`);
  } finally { delete globalThis.window; }

  const tools = dsh('dsh-tools');
  const ctx = new (dsh('cordis').Context)();
  // Use the installed collector without starting another HTTP listener.
  const { WebServer } = dsh('dsh-host-webserver');
  const web = { ctx, collectIndexInjections: WebServer.prototype.collectIndexInjections };
  const boot = kind => web.collectIndexInjections({ principal: { kind } });
  ctx.provide('webServer', web);
  ctx.on('webserver/index-inject', rows => rows.push({kind:'script-src', placement:'head', src:'bootstrap.js'}));
  const session = { id: 'isolated', header: { cwd } };
  const agent = { id: session.id, session };
  const filePath = 'example.txt';
  const target = path.join(cwd, filePath);
  fs.writeFileSync(target, 'first\r\nsecond\r\n');
  let serial = 0;
  async function execute(name, args) {
    const calls = [{ id: `test-${++serial}`, type: 'tool-call', name, arguments: JSON.stringify(args) }];
    const output = await ctx.tools.execute({ calls, signal: new AbortController().signal, agent });
    return output.results[0].result;
  }
  try {
    const { SystemPrompt, renderContextSections } = dsh('dsh-system-prompt');
    const { agentEvents, assembleContextFor } = dsh('dsh-agent');
    const routes = new Map();
    ctx.provide('connection', { fetch: { register(route) {
      routes.set(route.path, route);
      return () => { routes.delete(route.path); };
    } } });
    ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => undefined }) });
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
    ctx.provide('sessions', { get: id => id === session.id ? session : undefined });
    ctx.provide('workingDirectory', { get: () => cwd });
    const additionalWritableRoots = [];
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: cwd, additionalWritableRoots }) });
    await ctx.plugin(dsh('dsh-fs-local').LocalFileSystem, { cwd });
    await ctx.plugin(dsh('dsh-fs-observation-policy'));
    await ctx.plugin(tools.ToolsService);
    await ctx.plugin(dsh('dsh-tool-registry-native'));
    const edit = { filePath, oldStr: 'first', newStr: 'updated' };
    for (const mode of ['default', 'plan', 'auto-edit']) {
      const mounted = ctx.plugin(plugin, { defaultPermissionMode: mode });
      await mounted;
      try {
        const [splash, bootstrap] = boot('owner');
        assert.equal(splash.kind, 'script');
        assert.equal(splash.placement, 'head');
        assert.equal(bootstrap.src, 'bootstrap.js');
        assert.deepEqual(boot('guest'), [bootstrap]);
        assert.ok(splash.text.includes(fs.readFileSync(path.join(bundle, 'src/claude.svg'), 'base64')));
        assert.doesNotMatch(splash.text, /<\/script|setTimeout|setInterval|\binfinite\b/i);
        new (require('node:vm').Script)(splash.text);
        const route = routes.get('/api/claude.workflow');
        assert.ok(route, 'Workflow endpoint is mounted');
        const requestId = require('node:crypto').randomUUID();
        const registered = await route.fetch(new Request('http://localhost' + route.path, {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({sessionId:session.id, requestId}),
        }));
        assert.equal(registered.status, 200);
        const dispatch = agentEvents(ctx, agent);
        const message = dsh('dsh-llm').createUserMessage({
          source:{kind:'user',rpcId:requestId}, content:[{type:'text',text:'review changes'}],
        });
        const current = assembleContextFor(agent, new AbortController().signal);
        function workflow(assembly) {
          return renderContextSections(assembly).filter(row => row.name === 'claude-code-workflow');
        }
        dispatch.emit('agent/inbox/inserted', {message});
        assert.deepEqual(workflow(await ctx.systemPrompt.assemble(current)), []);
        dispatch.emit('agent/inbox/claimed', {message, turn:1});
        const assembly = await ctx.systemPrompt.assemble(current);
        const applied = workflow(assembly);
        assert.equal(applied.length, 1);
        assert.match(applied[0].text, /parallel work[\s\S]+Work in stages/);
        assert.deepEqual(workflow(ctx.systemPrompt.refreshContext(assembly,current)), applied);
        assert.deepEqual(message.content, [{type:'text',text:'review changes'}]);
        assert.deepEqual(workflow(await ctx.systemPrompt.assemble(assembleContextFor(agent,new AbortController().signal))), []);
        dispatch.emit('agent/status', {status:'idle'});
        assert.deepEqual(workflow(await ctx.systemPrompt.assemble(current)), []);
        console.log('PASS DSH inbox, workflow assembly, refresh and turn isolation');
        const entries = ctx.tools.getAll();
        assert.deepEqual(entries.map(t => t.name).sort(), ['Edit', 'Glob', 'Grep', 'Read']);
        for (const tool of entries) {
          tools.assertObjectJsonSchema(tool.parameters);
          tools.assertSupportedJsonSchema(tool.output.schema);
        }
        assert.equal((await execute('Glob', { pattern: '*.txt' })).value, filePath);
        assert.match((await execute('Grep', { pattern: 'second' })).value, /example\.txt:2:1: second/);
        assert.match((await execute('Read', { filePath })).value, /1\tfirst\n2\tsecond/);
        const result = await execute('Edit', edit);
        if (mode === 'auto-edit') {
          assert.equal(result.isError, false, JSON.stringify(result.content));
          assert.equal(fs.readFileSync(target, 'utf8'), 'updated\r\nsecond\r\n');
          const extra = path.join(temp, 'extra');
          fs.mkdirSync(extra);
          const outside = path.join(extra, 'outside.txt');
          fs.writeFileSync(outside, 'first');
          const externalEdit = {...edit, filePath: '../extra/outside.txt'};
          await execute('Read', {filePath: externalEdit.filePath});
          const denied = await execute('Edit', externalEdit);
          assert.match(denied.content[0].text, /outside the writable workspace/);
          assert.equal(fs.readFileSync(outside, 'utf8'), 'first');
          additionalWritableRoots.push(extra);
          assert.equal((await execute('Edit', externalEdit)).isError, false);
          assert.equal(fs.readFileSync(outside, 'utf8'), 'updated');
          fs.writeFileSync(target, 'external');
          assert.match((await execute('Edit', edit)).content[0].text, /changed since/);
          assert.equal(fs.readFileSync(target, 'utf8'), 'external');
        } else {
          assert.equal(result.isError, true);
          assert.equal(fs.readFileSync(target, 'utf8'), 'first\r\nsecond\r\n');
        }
        console.log(`PASS ${mode}: native search, DSH file service and policy`);
      } finally { await mounted.dispose(); }
      assert.deepEqual(boot('owner').map(row => row.src), ['bootstrap.js']);
      assert.equal(routes.has('/api/claude.workflow'), false);
      assert.equal(ctx.tools.getAll().length, 0);
    }
  } finally { await ctx.fiber.dispose(); }
}

// Wait until the worker releases Windows' lock on the native addon before removing the copy.
if (process.argv[2] === '--worker') {
  verify(process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const parent = fs.realpathSync(require('node:os').tmpdir());
  const temp = fs.mkdtempSync(path.join(parent, 'dsh-cc-verify-'));
  try {
    execFileSync(process.execPath, [__filename, '--worker', temp], { stdio: 'inherit', timeout: 30000 });
    console.log('PASS standalone bundle and Cordis unload');
  } finally {
    assert.equal(path.dirname(temp), parent);
    assert.equal(fs.realpathSync(temp), temp);
    fs.rmSync(temp, { recursive: true, maxRetries: 3 });
  }
}
