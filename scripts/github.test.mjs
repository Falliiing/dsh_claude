import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {join,dirname,basename} from 'node:path';
import {createGithub} from '../packages/host/src/github.ts';

const commit='a'.repeat(40),treeId='b'.repeat(40);
const source='https://github.com/org/demo';
const signal=new AbortController().signal;
const names=new Set();
const example='---\nname: good-skill\ndescription: >-\n  Reading local\n  example files.\nmetadata:\n  version: "1"\n---\n\nSample instructions.\n';
const folder='skills/good';
const doc=`${folder}/SKILL.md`;
const input={url:source,commit,name:'good-skill',path:doc};
function hash(data){return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');}
async function fixture(t){
  const base=await realpath(tmpdir());
  const temp=await mkdtemp(join(base,'dsh-gh-skills-test-'));
  const root=join(temp,'skills');
  t.after(async()=>{
    assert.equal(await realpath(temp),temp);assert.equal(dirname(temp),base);assert.match(basename(temp),/^dsh-gh-skills-test-[a-z0-9]{6}$/i);
    await rm(temp,{recursive:true,force:true,maxRetries:2});
  });
  const calls=[],files=new Map();
  const settings={ref:'main',private:false,truncated:false,extra:[],fail:'',tamper:'',limit:false};
  function put(path,data){files.set(path,Buffer.from(data));}
  put(doc,example);put(`${folder}/references/read me.md`,'Hello!');put(`${folder}/assets/示例.bin`,[0,2,254]);put('README.md','Not part of a selected folder');
  const json=value=>new Response(JSON.stringify(value));
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(url);
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,undefined);
    assert.ok(options.signal instanceof AbortSignal);options.signal.throwIfAborted();
    const api='https://api.github.com/repos/org/demo';
    if(url===api){if(settings.limit)return new Response('denied',{status:429});return json({default_branch:'main',private:settings.private});}
    if(url.startsWith(api+'/commits/'))return url===`${api}/commits/${encodeURIComponent(settings.ref)}?per_page=1`?json({sha:commit,commit:{tree:{sha:treeId}}}):new Response('',{status:404});
    if(url===`${api}/git/trees/${treeId}?recursive=1`)return json({sha:treeId,truncated:settings.truncated,
      tree:[...Array.from(files,([path,data])=>({type:'blob',mode:'100644',path,sha:hash(data),size:data.length})),...settings.extra]});
    const prefix=`https://raw.githubusercontent.com/org/demo/${commit}/`;
    assert.ok(url.startsWith(prefix),url);
    const path=decodeURIComponent(url.slice(prefix.length));
    if(settings.fail===path)return new Response('',{status:404});
    assert.ok(files.has(path),path);
    const original=files.get(path);
    return new Response(settings.tamper===path?Buffer.alloc(original.length,42):original);
  });
  return {root,temp,api:createGithub(root),calls,settings,files,put};
}
test('preview returns pinned commit, complete description, bytes and content without writing; install only the selected directory',async t=>{
  const {root,temp,api,calls,settings}=await fixture(t);
  const info=await api.preview(source,names,signal);
  assert.equal(info.commit,commit);assert.deepEqual(info.skills,[{name:input.name,description:'Reading local example files.',content:example,path:doc,files:3,bytes:Buffer.byteLength(example)+9}]);
  assert.deepEqual(await readdir(temp),[]);
  settings.ref='changed';
  const result=await api.install(input,names,signal);
  assert.deepEqual(result,{name:input.name,path:join(root,input.name,'SKILL.md')});
  assert.equal(await readFile(result.path,'utf8'),example);
  assert.equal(await readFile(join(root,input.name,'references','read me.md'),'utf8'),'Hello!');
  assert.deepEqual(await readFile(join(root,input.name,'assets','示例.bin')),Buffer.from([0,2,254]));
  assert.deepEqual(await readdir(root),[input.name]);
  assert.equal(calls.filter(u=>u.includes('/commits/')).length,1);
  assert.equal(calls.some(u=>u.endsWith('README.md')),false);
  await assert.rejects(api.install(input,names,signal),/预览/);
});
test('tree scope, explicit blob links and branch names with slash',async t=>{
  const {api,put,settings}=await fixture(t);
  put('other/SKILL.md',example.replace('good-skill','other'));
  assert.equal((await api.preview(source+'.git/',names,signal)).skills.length,2);
  assert.equal((await api.preview(`${source}/tree/main/skills`,names,signal)).skills.length,1);
  assert.equal((await api.preview(`${source}/blob/main/${doc}`,names,signal)).skills[0].name,'good-skill');
  settings.ref='feature/skills';
  assert.equal((await api.preview(`${source}/tree/feature/skills/${folder}`,names,signal)).skills[0].path,doc);
});
test('a skill at repository root uses SKILL.md as its coordinate',async t=>{
  const {api,files,put}=await fixture(t);files.clear();put('SKILL.md',example);put('setup.txt','never run');
  const info=await api.preview(source,names,signal);assert.equal(info.skills[0].files,2);
  const result=await api.install({...input,path:'SKILL.md'},names,signal);assert.equal(await readFile(result.path,'utf8'),example);
});
test('reject untrusted hosts, credentials, traversal, encoded separators and non-skill blob targets before any fetch',async t=>{
  const {api,calls}=await fixture(t);
  for(const url of ['http://github.com/org/demo','https://github.com.bad/org/demo','https://user@github.com/org/demo',source+'?url=bad',source+'/blob/main/readme',source+'/tree/main/../a',source+'/tree/main/%2E%2e/a',source+'/tree/main/%252Ea',source+'/tree/main/a%2fb',source+'/tree/main/a%5Cb',source+'/tree/main/a%3Ab'])await assert.rejects(api.preview(url,names,signal));
  assert.equal(calls.length,0);
});
test('private repositories, incomplete trees, quota and aborted requests fail safely',async t=>{
  const {api,settings}=await fixture(t);
  settings.private=true;await assert.rejects(api.preview(source,names,signal),/公开/);settings.private=false;
  settings.truncated=true;await assert.rejects(api.preview(source,names,signal),/不完整/);settings.truncated=false;
  settings.limit=true;await assert.rejects(api.preview(source,names,signal),/限额/);
  await assert.rejects(api.preview(source,names,AbortSignal.abort()),{name:'AbortError'});
});
test('invalid file metadata, symlinks, device names, sibling traversal, repeated case and submodules never get an installation ticket',async t=>{
  const {api,settings}=await fixture(t);
  for(const delta of [{mode:'120000'},{type:'commit',mode:'160000'},{path:folder+'/../out'},{path:folder+'/NUL.txt'},{path:folder+'/sKiLL.MD'},{size:3*1024*1024},{path:folder+'/bad.'},{path:folder+'/x:stream'},{path:folder+'/a\\b'}]){
    settings.extra=[{type:'blob',mode:'100644',size:0,path:folder+'/bad',sha:commit,...delta}];
    const result=await api.preview(source,names,signal);
    assert.ok(result.skills[0].conflict,JSON.stringify(delta));
    await assert.rejects(api.install(input,names,signal),/预览/);
  }
});
test('malformed or unsafe frontmatter and excessive file counts cannot install',async t=>{
  const {api,put}=await fixture(t);
  for(const name of ['../a','Bad Skill','con','prn','a--b','a'.repeat(65),'good-skill\nname: duplicate']){
    put(doc,example.replace('good-skill',name));assert.ok((await api.preview(source,names,signal)).skills[0].conflict);
  }
  put(doc,example);
  for(let i=0;i<129;i++)put(`${folder}/asset${i}`,'x');
  assert.match((await api.preview(source,names,signal)).skills[0].conflict,/128/);
});
test('mismatched commit, URL, path, name and changed raw files leave no installation',async t=>{
  const {api,settings,temp}=await fixture(t);
  await api.preview(source,names,signal);
  for(const delta of [{commit:'f'.repeat(40)},{name:'another'},{path:'else/SKILL.md'},{url:source+'/tree/main'}])await assert.rejects(api.install({...input,...delta},names,signal),/预览/);
  settings.tamper=doc;await assert.rejects(api.install(input,names,signal),/不一致/);settings.tamper='';
  settings.fail=folder+'/assets/示例.bin';await assert.rejects(api.install(input,names,signal),/404/);
  assert.deepEqual(await readdir(temp),[]);
});
test('check catalog and disk conflicts again after preview, including flat files and empty directories',async t=>{
  const {api,root}=await fixture(t);
  const other=new Set(['GOOD-SKILL']);
  assert.ok((await api.preview(source,other,signal)).skills[0].conflict);
  await api.preview(source,names,signal);
  await assert.rejects(api.install(input,other,signal),/同名/);
  await mkdir(join(root,input.name),{recursive:true});await assert.rejects(api.install(input,names,signal),/同名/);
  await writeFile(join(root,input.name,'SKILL.md'),'original');await assert.rejects(api.install(input,names,signal),/同名/);
  assert.equal(await readFile(join(root,input.name,'SKILL.md'),'utf8'),'original');
  assert.ok((await api.preview(source,names,signal)).skills[0].conflict);
});
test('a flat file added after preview prevents a folder with the same skill name',async t=>{
  const {api,root}=await fixture(t);
  await api.preview(source,names,signal);
  await mkdir(root);await writeFile(join(root,input.name+'.md'),'existing');
  await assert.rejects(api.install(input,names,signal),/同名/);
  assert.deepEqual(await readdir(root),[input.name+'.md']);
});
test('filesystem failure after writing staged files cleans up without publishing any skill',async t=>{
  const {api,root,put}=await fixture(t);
  // A malformed tree forces mkdir to fail after staging the initial files.
  put(`${folder}/plain`,'file');put(`${folder}/plain/child`,'child');
  await api.preview(source,names,signal);
  await assert.rejects(api.install(input,names,signal));
  assert.deepEqual(await readdir(root),[]);
});
test('a redirected skill root is rejected before writing',async t=>{
  const {api,temp,root}=await fixture(t);const other=join(temp,'target');await mkdir(other);
  await api.preview(source,names,signal);
  await symlink(other,root,process.platform==='win32'?'junction':'dir');
  await assert.rejects(api.install(input,names,signal),/链接|重定向/);
  assert.deepEqual(await readdir(other),[]);
});
test('one preview cannot concurrently publish the same directory twice',async t=>{
  const {api,root}=await fixture(t);await api.preview(source,names,signal);
  const results=await Promise.allSettled([api.install(input,names,signal),api.install(input,names,signal)]);
  assert.deepEqual(results.map(x=>x.status).sort(),['fulfilled','rejected']);
  assert.deepEqual(await readdir(root),[input.name]);
});
