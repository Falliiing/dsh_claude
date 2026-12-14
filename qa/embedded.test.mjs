import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as next} from 'node:timers/promises';
import {createEmbedded,browserURL,frameRenderer,workspaceKey,attachGuest} from '../src/embedded.ts';
import {connectionLine} from '../src/connection.ts';

function observable(value){
  const listeners=new Set();
  return {getSnapshot:()=>value,subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},set(next){value=next;listeners.forEach(fn=>fn());},count:()=>listeners.size};
}
function fixture(){
  const actions=[],selected=observable({key:'s'}),session={};
  const shell={path:'C:\\Program Files\\PowerShell\\7\\pwsh.exe',name:'PowerShell'};
  const service={
    launchShells:async()=>({shells:[shell]}),
    view(owner,key,content,terminalId,path){
      const id=terminalId??key;
      actions.push(['view',owner,key,content,terminalId,path]);
      const state=observable({phase:'connected',writable:true,info:{id,state:'running',shell,origin:'user',control:'user',cols:80,rows:24}});
      return {id,state,write:(input,typed)=>actions.push(['write',id,input,typed]),acknowledge:revision=>actions.push(['ack',revision])};
    },
    close:(...args)=>actions.push(['close',...args]),
  };
  const ctx={get:key=>key==='webTerminals'?service:undefined,sessions:{binding:()=>({session})},uiSession:{adapter:{current:selected}}};
  return {api:createEmbedded(ctx,'s'),ctx,selected,actions,service};
}

test('reopen retains the same user shell, explicit new shell uses another id, closing an existing process is never implicit',()=>{
  const {api,actions}=fixture();assert.equal(actions.length,0);
  const first=api.terminal();assert.equal(api.terminal(),first);assert.equal(api.terminal(first.model.id),first);
  const second=api.terminal(undefined,true);assert.notEqual(first.model.id,second.model.id);
  const attached=api.terminal('active');assert.equal(attached.model.id,'active');assert.equal(attached.owned,false);
  attached.terminate();assert.equal(actions.filter(a=>a[0]==='close').length,0);
  first.terminate();first.terminate();assert.equal(actions.filter(a=>a[0]==='close').length,1);
  assert.equal(api.terminal(),second);
});

test('single use SSH and RDP handoff require fresh user-owned Windows terminal, ready input and current session',async()=>{
  for(const kind of ['ssh','rdp']){
    const {api,actions}=fixture();
    const target={kind,host:'sample.example',port:kind==='ssh'?22:3389};
    const prepared=await api.prepare(target,connectionLine,new AbortController().signal);
    assert.equal(actions.length,1);
    const state=prepared.seat.model.state, original=state.getSnapshot();
    state.set({...original,writable:false});assert.equal(prepared.launch(),false);
    state.set(original);assert.equal(prepared.launch(),true);assert.equal(prepared.launch(),true);
    const same=await api.prepare(target,connectionLine,new AbortController().signal);assert.equal(same,prepared);
    assert.deepEqual(actions.filter(a=>a[0]==='write'),[['write',prepared.seat.model.id,connectionLine(target)+'\r',true]]);
  }
});

test('aborted, switched, invalid, reused, agent and foreign terminal requests cannot write',async()=>{
  for(const mode of ['switched','aborted','agent','owner','shell']){
    const {api,actions,selected}=fixture(),controller=new AbortController();
    const prepared=await api.prepare({kind:'ssh',host:'example.test',port:22},connectionLine,controller.signal);
    const source=prepared.seat.model.state,old=source.getSnapshot();
    if(mode==='switched')selected.set({key:'another'});
    if(mode==='aborted')controller.abort();
    if(mode==='agent')source.set({...old,info:{...old.info,origin:'agent'}});
    if(mode==='owner')source.set({...old,info:{...old.info,id:'foreign'}});
    if(mode==='shell')source.set({...old,info:{...old.info,shell:{path:'another'}}});
    assert.throws(()=>prepared.launch());assert.ok(!actions.some(a=>a[0]==='write'));
  }
  const {api,actions}=fixture();
  await assert.rejects(api.prepare({kind:'ssh',host:'not a host',port:22},connectionLine,new AbortController().signal));
  assert.deepEqual(actions,[]);
});

test('rerender, concurrent requests and session replacement cannot replay a connection gesture',async()=>{
  const {ctx,api,actions}=fixture();
  const target={kind:'ssh',host:'sample.example',port:22};
  const second=createEmbedded(ctx,'s');const signal=new AbortController().signal;
  const requests=await Promise.all([api.prepare(target,connectionLine,signal),second.prepare(target,connectionLine,signal)]);
  for(const request of requests)request.launch();
  assert.equal(actions.filter(a=>a[0]==='view').length,1);
  assert.equal(actions.filter(a=>a[0]==='write').length,1);
  const replacement={};ctx.sessions.binding=()=>({session:replacement});
  await assert.rejects(createEmbedded(ctx,'s').prepare(target,connectionLine,signal),/Session changed/);
  assert.equal(actions.length,2);
});

test('terminal screen acknowledges only parsed output, ignores duplicate frames and releases in-flight callbacks',()=>{
  const {api,actions}=fixture(),{model}=api.terminal();const calls=[],callbacks=[];
  const renderer=frameRenderer(model,{reset:()=>calls.push('reset'),resize:(x,y)=>calls.push([x,y]),write:(s,cb)=>{calls.push(s);callbacks.push(cb);}});
  const one={render:{revision:1,frame:{type:'snapshot',info:{cols:80,rows:24},screen:'start'}}};
  renderer.paint(one);renderer.paint(one);assert.deepEqual(calls,['reset',[80,24],'start']);
  assert.equal(actions.length,1);callbacks[0]();assert.deepEqual(actions[1],['ack',1]);
  renderer.paint({render:{revision:2,frame:{type:'output',data:'new text'}}});assert.equal(calls[3],'new text');
  renderer.dispose();callbacks[1]();assert.equal(actions.length,2);
});

test('browser accepts HTTP(S) and loopback previews, rejects embedded credentials, DSH itself and unsupported schemes',()=>{
  assert.equal(browserURL('docs.example.org'),'https://docs.example.org/');
  assert.equal(browserURL('http://localhost:5173/demo'),'http://localhost:5173/demo');
  for(const input of ['javascript:void(1)','file:///C:/notes','data:text/plain,hello','about:blank','https://example.org:8443/path','http://a@another.test/','https://sample.test\nmore','']){
    assert.equal(browserURL(input,'https://example.org:8443'),undefined,input);
  }
});

test('browser workspace resolution follows the ready catalog and releases subscription on cancellation',async()=>{
  const list=observable({phase:'loading'});const stop=new AbortController();
  const first=workspaceKey(list,'s',stop.signal);assert.equal(list.count(),1);stop.abort();await assert.rejects(first);assert.equal(list.count(),0);
  const second=workspaceKey(list,'s',new AbortController().signal);list.set({phase:'ready',items:[{path:'C:\\demo',sessionIds:['s']}]});
  assert.equal(await second,'cwd:C:\\demo');assert.equal(list.count(),0);
  assert.equal(await workspaceKey(list,'other',new AbortController().signal),'session:other');
});

test('a canceled Browser reservation is returned even when its result arrives after unmount',async()=>{
  let complete;const released=[];
  const service={current:()=>true,workspace:async()=>'session:demo',desktop:{acquire:()=>new Promise(resolve=>{complete=resolve;}),release:async token=>released.push(token)}};
  const guest=attachGuest(service,{},'https://example.org',assert.fail,assert.fail);
  await next();guest.dispose();guest.dispose();complete({lease:'single',partition:'partition'});await next();assert.deepEqual(released,['single']);
});

test('Desktop webview uses the approved partition, defers navigation, separates URLs and releases listeners',async()=>{
  const calls=[],readings=[];let onPopup;
  const view=Object.assign(new EventTarget(),{setAttribute:(k,v)=>calls.push([k,v]),remove:()=>calls.push('remove'),clearHistory:()=>calls.push('clear'),
    getURL:()=> 'https://docs.example.org/', getTitle:()=> 'Docs', isLoading:()=>false,canGoBack:()=>false,canGoForward:()=>false,
    loadURL:async url=>calls.push(['url',url])});
  const container={ownerDocument:{createElement:()=>view},append:()=>calls.push('mount')};
  const service={current:()=>true,workspace:async()=>'session:s',desktop:{acquire:async()=>({lease:'my-lease',partition:'approved'}),release:async token=>calls.push(['release',token]),onOpenRequested:(token,fn)=>{onPopup=fn;return ()=>calls.push('unsub');}}};
  const guest=attachGuest(service,container,'https://example.org/',value=>readings.push(value),assert.fail);await next();
  assert.ok(calls.some(item=>item[0]==='src'&&item[1]==='about:blank#my-lease'));
  assert.ok(calls.some(item=>item[0]==='partition'&&item[1]==='approved'));assert.ok(!calls.some(item=>item[0]==='url'));
  view.dispatchEvent(new Event('dom-ready'));assert.deepEqual(calls.at(-1),['url','https://example.org/']);
  view.dispatchEvent(new Event('did-navigate'));assert.equal(readings.at(-1).title,'Docs');
  onPopup('file:///C:/private');assert.equal(calls.at(-1),'clear');onPopup('https://docs.example.org/');
  assert.deepEqual(calls.at(-1),['url','https://docs.example.org/']);
  guest.dispose();guest.dispose();assert.deepEqual(calls.slice(-3),['unsub','remove',['release','my-lease']]);
});
