import test from 'node:test';
import assert from 'node:assert/strict';
import {backgroundRows, elapsedMs, inProgress, observeOutput, progressPercent, revealTerminal} from '../src/background.ts';

const job = {id:'pwsh-one', owner:'A', label:'Run tests', kind:'pwsh', status:'running',
  startedAt:1000, progress:'2/4', output:{earliest:0,total:0}};
const terminal = {id:'pty', state:'running', title:'Log viewer', control:'user', origin:'user', shell:{name:'pwsh'}};

test('background roster hides global and foreign work and keeps terminal identities separate',()=>{
  const roster=[job,{...job,id:'foreign',owner:'B'},{...job,id:'global',owner:undefined}];
  assert.deepEqual(backgroundRows('A',roster,[terminal]).map(row=>row.key),['job:pwsh-one','terminal:pty']);
  assert.deepEqual(backgroundRows('B',roster,[]).map(row=>row.key),['job:foreign']);
  assert.deepEqual(backgroundRows('',roster,[terminal]),[]);
});

test('progress is measured only when the producer supplies it, elapsed time stops on settlement',()=>{
  assert.equal(progressPercent('2/4'),50);
  assert.equal(progressPercent(' 12.5% complete'),12.5);
  for(const label of ['waiting','4/0','4/3','102%','2/5/2025']) assert.equal(progressPercent(label),undefined);
  const [running]=backgroundRows('A',[job],[]);
  assert.ok(inProgress(running)); assert.equal(elapsedMs(running,4500),3500);
  assert.ok(inProgress(backgroundRows('A',[{...job,status:'stopping'}],[])[0]));
  const [settled]=backgroundRows('A',[{...job,status:'completed',finishedAt:2800,exitCode:2,detail:'Build failed'}],[]);
  assert.equal(settled.status,'failed'); assert.equal(settled.progress,undefined);
  assert.equal(settled.output,false); assert.equal(settled.detail,'Build failed'); assert.equal(elapsedMs(settled,10000),1800);
  assert.equal(backgroundRows('A',[{...job,status:'killed',output:{earliest:100,total:105}}],[])[0].output,true);
});

test('subagent traversal is local, cycle-safe and bounded by migration and external leaves',()=>{
  const child=(id,mode='continuable')=>({id,mode,label:`work ${id}`,createdAt:1000});
  const held=(...subagentCatalog)=>({values:{subagentCatalog}});
  const list={byId:{
    B:{running:false,projectionValues:{subagentTiming:{settledMs:100,active:{since:300,through:500}},
      modelSelection:{lastUsed:{model:'current'},next:{model:'future'}},
      tokenUsage:{uncachedInputTokens:10,outputTokens:20,cacheReadTokens:1,cacheWriteTokens:2}}},
    C:{running:false,projectionValues:{subagentTiming:{settledMs:90,lastTurnCompleted:true,lastTurnEndedAt:430}}},
    D:{running:true,projectionValues:{modelSelection:{lastUsed:{model:'private'}}}},
    E:{formatStatus:'migration-required'}},
    projectionsBySession:{A:held(child('B'),child('D','external'),child('E')),B:held(child('A'),child('C','one-shot')),
      D:held(child('external-descendant')),E:held(child('migration-descendant')),other:held(child('unrelated'))}};
  const rows=backgroundRows('A',[],[],list,new Map([['B',{running:true}]]));
  assert.equal(rows.length,4);
  const b=rows.find(r=>r.id==='B'), c=rows.find(r=>r.id==='C'), d=rows.find(r=>r.id==='D');
  assert.equal(b.status,'running'); assert.equal(elapsedMs(b,1000),800); assert.equal(b.tokens,33);
  assert.equal(b.model.model,'current'); assert.equal(b.nextModel,false);
  assert.equal(c.status,'completed'); assert.equal(c.parent,'B'); assert.equal(elapsedMs(c,1000),90);
  assert.equal(d.status,'external'); assert.equal(d.model,undefined);
  const only=backgroundRows('A',[],[],list,undefined,[child('C')]);
  assert.equal(only.length,1);assert.equal(only[0].parent,'A');
});

test('a missing agent projection does not invent a completion, model or elapsed duration',()=>{
  const [row]=backgroundRows('A',[],[],undefined,undefined,[{id:'agent-x',mode:'one-shot',createdAt:100}]);
  assert.equal(row.status,'unknown');assert.equal(row.model,undefined);assert.equal(elapsedMs(row,5000),undefined);
});

test('read-only observation is scoped by owner, listens once and releases on collapse and errors',()=>{
  const events=[];
  const service={state:{getSnapshot:()=>({rows:{A:[job],B:[job]}}),subscribe:fn=>{events.push('subscribe');fn();return ()=>events.push('off');}},
    observe:(id,key)=>{events.push(['observe',id,key]);return ()=>events.push('release');}};
  assert.throws(()=>observeOutput(service,'B',job.id,()=>{}),/unavailable/);
  assert.throws(()=>observeOutput(service,'A','missing',()=>{}),/unavailable/);
  assert.deepEqual(events,[]);
  const stop=observeOutput(service,'A',job.id,()=>events.push('change'));
  stop();assert.deepEqual(events,[['observe','A',job.id],'subscribe','change','off','release']);
  service.state.subscribe=()=>{throw Error('closed');};
  assert.throws(()=>observeOutput(service,'A',job.id,()=>{}),/closed/);
  assert.equal(events.at(-1),'release');
});

test('terminal navigation focuses retained tabs and always supplies the original terminal ID',()=>{
  const events=[];
  const tabs=[{kind:'terminal',contentId:'view',id:'tab'}];
  const svc={boundTerminal:(id,content)=>id==='A' && content==='view'?'pty':undefined,bind:(...args)=>events.push(['bind',...args])};
  const sidebar={tabsIn:()=>tabs,focus:target=>events.push(['focus',target]),isExpanded:()=>false,toggleExpanded:()=>events.push(['expand']),
    openTabIn:(...args)=>{events.push(['show',...args]);tabs.push({kind:'terminal',contentId:'view2',id:'tab2'});}};
  revealTerminal(sidebar,svc,'A','pty');
  assert.deepEqual(events,[['focus','tab'],['expand']]);
  revealTerminal(sidebar,svc,'A','pty-2');
  assert.deepEqual(events.slice(2),[['show','A','terminal',{params:{terminalId:'pty-2'}}],['bind','A','view2','pty-2']]);
  assert.throws(()=>revealTerminal({},svc,'A','pty'),/Missing/);
});
