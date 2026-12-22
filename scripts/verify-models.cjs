// Validate the skin's outbound records with the installed DSH runtime. Only
// in-memory settings and dummy credentials, no desktop window or real provider.
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const ts = require('typescript-host');
const dsh = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { Context } = dsh('@deepseek-ai/cordis');
const { LlmRuntime } = dsh('@deepseek-ai/dsh-llm');
const adapter = dsh('@deepseek-ai/dsh-llm-pi-ai');
const ok = value => ({ok:true,value});

async function run() {
  const source=readFileSync(path.join(__dirname,'../src/modelSettings.ts'),'utf8');
  const plain=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {createModelSettings}=await import('data:text/javascript;base64,'+Buffer.from(plain).toString('base64'));
  const providers={};
  let revision=0;
  const refs=new Set();
  const view=()=>({
    ns:'llm-pi-ai',revision,user:structuredClone({providers}),
    value:{providers:JSON.parse(JSON.stringify(adapter.Config({providers:structuredClone(providers)}).providers.get()))},
  });
  const remote={
    settings:{
      describe:async()=>ok({writable:true,namespaces:[view()]}),
      mutate:async(ns,[op],rev)=>{
        assert.equal(ns,'llm-pi-ai');
        assert.equal(rev,revision);
        assert.equal(op.path[0],'providers');
        assert.equal(op.op,'set');
        const id=op.path[1];
        if(op.path.length===2)providers[id]=op.value;
        else {assert.equal(op.path[2],'models');providers[id].models=op.value;}
        revision++;
        return ok(view());
      },
    },
    credentials:{
      describe:async keys=>ok(Object.fromEntries(keys.map(ref=>[ref,{configured:refs.has(ref),writable:true}]))),
      set:async(ref,secret)=>{assert.equal(secret,'offline-placeholder');refs.add(ref);return ok();},
    },
    models:{catalog:async()=>ok({groups:[],failures:[],default:null})},
  };
  const api=createModelSettings({remote});
  const protocols=adapter.supportedProtocols();
  for (const protocol of protocols) {
    const id='demo-'+protocol;
    const model={id:'first',name:'First',context:'128K',output:'8K',vision:true,reasoning:true};
    const draft={existing:'',route:id,displayName:'Local '+protocol,baseURL:'https://offline.invalid/v1',api:protocol,models:[model]};
    const result=await api.save(await api.load(),draft,'offline-placeholder');
    assert.equal(result.pending,undefined);
    const next=await api.load();
    assert.ok(next.targets.some(t=>t.id===id));
    await api.save(next,{...draft,existing:id,models:[{...model,id:'second',name:'Second',vision:false,reasoning:false}]},'');
    assert.equal(providers[id].models.length,2);
    assert.ok(!('compat' in providers[id].models[0]));
  }
  assert.equal(refs.size,protocols.length);
  assert.ok(!JSON.stringify(providers).includes('offline-placeholder'));
  const ctx=new Context();
  try {
    let credentialsReady=false;
    ctx.provide('credentials',{resolve:async ref=>credentialsReady && refs.has(ref)?{value:'offline-placeholder',source:'test'}:undefined});
    await ctx.plugin(LlmRuntime);
    const mounted=ctx.plugin(adapter,{providers});
    await mounted;
    const registered=ctx.llm.listProviders();
    assert.deepEqual(await ctx.llm.listModels(Object.keys(providers)[0]),[]);
    credentialsReady=true;
    for (const route of Object.keys(providers)) {
      assert.ok(registered.some(p=>p.id===route));
      const available=await ctx.llm.listModels(route);
      assert.deepEqual(available.map(m=>m.id),['first','second']);
      const info=await ctx.llm.resolveModelInfo(route,'first');
      assert.ok(info.inputModalities.includes('image'));
      assert.ok(info.reasoning.efforts.some(e=>e.id==='high'));
    }
    await mounted.dispose();
    console.log('PASS DSH adapter registry, create/append, image and reasoning metadata for',protocols.join(', '));
  } finally { await ctx.fiber.dispose(); }
}
const original=globalThis.fetch;
globalThis.fetch=async()=>{throw Error('Network forbidden during offline QA');};
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{globalThis.fetch=original;});

