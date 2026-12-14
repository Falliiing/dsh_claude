import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { messagesOf, send } from '../src/session.ts';
import { defaults, initialNav, navigate, switchDestination, draftKey, promptText, validatePrefs, artifactsOf } from '../src/desktop.ts';

test('one DSH request identity, including failed and empty submissions', async () => {
  let attempts = 0, abandoned = 0;
  const session = {
    beginSubmission(input) {
      assert.deepEqual(input, {mode:'queue', text:'hello', attachments:[]});
      return {requestId:`id${++attempts}`, abandon() { abandoned++; }};
    },
    async prompt(content, mode, signal, id) {
      assert.deepEqual(content, [{type:'text', text:'hello'}]);
      assert.equal(mode, 'queue'); assert.equal(signal, undefined); assert.equal(id, `id${attempts}`);
      return attempts === 1 ? {ok:false, error:{message:'refused'}} : {ok:true, value:{accepted:true}};
    },
  };
  await send(session, ' ');
  await assert.rejects(send(session, ' hello '), /refused/);
  await send(session, 'hello');
  assert.deepEqual([attempts, abandoned], [2, 1]);
});

test('Chat shows messages, actual native result, and partial text without internal context', async () => {
  const native = createRequire(import.meta.url)('../crates/dsh-cc-core');
  const paths = await native.fastGlob('src', 'session.ts');
  const chat = { nodes: [
    {kind:'context', seq:1, content:[{type:'text',text:'internal'}]},
    {kind:'user', seq:2, content:[{type:'text',text:'find'}]},
    {kind:'tool-result', seq:3, name:'Glob', content:[{type:'text',text:paths.join(',')}]},
    {kind:'assistant', seq:4, blocks:[{kind:'reasoning',text:'private'},{kind:'text',text:'here'}]},
  ], partial: {blocks:[{kind:'text',text:'…'}]}, runningCalls:[] };
  assert.deepEqual(messagesOf(chat, []).map(row => row.content), ['find','session.ts','here','…']);
});

test('desktop opens Chat and keeps the last Code thread and draft separate', () => {
  assert.equal(defaults.defaultMode,'chat');
  assert.equal(defaults.startup,true);
  assert.equal(defaults.theme,'light');
  let nav = initialNav('code', 'existing');
  const chat = switchDestination(nav, 'chat');
  assert.deepEqual(chat, {mode:'chat', page:'home'});
  nav = navigate(nav, chat);
  assert.equal(switchDestination(nav, 'code').id, 'existing');
  assert.notEqual(draftKey(chat),draftKey({mode:'code',page:'home'}));
  assert.notEqual(draftKey(chat,'first'),draftKey(chat,'second'));
  nav = navigate(nav, {mode:'chat',page:'thread',id:'fresh'});
  nav = navigate(nav, switchDestination(nav,'code'));
  assert.equal(switchDestination(nav,'chat').id,'fresh');
});

test('preferences validate and affect only their intended mode', () => {
  assert.throws(() => validatePrefs({theme:'bogus'}));
  assert.throws(() => validatePrefs({startup:1}));
  const prefs = validatePrefs({instructions:'hello',output:'concise',workflows:true});
  assert.equal(promptText('chat',prefs,'','task'),'hello\n\ntask');
  assert.match(promptText('code',prefs,'','task'),/concise[\s\S]+parallel/);
  assert.deepEqual(artifactsOf([{key:'a',role:'assistant',content:'```ts\nlet x = 1;\n```'}]).map(a=>a.kind), ['ts']);
});

test('compiled DSH module registers default desktop and two re-entry points and cleans up', async () => {
  let registration;
  const entries = new Map();
  const disposers = [], languages = new Set();
  globalThis.window = { __ModuleLoader__: { load(row) { registration = row; } } };
  try {
    await import('../client.js');
    assert.equal(registration.id, '@dsh-external/claude-code');
    const client = registration.factory(createRequire(import.meta.url));
    client.apply({
      effect(run) { disposers.push(run()); },
      locale: { register(_, lang) { languages.add(lang); return () => languages.delete(lang); }, bind: () => key => key },
      slots: {
        inject(name, run) { disposers.push(run()); assert.ok(entries.has(name)); },
        register(row, component) { entries.set(row.name, row.id); assert.equal(typeof component, 'function'); return () => entries.delete(row.name); },
      },
    });
    assert.deepEqual(Object.fromEntries(entries), {'shell.overlay':'claude-desktop','conversation.input.left':'claude-conversation-launcher','sidebar.footer.action':'claude-desktop-launcher'});
    assert.equal(languages.size, 2);
    disposers.reverse().forEach(fn => fn());
    assert.equal(entries.size, 0); assert.equal(languages.size, 0);
    const calls = [];
    const context = {
      sessions: {
        create: async input => { calls.push(['create',input]); return 'new-chat'; },
        using: async (id,_,run) => run({binding:{session:{
          getSnapshot:()=>({openState:'open'}),beginSubmission:()=>({requestId:id,abandon(){}}),
          prompt:async (parts,mode,signal,requestId)=>{ calls.push(['send',requestId,parts]); return {ok:true,value:{accepted:true}}; },
        }}}),
      },
      get: key => key === 'fileUpload' ? {upload:async id=>({ok:true,value:{receiptId:id+'-file'}})} : undefined,
    };
    await client.submitToDSH(context,{text:'chat',workspaceId:'work',files:[{name:'a.txt',type:'text/plain'}]});
    await client.submitToDSH(context,{text:'continue',id:'existing-code',files:[]});
    assert.deepEqual(calls, [['create',{workspaceId:'work'}],['send','new-chat',[{type:'text',text:'chat'},{type:'file',receiptId:'new-chat-file'}]],['send','existing-code',[{type:'text',text:'continue'}]]]);
  } finally { delete globalThis.window; }
});
