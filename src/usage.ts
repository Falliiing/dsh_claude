import {useMemo} from 'react';
import type {Selection} from './session';

// TokenUsageProjection has four disjoint buckets. TurnTailChatData adds an
// exact total, even when individual cache buckets were not reported.
export interface TokenCounts {
  totalTokens?:number;
  inputTokens?:number; // Full prompt, including both cache buckets.
  uncachedInputTokens?:number;
  cacheReadTokens?:number;
  cacheWriteTokens?:number;
  outputTokens?:number;
  cacheHitRate?:number; // Fraction of input served from the cache.
}
type Route = {provider:string;model:string};
type ModelInfo = {model?:string;provider?:string;modelId?:string;providerId?:string};
export type TurnUsage = TokenCounts & ModelInfo & {
  turn:number; startSeq?:number; endSeq?:number; startTime?:number; endTime?:number;
  elapsedMs?:number; messageKey?:string; toolCalls?:number; modelCalls?:number;
  contextUsed?:number; contextWindow?:number;
};
export type UsageSnapshot = TokenCounts & ModelInfo & {
  contextUsed?:number; contextWindow?:number; pressureTokens?:number; projectedTokens?:number;
  contextPercent?:number; modelChanged?:boolean; turnCount?:number; steps?:number;
  llmMs?:number; toolMs?:number; ttftMs?:number; tokensPerSecond?:number;
  speedSamples?:number; loadedOnly?:readonly string[];
  modelCalls?:number; toolCalls?:number; partialHistory?:boolean;
  usedModels?:readonly string[];
  turns:readonly TurnUsage[]; byTurn:ReadonlyMap<number,TurnUsage>; byMessage:ReadonlyMap<string,TurnUsage>;
  // Only public model directory entries and previously advertised route limits.
  models:ReadonlyMap<string,ModelInfo & {contextWindow?:number}>;
};

type Row = Record<string,unknown>;
type View = {legacy?:unknown; nodes?:{values?():Iterable<{kind:string;data:unknown}>};timeline?:{turns?:ReadonlyMap<number,Location>}};
type Location = {start?:{seq:number;time:number};end?:{seq:number;time:number};data?:{get(key:string):unknown};steps?:readonly unknown[]};
type Legacy = {nodes?:readonly Row[];turnTimings?:ReadonlyMap<number,{startTime:number;endTime?:number}>;turnEnds?:ReadonlyMap<number,number>};
type Window = {entries?:readonly {type:string;event:{type:string;time:number;seq:number;data:Row}}[];hasMore?:boolean};
type Inputs = {
  chat?:unknown;chatSnapshot?:unknown;stats?:unknown;catalog?:unknown;modelSelection?:unknown;
  tokenUsage?:unknown;contextPressure?:unknown;eventWindow?:unknown;hasMore?:boolean;
};

const row=(value:unknown):Row=>value && typeof value==='object' ? value as Row : {};
const count=(value:unknown)=>typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : undefined;
const positive=(value:unknown)=>count(value) || undefined;
const ms=(value:unknown)=>typeof value==='number' && Number.isFinite(value) && value>=0 ? value : undefined;
const text=(value:unknown)=>typeof value==='string' && value.trim() ? value.trim() : undefined;
function sum(...values:(number|undefined)[]) {
  let n=0;
  for(const value of values) {
    if(value===undefined) return;
    n+=value;
  }
  return count(n);
}
function routeOf(value:unknown):Route|undefined {
  const source=row(value), provider=text(source.provider), model=text(source.model);
  return provider && model ? {provider,model} : undefined;
}
const keyOf=(route:Route)=>JSON.stringify([route.provider,route.model]);
function modelInfo(route:Route|undefined,models:UsageSnapshot['models']):ModelInfo {
  if(!route) return {};
  const entry=models.get(keyOf(route));
  return {model:entry?.model ?? route.model,provider:entry?.provider ?? route.provider,modelId:route.model,providerId:route.provider};
}
function routeInfo(routes:Route[],models:UsageSnapshot['models']):ModelInfo {
  if(routes.length<=1) return modelInfo(routes[0],models);
  const options=routes.map(route=>modelInfo(route,models));
  const modelsUsed=new Set(options.map(option=>option.model));
  const providers=new Set(options.map(option=>option.provider));
  return {model:[...modelsUsed].join(' / '),provider:[...providers].join(' / ')};
}
function readModels(catalog:Row) {
  const models=new Map<string, ModelInfo & {contextWindow?:number}>();
  for(const group of Array.isArray(catalog.groups)?catalog.groups:[]) {
    const providerId=text(group?.id);
    if(!providerId || !Array.isArray(group.models)) continue;
    for(const model of group.models) {
      const modelId=text(model?.id);
      if(!modelId) continue;
      models.set(keyOf({provider:providerId,model:modelId}),{
        model:text(model.name) ?? modelId,provider:text(group.name) ?? providerId,providerId,modelId,
      });
    }
  }
  return models;
}

/** Validate before adding. Unknown buckets are not zeros. A turn's exact
 * total can prove full input even without its cache breakdown. */
export function readTokenCounts(source:unknown, kind:'turn'|'session'|'step'='session'):TokenCounts {
  const value=row(source);
  const rawInput=kind==='step' ? value.inputTokens : value.uncachedInputTokens;
  const fields=[rawInput,value.outputTokens,value.cacheReadTokens,value.cacheWriteTokens,value.totalTokens];
  if(fields.every(n=>n===undefined) || fields.some(n=>n!==undefined && count(n)===undefined)) return {};
  const [uncached,output,read,write,exact]=fields.map(count);
  const known=sum(uncached ?? 0,read ?? 0,write ?? 0,output ?? 0);
  if(known===undefined || (exact!==undefined && exact<known)) return {};
  const full=sum(uncached,read,write);
  const input=exact!==undefined && output!==undefined ? exact-output : full;
  if(full!==undefined && input!==full) return {};
  return {inputTokens:input,outputTokens:output,totalTokens:exact ?? sum(input,output),
    uncachedInputTokens:uncached,cacheReadTokens:read,cacheWriteTokens:write,
    cacheHitRate:input && read!==undefined ? read/input : undefined};
}

// A missing bucket stays unknown across the entire aggregate. Never add a
// projected total to per-turn data, or count two samples for the same attempt.
function aggregate(rows:readonly TokenCounts[]):TokenCounts {
  if(!rows.length) return {};
  const total=(key:keyof TokenCounts)=>rows.reduce<number|undefined>((n,item)=>sum(n,item[key]),0);
  return readTokenCounts({uncachedInputTokens:total('uncachedInputTokens'),outputTokens:total('outputTokens'),
    cacheReadTokens:total('cacheReadTokens'),cacheWriteTokens:total('cacheWriteTokens'),totalTokens:total('totalTokens')});
}

function attemptUsage(data:Row) {
  if(data.usage!=null) return data.usage;
  // DSH stores the last provider sample in the compact, durable stream.
  if(Array.isArray(data.stream)) for(let i=data.stream.length-1;i>=0;i--) {
    const chunk=data.stream[i]?.chunk;
    if(chunk?.type==='usage') return chunk.usage;
  }
}

// Older hosts may supply the durable stream without a Chat timing node.
// Inspect only delta presence and timestamps, and keep no message content.
function firstTokenTime(stream:unknown) {
  if(!Array.isArray(stream)) return;
  for(const record of stream) {
    if(record?.type==='chunk') {
      const chunk=record.chunk;
      if(((chunk?.type==='text-delta' || chunk?.type==='reasoning-delta') && chunk.text?.length)
        || (chunk?.type==='tool-call-delta' && (chunk.argumentsDelta?.length || chunk.name!==undefined))) return ms(record.time);
      continue;
    }
    const tool=record?.type==='tool-call-chunks';
    if(!tool && record?.type!=='text-chunks' && record?.type!=='reasoning-chunks') continue;
    const parts=tool ? record.args : record.texts;
    let time=ms(record.time0);
    if(!Array.isArray(parts) || time===undefined) continue;
    for(let i=0;i<parts.length;i++) {
      if(parts[i]?.length || (tool && record.name!==undefined)) return ms(time);
      if(typeof record.dt?.[i]!=='number') break;
      time+=record.dt[i];
    }
  }
}

interface Boundary {
  startSeq?:number;endSeq?:number;startTime?:number;endTime?:number;
  calls:number;tools:number;route?:Route;window?:number;lastInput?:number;
  attempts:TokenCounts[];step?:number;
}
type Sample={start?:number;first?:number;end?:number;output?:number};
const stepKey=(data:Row)=>JSON.stringify([data.turn,data.step]);
const toolKey=(data:Row,id:unknown)=>JSON.stringify([data.turn,data.step,id]);
// Chat tool-result nodes have the event seq but no turn/step in DSH 0.3.
const resultKey=(seq:unknown,data:Row,id:unknown)=>count(seq) ?? toolKey(data,id);

function eventFacts(source:Window, models:ReturnType<typeof readModels>) {
  const boundaries=new Map<number,Boundary>();
  const tools=new Map<string,number|undefined>(),durations=new Map<string|number,number>();
  const used=new Map<string,Route>(), samples=new Map<string,Sample>();
  const seen=new Set<number>(),closed=new Set<string>(),turns=new Set<number>();
  let route:Route|undefined, capacity:number|undefined, calls=0, lastInput:number|undefined;
  for(const entry of source.entries ?? []) {
    if(entry.type!=='event') continue;
    const {type,seq,time}=entry.event, data=row(entry.event.data);
    if(count(seq)!==undefined) {
      if(seen.has(seq)) continue;
      seen.add(seq);
    }
    if(type==='request/context') {
      route=routeOf(data);
      capacity=positive(data.contextWindow);
      if(route) {
        const key=keyOf(route);
        models.set(key,{...models.get(key),contextWindow:capacity});
      }
      continue;
    }
    const turn=count(data.turn);
    if(turn===undefined) continue;
    if(type==='turn/start') boundaries.set(turn,{startSeq:count(seq),startTime:ms(time),calls:0,tools:0,attempts:[]});
    const current=boundaries.get(turn);
    if(type==='step/start' || type==='llm/retry-started') {
      if(type==='step/start') samples.set(stepKey(data),{start:ms(time)});
      calls++;
      if(current) {
        current.calls++;
        current.step=count(data.step);
        current.attempts.push({});
      }
    } else if(type==='step/end') {
      closed.add(stepKey(data));turns.add(turn);
      if(current) current.step=undefined;
    } else if(type==='tool/call' && text(data.callId)) {
      const key=toolKey(data,data.callId);
      if(tools.has(key)) continue;
      if(current) current.tools++;
      tools.set(key,ms(time));
    } else if(type==='tool/result') {
      const id=row(row(data.message).source).callId ?? data.callId;
      const key=toolKey(data,id);
      const start=tools.get(key),end=ms(time);
      if(start!==undefined && end!==undefined && end>=start) {
        durations.set(resultKey(seq,data,id),end-start);
        tools.set(key,undefined);
      }
    } else if(type==='assistant/message' || type==='assistant/attempt') {
      const reported=attemptUsage(data),usage=readTokenCounts(reported,'step');
      // Repeated usage within the same attempt replaces its earlier sample.
      // Only step/start and retry-started increment the attempt index.
      if(current && current.step!==undefined && current.step===data.step && reported!==undefined) {
        current.attempts[current.calls-1]=usage;
      }
      if(usage.inputTokens!==undefined) lastInput=usage.inputTokens;
      const sample=samples.get(stepKey(data));
      if(sample) sample.first??=firstTokenTime(data.stream);
      if(type!=='assistant/message') continue;
      const actual=routeOf(row(data.message).source) ?? route;
      if(actual) used.set(keyOf(actual),actual);
      if(sample && sample.end===undefined) {
        sample.end=ms(time);
        sample.output=usage.outputTokens;
      }
      if(current) {
        current.route=actual;
        current.window=route && actual && keyOf(route)===keyOf(actual) ? capacity : undefined;
        current.lastInput=usage.inputTokens;
      }
    } else if(current && type==='turn/end') {
      current.endSeq=count(seq);current.endTime=ms(time);
    }
  }
  return {boundaries,modelCalls:source.entries ? calls : undefined,toolCalls:source.entries ? tools.size : undefined,
    route,used,lastInput,samples,durations,closed,turns};
}

function completedTurns(legacy:Legacy,view:View,facts:ReturnType<typeof eventFacts>,models:UsageSnapshot['models']) {
  const tails=new Map<number,Row>();
  const locations=view.timeline?.turns;
  for(const [turn,location] of locations ?? []) {
    const data=location.data?.get('turn-tail');
    if(data) tails.set(turn,row(data));
  }
  // Older or partial views may have a node store but no Location reader.
  if(!tails.size) for(const node of view.nodes?.values?.() ?? []) {
    if(node.kind!=='turn-tail') continue;
    const data=row(node.data),turn=count(data.turn);
    if(turn!==undefined) tails.set(turn,data);
  }
  const ids=new Set([...facts.boundaries.keys(),...tails.keys(),...legacy.turnEnds?.keys() ?? [],...legacy.turnTimings?.keys() ?? [],...locations?.keys() ?? []]);
  const turns:TurnUsage[]=[];
  const byMessage=new Map<string,TurnUsage>(),byTurn=new Map<number,TurnUsage>();
  if(!ids.size) return {turns,byTurn,byMessage};
  const last=new Map<number,Row>();
  const terminal=new Map<number,Row>();
  for(const node of legacy.nodes ?? []) {
    const turn=count(node.turn);
    if(turn===undefined) continue;
    if(node.kind==='turn-error') terminal.set(turn,node);
    if(node.kind==='assistant') {
      last.set(turn,node);
      if(Array.isArray(node.blocks) && node.blocks.some(b=>b?.kind==='image' || (b?.kind==='text' && text(b.text)))) terminal.set(turn,node);
    }
  }
  for(const turn of [...ids].sort((a,b)=>a-b)) {
    if(count(turn)===undefined) continue;
    const tail=tails.get(turn), timing=legacy.turnTimings?.get(turn), location=locations?.get(turn);
    const edge=facts.boundaries.get(turn);
    const startTime=ms(timing?.startTime) ?? ms(location?.start?.time) ?? edge?.startTime;
    const endTime=ms(timing?.endTime) ?? ms(location?.end?.time) ?? ms(tail?.time) ?? edge?.endTime;
    const startSeq=count(location?.start?.seq) ?? edge?.startSeq;
    const endSeq=count(legacy.turnEnds?.get(turn)) ?? count(tail?.seq) ?? count(location?.end?.seq) ?? edge?.endSeq;
    if(endTime===undefined && endSeq===undefined) continue;
    const elapsedMs=endTime!==undefined && startTime!==undefined ? ms(endTime-startTime) : undefined;
    const closing=row(row(tail?.closing).finalNode);
    const node=terminal.get(turn), final=last.get(turn);
    const anchor=node ?? closing;
    const messageKey=typeof anchor.seq==='number' && Number.isFinite(anchor.seq) ? `${anchor.kind==='turn-error'?'turn-error':'assistant'}:${anchor.seq}` : undefined;
    const usage=row(tail?.tokenUsage);
    const routes:Route[]=[];
    if(Array.isArray(usage.routes)) for(const entry of usage.routes) {const route=routeOf(entry);if(route) routes.push(route);}
    const actual=edge?.route ?? routeOf(final?.providerMetadata) ?? routeOf(final?.requestConfig);
    if(!routes.length && actual) routes.push(actual);
    for(const route of routes)facts.used.set(keyOf(route),route);
    const contextUsed=edge?.lastInput ?? readTokenCounts(final?.usage,'step').inputTokens;
    const contextWindow=edge?.window;
    const tokens=tail?.tokenUsage!=null ? readTokenCounts(usage,'turn') :
      edge && edge.endSeq!==undefined ? aggregate(edge.attempts) : {};
    const record:TurnUsage={turn,startSeq,endSeq,startTime,endTime,elapsedMs,messageKey,
      ...routeInfo(routes,models), ...tokens, contextUsed,contextWindow,
      modelCalls:edge?.calls,toolCalls:edge?.tools};
    turns.push(record);byTurn.set(turn,record);
    if(messageKey) byMessage.set(messageKey,record);
  }
  return {turns,byTurn,byMessage};
}

type Facts=ReturnType<typeof eventFacts>;

// The projection is authoritative for the whole session. Without it, join
// event and transcript records by step, so the same completion is timed once.
function activityStats(stats:Row,facts:Facts,legacy:Legacy,partial:boolean) {
  const {samples,durations,closed,turns}=facts;
  for(const node of legacy.nodes ?? []) {
    if(node.kind==='tool-result' && !node.parentCallId && text(node.callId)) {
      const start=ms(node.callTime),end=ms(node.time);
      const key=resultKey(node.seq,node,node.callId);
      if(!durations.has(key) && start!==undefined && end!==undefined && end>=start) durations.set(key,end-start);
    }
    if(node.kind!=='assistant' || count(node.turn)===undefined || count(node.step)===undefined) continue;
    const key=stepKey(node), timing=row(node.timing), sample=samples.get(key) ?? {};
    sample.start??=ms(timing.stepStartTime);
    sample.end??=ms(timing.completedTime);
    sample.first??=ms(timing.firstTokenTime);
    if(sample.output===undefined) sample.output=readTokenCounts(node.usage,'step').outputTokens;
    samples.set(key,sample);
    if(facts.modelCalls===undefined && sample.end!==undefined && legacy.turnEnds?.has(Number(node.turn))) {
      closed.add(key);turns.add(Number(node.turn));
    }
  }

  let modelTime=0, firstTime=0, firstSteps=0, output=0, timedMs=0, timedSteps=0;
  for(const {start,first,end,output:tokens} of samples.values()) {
    if(start===undefined || end===undefined || end<=start) continue;
    modelTime+=end-start;
    if(first!==undefined && first>=start && first<=end) {
      firstTime+=first-start;firstSteps++;
    }
    if(tokens!==undefined) {
      timedMs+=end-start;output+=tokens;timedSteps++;
    }
  }
  const loadedOnly:string[]=[];
  function metric(key:string,projected:number|undefined,local:number|undefined) {
    if(projected!==undefined) return projected;
    if(partial && local!==undefined) loadedOnly.push(key);
    return local;
  }
  const llm=ms(stats.llmMs), first=ms(stats.ttftMs), firstStepsAll=positive(stats.ttftSteps);
  const decode=ms(stats.decodeMs), decoded=positive(stats.decodeTokens);
  // Batch delivery can put the first delta and completion in the same ms.
  // Measure start -> completion, including TTFT. Only use whole-log output
  // when its timing components cover the model time. Otherwise pair locally.
  const completeLocal=!partial && llm!==undefined && Math.abs(modelTime-llm)<0.001 && timedSteps>0;
  const covered=!completeLocal && llm!==undefined && llm>0 && first!==undefined && firstStepsAll!==undefined
    && decode!==undefined && decoded!==undefined && Math.abs(llm-first-decode)<0.001;
  const rate=covered ? decoded*1000/llm : undefined;
  const localRate=timedMs>0 && positive(output) ? output*1000/timedMs : undefined;
  const toolTime=durations.size ? [...durations.values()].reduce((a,b)=>a+b,0) : undefined;
  return {
    turnCount:metric('turnCount',count(stats.turns),turns.size || undefined),
    steps:metric('steps',count(stats.steps),closed.size || undefined),
    llmMs:metric('llmMs',llm,modelTime || undefined),
    toolMs:metric('toolMs',ms(stats.toolMs),toolTime),
    ttftMs:metric('ttftMs',first!==undefined && firstStepsAll && (llm===undefined || first<=llm)
      ? first/firstStepsAll : undefined,firstSteps ? firstTime/firstSteps : undefined),
    tokensPerSecond:metric('tokensPerSecond',ms(rate),ms(localRate)),
    speedSamples:covered ? firstStepsAll : timedSteps || undefined,loadedOnly,
  };
}

/** Do not fabricate token costs from text, or combine paged samples with
 * whole-log projections. Only substitute complete, settled turns. */
function sessionTokens(input:Inputs,partial:boolean|undefined,facts:Facts,turns:TurnUsage[]) {
  if(input.tokenUsage!=null) return readTokenCounts(input.tokenUsage);
  if(partial!==false || !turns.length || turns.length!==facts.boundaries.size ||
    turns.some(t=>facts.boundaries.get(t.turn)?.endSeq===undefined || t.totalTokens===undefined) ||
    facts.samples.size!==facts.closed.size || [...facts.closed].some(key=>!facts.samples.has(key))) return {};
  const stats=row(input.stats);
  if((count(stats.steps) ?? facts.closed.size)!==facts.closed.size ||
    (count(stats.turns) ?? facts.turns.size)!==facts.turns.size) return {};
  return aggregate(turns);
}

export function deriveUsage(input:Inputs):UsageSnapshot {
  const catalog=row(input.catalog), models=readModels(catalog);
  const view=(input.chatSnapshot ?? {}) as View, legacy=(input.chat ?? view.legacy ?? {}) as Legacy;
  const window=(input.eventWindow ?? {}) as Window;
  const facts=eventFacts(window,models);
  const turns=completedTurns(legacy,view,facts,models);
  const stats=row(input.stats), pressure=row(input.contextPressure), selection=row(input.modelSelection);
  const latest=routeOf(selection.lastUsed) ?? facts.route;
  const active=routeOf(selection.next) ?? routeOf(catalog.current) ?? latest;
  const measured=facts.route ?? latest;
  const modelChanged=!!(active && measured && keyOf(active)!==keyOf(measured));
  const pressureTokens=count(pressure.pressureTokens) ?? facts.lastInput,projectedTokens=count(pressure.projectedTokens);
  const contextWindow=positive(pressure.contextWindow) ?? (measured && models.get(keyOf(measured))?.contextWindow);
  const contextUsed=projectedTokens ?? pressureTokens;
  const partialHistory=window.hasMore ?? input.hasMore;
  return {...sessionTokens(input,partialHistory,facts,turns.turns), ...turns,models, ...modelInfo(active,models),modelChanged,
    ...activityStats(stats,facts,legacy,partialHistory!==false),
    pressureTokens,projectedTokens,contextUsed,contextWindow,
    contextPercent:contextUsed!==undefined && contextWindow ? 100*contextUsed/contextWindow : undefined,
    modelCalls:facts.modelCalls,toolCalls:facts.toolCalls,partialHistory,
    usedModels:[...facts.used.values()].map(route=>{const info=modelInfo(route,models);return `${info.provider} · ${info.model}`;}),
  };
}

/** A draft must not inherit counters from whichever Session DSH still has open. */
export function draftUsage(usage?:UsageSnapshot,selection?:Selection):UsageSnapshot {
  const models=usage?.models ?? new Map();
  const active=routeOf(selection) ?? routeOf({model:usage?.modelId,provider:usage?.providerId});
  return {models,...modelInfo(active,models),contextWindow:active && models.get(keyOf(active))?.contextWindow,
    turns:[],byTurn:new Map(),byMessage:new Map()};
}

export function useUsage(input:Inputs):UsageSnapshot {
  const view=input.chatSnapshot as View|undefined;
  const legacy=(input.chat ?? view?.legacy) as Legacy|undefined;
  return useMemo(()=>deriveUsage(input),[legacy?.nodes,legacy?.turnTimings,legacy?.turnEnds,view?.timeline,view?.nodes,
    input.stats,input.catalog,input.tokenUsage,input.contextPressure,input.modelSelection,input.eventWindow,input.hasMore]);
}
