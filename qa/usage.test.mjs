import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveUsage,draftUsage,readTokenCounts} from '../src/usage.ts';

const route={provider:'codex',model:'test'};
const catalog={current:route,groups:[
  {id:'codex',name:'Codex',models:[{id:'test',name:'Selected model'}]},
  {id:'other',name:'Other',models:[{id:'test',name:'Next model'}]},
]};
const stats={turns:4,steps:7,llmMs:36210,toolMs:630,ttftMs:849,ttftSteps:3,decodeTokens:100,decodeMs:4000};
const tokenUsage={uncachedInputTokens:20000,outputTokens:8500,cacheReadTokens:80000,cacheWriteTokens:2500};
const projection={stats,tokenUsage,catalog,contextPressure:{pressureTokens:48000,projectedTokens:50000,contextWindow:128000}};
const stepUsage={inputTokens:30,cacheReadTokens:64,cacheWriteTokens:2,outputTokens:4,totalTokens:100};
const tail={turn:4,seq:16,time:5600,closing:{finalNode:{seq:14}},tokenUsage:{
  uncachedInputTokens:300,outputTokens:40,totalTokens:1000,cacheReadTokens:640,cacheWriteTokens:20,routes:[route],
}};
const visible={kind:'assistant',seq:14,turn:4,step:2,usage:stepUsage,blocks:[{kind:'text',text:'Reply'}]};
const legacy={turnTimings:new Map([[4,{startTime:1000,endTime:5600}],[5,{startTime:5700}]]),turnEnds:new Map([[4,16]]),
  nodes:[{kind:'assistant',seq:7,turn:4,step:1,blocks:[{kind:'reasoning',text:'private'}]},visible]};
const event=(type,seq,data,time=seq*350)=>({type:'event',event:{type,seq,time,data:{turn:4,step:1,...data}}});
const eventWindow={hasMore:true,entries:[event('turn/start',1,{},1000),event('step/start',2),
  event('request/context',3,{...route,contextWindow:128000}),event('assistant/attempt',4),event('llm/retry-started',5),
  {type:'transient',event:{type:'assistant/live-chunk',data:{turn:4,step:1}}},
  event('assistant/message',7,{message:{source:route}}),event('tool/call',8,{callId:'one'}),event('tool/result',9),
  event('step/end',10),event('step/start',11,{step:2}),event('assistant/message',14,{step:2,message:{source:route},usage:stepUsage}),
  event('step/end',15,{step:2}),event('turn/end',16),event('turn/start',17,{turn:5}),
]};
const snapshot={legacy,nodes:{values:()=>[{kind:'turn-tail',data:tail}]}};

test('whole-session counters are disjoint and independent of loaded history and output speed',()=>{
  const usage=deriveUsage({...projection,eventWindow,chatSnapshot:snapshot});
  assert.equal(usage.totalTokens,111000);
  assert.equal(usage.outputTokens,8500);
  assert.equal(usage.inputTokens,102500);
  assert.equal(usage.cacheHitRate,80000/102500);
  assert.equal(usage.turnCount,4);assert.equal(usage.steps,7);
  assert.equal(usage.ttftMs,283);assert.equal(usage.tokensPerSecond,25);
  assert.equal(usage.model,'Selected model');assert.equal(usage.provider,'Codex');
  assert.equal(usage.contextUsed,50000);assert.equal(usage.pressureTokens,48000);assert.equal(usage.contextPercent,39.0625);
  assert.equal(usage.partialHistory,true);assert.equal(usage.modelCalls,3);assert.equal(usage.toolCalls,1);
  assert.deepEqual(usage.usedModels,['Codex · Selected model']);
});
test('tail usage includes exact retry accounting once and maps to the closing visible assistant',()=>{
  const usage=deriveUsage({eventWindow,chatSnapshot:snapshot,catalog});
  assert.equal(usage.turns.length,1);assert.equal(usage.byMessage.size,1);
  const turn=usage.byMessage.get('assistant:14');
  assert.equal(turn.turn,4);assert.equal(turn,usage.byTurn.get(4));
  assert.equal(turn.elapsedMs,4600);assert.equal(turn.startSeq,1);assert.equal(turn.endSeq,16);
  assert.equal(turn.totalTokens,1000);assert.equal(turn.inputTokens,960);
  assert.equal(turn.contextUsed,96);assert.equal(turn.contextWindow,128000);
  assert.equal(turn.toolCalls,1);assert.equal(turn.modelCalls,3);
  assert.equal(turn.model,'Selected model');assert.equal(turn.provider,'Codex');
  assert.ok(!JSON.stringify(usage).includes('private'));
  assert.equal(usage.totalTokens,undefined);
});
test('the timeline store is sufficient when no event source or node-store enumeration exists',()=>{
  const location={start:{time:1000,seq:1},end:{time:5600,seq:16},data:{get:key=>key==='turn-tail'?tail:undefined}};
  const usage=deriveUsage({chatSnapshot:{timeline:{turns:new Map([[4,location]])}}});
  const turn=usage.byMessage.get('assistant:14');
  assert.equal(turn.totalTokens,1000);assert.equal(turn.model,'test');assert.equal(turn.elapsedMs,4600);
  assert.equal(turn.toolCalls,undefined);assert.equal(usage.modelCalls,undefined);
});
test('missing and contradictory usage are never inferred from text, decode totals or a partial turn',()=>{
  const usage=deriveUsage({stats,chat:legacy});
  assert.equal(usage.totalTokens,undefined);assert.equal(usage.turns.length,1);
  assert.equal(usage.turns[0].totalTokens,undefined);assert.equal(usage.turns[0].elapsedMs,4600);
  assert.equal(usage.contextUsed,undefined);assert.equal(usage.cacheHitRate,undefined);
  for(const invalid of [{outputTokens:NaN},{cacheReadTokens:-10},{cacheReadTokens:1.5},{uncachedInputTokens:Number.MAX_SAFE_INTEGER}]) {
    assert.deepEqual(readTokenCounts({...tokenUsage,...invalid}),{});
  }
  assert.deepEqual(readTokenCounts({...tail.tokenUsage,totalTokens:500},'turn'),{});
  assert.deepEqual(readTokenCounts({...tail.tokenUsage,totalTokens:2000},'turn'),{});
  assert.equal(readTokenCounts({uncachedInputTokens:1,outputTokens:1,totalTokens:6},'turn').inputTokens,5);
  assert.equal(readTokenCounts({uncachedInputTokens:1,outputTokens:1,totalTokens:6},'turn').cacheHitRate,undefined);
  assert.equal(readTokenCounts({uncachedInputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0}).cacheHitRate,undefined);
});
test('empty drafts retain only a matched model route and valid capacity, never previous session usage',()=>{
  const u=deriveUsage({...projection,chatSnapshot:snapshot,eventWindow});
  const blank=draftUsage(u);
  assert.equal(blank.model,'Selected model');assert.equal(blank.contextWindow,128000);
  for(const key of ['turnCount','totalTokens','cacheHitRate','pressureTokens','projectedTokens','contextPercent','toolCalls']) assert.equal(blank[key],undefined);
  assert.equal(blank.turns.length,0);assert.equal(blank.byMessage.size,0);
  const other=draftUsage(u,{provider:'other',model:'test'});
  assert.equal(other.model,'Next model');assert.equal(other.contextWindow,undefined);
  assert.equal(draftUsage().contextWindow,undefined);
});
test('context metrics preserve missing data, zero, and overflow while model changes remain explicit',()=>{
  assert.equal(deriveUsage({contextPressure:{pressureTokens:0,contextWindow:100}}).contextPercent,0);
  assert.equal(deriveUsage({contextPressure:{pressureTokens:200,contextWindow:0}}).contextPercent,undefined);
  const current=deriveUsage({catalog,modelSelection:{next:{provider:'other',model:'test'},lastUsed:route},contextPressure:{pressureTokens:120,contextWindow:100}});
  assert.equal(current.modelChanged,true);assert.equal(current.model,'Next model');assert.equal(current.contextPercent,120);
});
