import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogOf,canUse,createSkills,filterSkills,previewOf,repoURL,skillKey} from '../src/skills.ts';

const signal=new AbortController().signal;
const url='https://github.com/example/skills';
const commit='a'.repeat(40);
const sample={name:'file-trim',path:'skills/trim/SKILL.md',files:3,bytes:70,content:'test content',description:'Remove whitespace'};
const builtIn={name:'bundled-one',description:'A built-in guide',source:'bundled',provider:'assets',invocation:{modelInvocable:false,userInvocable:true}};
const custom={name:'text-help',description:'处理文本',source:'user-dsh',provider:'filesystem',canToggle:true,path:'D:/sample/text/SKILL.md'};
const restricted={name:'automatic',description:'Only for models',source:'runtime',provider:'registered',invocation:{userInvocable:false,modelInvocable:true}};
const ok=value=>Response.json({ok:true,value});

test('skills: searchable, all-source catalog respects invocation and identity-scoped pins',()=>{
  const {skills}=catalogOf({skills:[builtIn,custom,restricted,{name:'bad name'}]});
  assert.equal(skills.length,3);
  assert.ok(canUse(skills[0]));assert.ok(!skills[0].modelInvocable);assert.ok(!canUse(skills[2]));
  const pins=new Set([skillKey(skills[1])]);
  assert.equal(filterSkills(skills,'','',pins)[0].name,'text-help');
  for(const query of ['/text-help','文本','sample/text','filesystem'])assert.deepEqual(filterSkills(skills,query,'',pins),[skills[1]]);
  assert.deepEqual(filterSkills(skills,'',':pinned',pins),[skills[1]]);
  assert.deepEqual(filterSkills(skills,'','bundled',pins),[skills[0]]);
  assert.notEqual(skillKey(skills[1]),skillKey({...skills[1],source:'runtime'}));
  assert.equal(canUse({...skills[0],enabled:false}),false);
});
test('skills: public GitHub repositories, specific directories and skill files only',()=>{
  assert.equal(repoURL(url+'.git/'),url);
  for(const suffix of ['/tree/main/skills/one','/blob/main/SKILL.md'])assert.equal(repoURL(url+suffix),url+suffix);
  for(const bad of ['http://github.com/example/demo','https://github.com.invalid/demo/test','https://user@github.com/user/skills',url+'?x=y',url+'/tree/main/../x',url+'/tree/main/%2e%2e',url+'/blob/main/program.js',url+'/tree/main/%2fdata']) assert.equal(repoURL(bad),'');
});
test('skills: host catalog, plain detail and managed toggle stay same-origin and session bound',async()=>{
  const calls=[];
  const service=createSkills({},'s/id',async(path,init)=>{
    assert.equal(init.mode,'same-origin');assert.equal(init.credentials,'same-origin');assert.equal(init.redirect,'error');
    const data=init.method==='GET'?{action:'list',...Object.fromEntries(new URL(path,'https://local.test/').searchParams)}:JSON.parse(init.body);
    calls.push(data);assert.equal(data.sessionId,'s/id');
    if(data.action==='list')return ok({skills:[builtIn,custom]});
    if(data.action==='detail')return ok({content:'<script>untrusted</script>'});
    return ok({name:custom.name,enabled:false});
  });
  const {skills}=await service.list(signal);
  assert.equal(await service.detail(skills[1],signal),'<script>untrusted</script>');
  await assert.rejects(service.toggle(skills[0],false,signal),/Read only/);
  await service.toggle(skills[1],false,signal);assert.equal(calls[2].enabled,false);
  assert.deepEqual(calls.map(v=>v.action),['list','detail','toggle']);
});
test('skills: preview is non-mutating, conflicts never submit, installation pins selected commit and path',async()=>{
  const calls=[];
  const service=createSkills({},'s',async(path,init)=>{
    assert.equal(path,'/api/claude.skills');const body=JSON.parse(init.body);calls.push(body);
    return ok(body.action==='preview'?{commit,skills:[sample,{...sample,path:'other/SKILL.md',conflict:'Already installed'},{name:'',path:'invalid/SKILL.md',conflict:'Bad frontmatter'}]}:{name:sample.name,path:'/fixture'});
  });
  const preview=await service.preview(url,signal);assert.equal(calls.length,1);assert.equal(preview.skills[0].files,3);
  for(const item of preview.skills.slice(1))await assert.rejects(service.install(preview,item,signal));
  await assert.rejects(service.install(preview,{...preview.skills[0],name:'forged'},signal));
  assert.equal(calls.length,1);
  await service.install(preview,preview.skills[0],signal);
  assert.deepEqual(calls[1],{action:'install',sessionId:'s',url,commit,path:sample.path,name:sample.name});
  assert.throws(()=>previewOf({commit:'main',skills:[sample]},url));
  assert.throws(()=>previewOf({commit,skills:[{...sample,path:'../SKILL.md'}]},url));
});
test('skills: fallback lists only user-invocable records from a retained session, never modifies it',async()=>{
  let count=0;
  const host={sessions:{binding:id=>id==='s'?{}:undefined,using:(id,o,fn)=>{assert.equal(o.source,'skillCatalog');return fn({binding:{session:{getSnapshot:()=>({openState:'open'})}}});}},
    get:key=>key==='remote.skills'?{list:async(target,s)=>{count++;assert.deepEqual(target,{sessionId:'s'});assert.equal(s,signal);return {ok:true,value:{skills:[custom]}};}}:undefined};
  const unavailable=async()=>new Response('',{status:404});
  const service=createSkills(host,'s',unavailable);const data=await service.list(signal);
  assert.equal(data.readOnly,true);assert.equal(data.skills[0].canToggle,false);
  await assert.rejects(service.toggle(data.skills[0],false,signal));
  await assert.rejects(createSkills(host,'other',unavailable).list(signal));assert.equal(count,1);
});
test('skills: abort and server refusals leave the original catalog untouched',async()=>{
  let requests=0;
  const service=createSkills({},'',async()=>{requests++;return Response.json({ok:false,error:{message:'Denied'}},{status:403});});
  const abort=new AbortController();abort.abort();await assert.rejects(service.preview(url,abort.signal));assert.equal(requests,0);
  await assert.rejects(service.preview(url,signal),/Denied/);assert.equal(requests,1);
});
