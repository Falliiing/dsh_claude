import test from 'node:test';
import assert from 'node:assert/strict';
import {createEditor} from '../src/editor.ts';

const encode=value=>new TextEncoder().encode(value);
const ok=value=>({ok:true,value});
const issue=expected=>error=>error.issue===expected;

// No disk or network. These are the workspaceFiles and fileActions contracts
// exposed by DSH Desktop 0.3.0-rc.1, scoped to a single fixture session.
function fixture(value='one\r\ntwo\r\n') {
  const state={data:encode(value),version:'v1',absolutePath:'C:\\demo\\文档 #1.md',calls:[],status:'saved'};
  function stat(){return {version:state.version,absolutePath:state.absolutePath,bytes:state.data.length};}
  const services={
    'remote.workspaceFiles':{
      async readBytes(id,path,options,signal){
        assert.equal(id,'s');assert.deepEqual(options,{});assert.ok(signal instanceof AbortSignal);
        state.calls.push(['read',path]);
        return ok({...stat(),offset:0,eof:true,data:state.data,...state.patch});
      },
      async stat(id,path,signal){
        assert.equal(id,'s');assert.ok(signal instanceof AbortSignal);
        state.calls.push(['stat',path]);return ok(stat());
      },
    },
    fileActions:{canSaveAs:true,async save(source,mode){
      const blob=await source.read(new AbortController().signal);
      state.calls.push(['save',mode,source.name]);
      state.lastBytes=new Uint8Array(await blob.arrayBuffer());
      if(state.status!=='saved') return {status:state.status};
      if(!state.destination && !state.ignoreWrite) {state.data=state.lastBytes;state.version='v2';}
      return {status:'saved',path:state.destination || state.absolutePath};
    }},
    sidebarRight:{openResource:address=>state.calls.push(['open',address])},
  };
  const editor=createEditor({get:key=>services[key]},'s',()=>state.calls.push(['handoff']));
  return {editor,state,services};
}

test('editor reads a complete document and verifies the original after a user-confirmed save',async()=>{
  const {editor,state}=fixture('\ufeff一\r\ntwo\r\n');
  const doc=await editor.read('文档 #1.md');
  assert.equal(doc.text,'一\ntwo\n');assert.equal(doc.bom,true);assert.equal(doc.eol,'\r\n');
  const result=await editor.save(doc,'一\n🟢\n');
  assert.equal(result.status,'saved');assert.equal(result.document.version,'v2');
  assert.deepEqual(state.data,encode('\ufeff一\r\n🟢\r\n'));
  assert.deepEqual(state.calls.map(c=>c[0]),['read','stat','stat','save','read','stat']);
  assert.deepEqual(state.calls[3],['save','saveAs','文档 #1.md']);
});
test('editor preserves absent trailing newline, mixed line terminators and empty files',async()=>{
  for(const original of ['','single','first\r\nsecond\nthird\rlast','\n\n']) {
    const {editor,state}=fixture(original);
    const doc=await editor.read(state.absolutePath);
    await editor.save(doc,doc.text+'!');
    assert.deepEqual(state.data,encode(original+'!'));
  }
});
test('editor detects edits and changed identities before showing a save picker',async()=>{
  for(const delta of [{version:'v3'},{absolutePath:'C:\\other.txt'}]) {
    const {editor,state}=fixture();
    const doc=await editor.read('demo');Object.assign(state,delta);
    await assert.rejects(editor.save(doc,'edit'),issue('conflict'));
    assert.ok(state.calls.every(c=>c[0]!=='save'));
  }
  const {editor,state}=fixture();state.patch={version:'v0'};
  await assert.rejects(editor.read('demo'),issue('conflict'));
});
test('editor rejects incomplete, invalid or binary responses instead of writing truncated data',async()=>{
  for(const patch of [{eof:false},{offset:42},{bytes:1000}]) {
    const {editor,state}=fixture();state.patch=patch;
    await assert.rejects(editor.read('demo'),issue('partial'));
  }
  for(const data of [Uint8Array.of(0xc3,0x28),encode('ok\0binary')]) {
    const {editor,state}=fixture();state.data=data;
    await assert.rejects(editor.read('demo'),issue('invalid'));
  }
});
test('editor distinguishes cancellation, browser request, copy, and an unverified replacement',async()=>{
  const {editor,state,services}=fixture();
  const doc=await editor.read('demo');
  state.status='cancelled';assert.deepEqual(await editor.save(doc,'edit'),{status:'cancelled'});
  state.status='saved';state.destination='C:\\other.md';
  assert.deepEqual(await editor.save(doc,'edit'),{status:'copy',path:state.destination});
  assert.equal(state.version,'v1');
  state.destination=undefined;state.ignoreWrite=true;
  await assert.rejects(editor.save(doc,'edit'),issue('unverified'));
  services.fileActions.canSaveAs=false;
  await assert.rejects(editor.save(doc,'edit'),issue('readOnly'));
  state.status='requested';
  assert.deepEqual(await editor.save(doc,'edit',undefined,true),{status:'requested'});
  assert.deepEqual(state.calls.at(-1),['save','download','copy-文档 #1.md']);
});
test('editor does not transfer another session’s draft or call unsupported save APIs',async()=>{
  const {editor,state,services}=fixture();const doc=await editor.read('demo');
  await assert.rejects(editor.save({...doc,sessionId:'foreign'},'edit'),issue('conflict'));
  delete services.fileActions;
  await assert.rejects(editor.save(doc,'edit'),issue('readOnly'));
  assert.equal(editor.canDownload,false);
  assert.ok(state.calls.every(c=>c[0]!=='save'));
  await assert.rejects(createEditor({},'s').read('demo'),issue('unavailable'));
});
test('editor cancels a stalled remote read and does not start another operation',async()=>{
  const {editor,state,services}=fixture();
  services['remote.workspaceFiles'].readBytes=()=>new Promise(()=>{});
  const cancel=new AbortController();const reading=editor.read('demo',cancel.signal);cancel.abort();
  await assert.rejects(reading,{name:'AbortError'});assert.deepEqual(state.calls,[]);
});
test('preview uses a session-authorized DSH resource and encodes each segment',async()=>{
  const {editor,state}=fixture();editor.preview(state.absolutePath);
  assert.deepEqual(state.calls,[['open','dsh-resource://file/session/s/C:/demo/%E6%96%87%E6%A1%A3%20%231.md'],['handoff']]);
  assert.throws(()=>editor.preview('https://example.org'),issue('path'));
  await assert.rejects(editor.read('bad\0path'),issue('path'));
});
