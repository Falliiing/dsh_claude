import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { messagesOf, send } from '../src/session.ts';
import { checkFiles, imageType, uploadBatch, getTransferFiles, watchdog, abortable } from '../src/media.ts';
import { connectionLine, desktopFile, openConnection, validDestination } from '../src/connection.ts';

const t=key=>key;
const file=new File(['fixture'],'shot.PNG');
const ref={attachmentId:'image-1',name:file.name,mediaType:'image/png',width:9,height:5,bytes:file.size};
const doc={attachmentId:'doc-1',name:'report.pdf',bytes:120};
const image={receiptId:'i',source:file,image:ref};

test('clipboard items win over files without duplicate intake and folders are excluded',()=>{
  const dir={kind:'file',webkitGetAsEntry:()=>({isDirectory:true}),getAsFile:()=>{throw Error('read directory');}};
  const item={kind:'file',getAsFile:()=>file};
  assert.deepEqual(getTransferFiles({items:[item,dir,{kind:'string'}],files:[file]}),{files:[file],directories:true});
  assert.deepEqual(getTransferFiles({items:[],files:[file]}),{files:[file],directories:false});
});
test('MIME fallbacks, per-image, count and aggregate limits respect the host',()=>{
  assert.equal(imageType(file),'image/png');
  assert.equal(imageType({name:'file',type:'image/jpg'}),'image/jpeg');
  assert.equal(imageType({name:'wide.GIF',type:'application/octet-stream'}),'image/gif');
  assert.equal(imageType({name:'vector.svg',type:'image/svg+xml'}),undefined);
  assert.equal(imageType({name:'meme.webp',type:'image/webp'}),'image/webp');
  assert.equal(checkFiles([new File([],'empty.txt')],undefined,t),undefined);
  assert.match(checkFiles([new File([],'bad.png')],undefined,t),/invalidImage/);
  assert.match(checkFiles([file],{maxImageBytes:3},t),/imageLimit/);
  assert.match(checkFiles([file,file],{maxImagesPerMessage:1},t),/numberLimit/);
  assert.match(checkFiles([file,file],{maxMessageImageBytes:10},t),/totalLimit/);
});
test('session transcript keeps image-only turns, assistant images, tool files and accepted previews',()=>{
  const rows=messagesOf({nodes:[{kind:'user',seq:1,content:[{type:'image',attachment:ref}]},
    {kind:'assistant',seq:2,blocks:[{kind:'image',attachment:ref},{kind:'reasoning',text:'hidden'}]},
    {kind:'tool-result',seq:3,name:'read',content:[{type:'file',attachment:doc}]}],partial:null},
    [{requestId:'p1',text:'',attachments:[{type:'image',value:{previewUrl:'blob:example'}}]}]);
  assert.deepEqual(rows.map(row=>row.media[0].type),['image','image','file','image']);
  assert.ok(rows.every(row=>row.content===''));
  assert.equal(rows[0].media[0].value,ref);
});
test('mixed admission uses ordered receipts, early acceptance wins, retired URL is released',async()=>{
  let echo,late;
  const session={beginSubmission(input){echo=input;return {requestId:'request',abandon(){throw Error('accepted submission was abandoned');}};},
    prompt(parts,mode,signal,id){
      assert.deepEqual(parts,[{type:'file',receiptId:'i'},{type:'file',receiptId:'f'}]);
      assert.equal(id,'request');assert.equal(mode,'queue');
      const pending = new Promise((_,reject)=>{late=reject;});
      queueMicrotask(()=>echo.onAccept());return pending;
    }};
  await send(session,'',[image,{receiptId:'f',file:doc}]);
  const url=echo.attachments[0].value.previewUrl;
  assert.equal(await (await fetch(url)).text(),'fixture');
  assert.deepEqual(echo.attachments[1],{type:'file',value:doc});
  late(Error('late response'));echo.onRetire();echo.onRetire();
  await assert.rejects(fetch(url));
});
test('on rejection, abandon echo and revoke preview once, preserving original File',async()=>{
  let url,abandoned=0;
  const session={beginSubmission(input){url=input.attachments[0].value.previewUrl;return {requestId:'p',abandon(){abandoned++;input.onRetire();}};},
    async prompt(){return {ok:false,error:{message:'rejected'}};}};
  await assert.rejects(send(session,'',[image]),/rejected/);
  await assert.rejects(fetch(url));assert.equal(abandoned,1);assert.equal(await file.text(),'fixture');
});
test('unresponsive upload with no carrier cancellation times out and skips subsequent files',async()=>{
  const guard=watchdog(undefined,t,30);
  const seen=[];
  let done;
  const transport={uploadImage:(id,blob,type,name,signal,progress)=>{
    seen.push([id,name,type]);progress({loaded:1,total:blob.size});
    return new Promise(resolve=>{done=resolve;});
  }};
  try {
    const work=uploadBatch(transport,'s',[file,file],guard.signal,()=>guard.arm(),t);
    await assert.rejects(work,/shot.PNG.*uploadTimeout/);
    assert.equal(guard.signal.aborted,true);
    done({ok:true,value:image});await delay(0);
    assert.deepEqual(seen,[['s','shot.PNG','image/png']]);
  } finally {guard.dispose();}
});
test('manual cancellation settles wait even before DSH session creation completes',async()=>{
  const parent=new AbortController();const guard=watchdog(parent.signal,t);
  const stalled=abortable(new Promise(()=>{}),guard.signal);
  parent.abort();await assert.rejects(stalled,/cancelled/);guard.dispose();
});
test('validated SSH and Remote Desktop destinations cover IPv6 and reject extra input',()=>{
  const target={kind:'ssh',host:'my-desktop',port:22,user:'alex'};
  assert.equal(connectionLine(target),'ssh -p 22 alex@my-desktop');
  const remote={kind:'rdp',host:'2001:db8::3',port:3389};
  assert.match(desktopFile(remote),/^full address:s:\[2001:db8::3\]:3389\r\n/);
  assert.match(desktopFile(remote),/redirectclipboard:i:0/);
  for(const host of ['bad name','-bad','example.org\nsecond','a/other','a:22','999.0.0.1','']) assert.equal(validDestination({...target,host}),false);
  for(const port of [-1,0,65536,2.5]) assert.equal(validDestination({...target,port}),false);
});
test('only a newly created user terminal may receive connection requests',async()=>{
  const writes=[], tabs=[{id:'prior',kind:'terminal',contentId:'before'}];
  const manager={tabsIn:()=>tabs,openTab:()=>tabs.push({id:'new',kind:'terminal',contentId:'after'})};
  const info={id:'target',state:'running',control:'agent',origin:'agent',shell:{path:'pwsh.exe'}};
  const terminals={launchShells:async()=>({shells:[info.shell]}),view:(_,key)=>{
    assert.equal(key,'new');return {id:'target',write:data=>writes.push(data),state:{subscribe:()=>()=>{},getSnapshot:()=>({phase:'connected',writable:true,info})}};
  }};
  const target={kind:'rdp',host:'desktop.example.org',port:3389};
  await assert.rejects(openConnection(manager,terminals,'s',()=>true,target,new AbortController().signal,t),/noTerminal/);
  assert.deepEqual(writes,[]);
});
