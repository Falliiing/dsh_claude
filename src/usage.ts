import {useCallback, useMemo, useSyncExternalStore} from 'react';
import type {Directory, Selection, SessionFace, Snapshot} from './session';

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
  tokenUsage?:unknown;contextPressure?:unknown;eventWindow?:unknown;
};
type UsageSources = Pick<Inputs,'chat'|'chatSnapshot'|'stats'> & {session?:SessionFace;directory?:Directory;binding?:unknown};

const row=(value:unknown):Row=>value && typeof value==='object' ? value as Row : {};
const count=(value:unknown)=>typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : undefined;
const positive=(value:unknown)=>count(value) || undefined;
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
  const uncached=count(kind==='step' ? value.inputTokens : value.uncachedInputTokens);
  const output=count(value.outputTokens),read=count(value.cacheReadTokens),write=count(value.cacheWriteTokens);
  if(uncached===undefined || output===undefined || (value.cacheReadTokens!==undefined && read===undefined)
    || (value.cacheWriteTokens!==undefined && write===undefined)) return {};
  const known=sum(uncached,read ?? 0,write ?? 0);
  const exact=kind==='session' ? undefined : count(value.totalTokens);
  if(known===undefined || (kind==='turn' && exact===undefined) || (kind==='step' && value.totalTokens!==undefined && exact===undefined)) return {};
  const input=exact!==undefined ? count(exact-output) : sum(uncached,read,write);
  if(input===undefined || input<known || (read!==undefined && write!==undefined && input!==known)) return {};
  const total=sum(input,output);
  if(total===undefined) return {};
  return {inputTokens:input,outputTokens:output,totalTokens:total,uncachedInputTokens:uncached,
    cacheReadTokens:read,cacheWriteTokens:write,cacheHitRate:input>0 && read!==undefined ? read/input : undefined};
}

interface Boundary {
  startSeq?:number;endSeq?:number;startTime?:number;endTime?:number;
  calls?:number;tools?:number;route?:Route;window?:number;lastInput?:number;
}
// Only read lifecycle metadata. A transient streamed delta is never another
// call. Step start and retry-started are the same boundaries used by DSH.
function eventFacts(source:Window, models:ReturnType<typeof readModels>) {
  const boundaries=new Map<number,Boundary>();
  const tools=new Set<string>();
  const used=new Map<string,Route>();
  let route:Route|undefined, capacity:number|undefined, calls=0;
  for(const entry of source.entries ?? []) {
    if(entry.type!=='event') continue;
    const {type,data,seq,time}=entry.event;
    if(type==='request/context') {
      route=routeOf(data);
      capacity=positive(data.contextWindow);
      if(route) {
        const key=keyOf(route);
        models.set(key,{...models.get(key),contextWindow:capacity});
      }
      continue;
    }
    const turn=count(data?.turn);
    if(turn===undefined) continue;
    if(type==='turn/start') boundaries.set(turn,{startSeq:count(seq),startTime:count(time),calls:0,tools:0});
    const current=boundaries.get(turn);
    if(type==='step/start' || type==='llm/retry-started') {
      calls++;
      if(current) current.calls=(current.calls ?? 0)+1;
    } else if(type==='tool/call' && text(data.callId)) {
      const key=JSON.stringify([turn,data.callId]);
      if(!tools.has(key) && current) current.tools=(current.tools ?? 0)+1;
      tools.add(key);
    } else if(current && type==='assistant/message') {
      current.route=routeOf(row(data.message).source) ?? route;
      if(current.route)used.set(keyOf(current.route),current.route);
      current.window=route && current.route && keyOf(route)===keyOf(current.route) ? capacity : undefined;
      current.lastInput=readTokenCounts(data.usage,'step').inputTokens;
    } else if(current && type==='turn/end') {
      current.endSeq=count(seq);current.endTime=count(time);
    }
  }
  return {boundaries,modelCalls:source.entries ? calls : undefined,toolCalls:source.entries ? tools.size : undefined,route,used};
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
  const ids=new Set([...tails.keys(),...legacy.turnEnds?.keys() ?? [],...legacy.turnTimings?.keys() ?? [],...locations?.keys() ?? []]);
  const turns:TurnUsage[]=[];
  const byMessage=new Map<string,TurnUsage>(),byTurn=new Map<number,TurnUsage>();
  for(const turn of [...ids].sort((a,b)=>a-b)) {
    if(count(turn)===undefined) continue;
    const tail=tails.get(turn), timing=legacy.turnTimings?.get(turn), location=locations?.get(turn);
    const edge=facts.boundaries.get(turn);
    const startTime=count(timing?.startTime) ?? count(location?.start?.time) ?? edge?.startTime;
    const endTime=count(timing?.endTime) ?? count(location?.end?.time) ?? count(tail?.time) ?? edge?.endTime;
    const startSeq=count(location?.start?.seq) ?? edge?.startSeq;
    const endSeq=count(legacy.turnEnds?.get(turn)) ?? count(tail?.seq) ?? count(location?.end?.seq) ?? edge?.endSeq;
    if(endTime===undefined && endSeq===undefined) continue;
    const elapsedMs=endTime!==undefined && startTime!==undefined ? count(endTime-startTime) : undefined;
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
    const record:TurnUsage={turn,startSeq,endSeq,startTime,endTime,elapsedMs,messageKey,
      ...routeInfo(routes,models), ...readTokenCounts(usage,'turn'), contextUsed,contextWindow,
      modelCalls:edge?.calls,toolCalls:edge?.tools};
    turns.push(record);byTurn.set(turn,record);
    if(messageKey) byMessage.set(messageKey,record);
  }
  return {turns,byTurn,byMessage};
}

/** Read the existing projected counters, never synthesize usage from text or
 * combine a paged transcript with the whole-log billing totals. */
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
  const pressureTokens=count(pressure.pressureTokens),projectedTokens=count(pressure.projectedTokens);
  const contextWindow=positive(pressure.contextWindow) ?? (measured && models.get(keyOf(measured))?.contextWindow);
  const contextUsed=projectedTokens ?? pressureTokens;
  const ttft=count(stats.ttftMs), ttftSteps=positive(stats.ttftSteps);
  const decoded=count(stats.decodeTokens),decodeMs=positive(stats.decodeMs);
  return {...readTokenCounts(input.tokenUsage), ...turns,models, ...modelInfo(active,models),modelChanged,
    turnCount:count(stats.turns),steps:count(stats.steps),llmMs:count(stats.llmMs),toolMs:count(stats.toolMs),
    ttftMs:ttft!==undefined && ttftSteps ? ttft/ttftSteps : undefined,
    tokensPerSecond:decoded!==undefined && decodeMs ? decoded*1000/decodeMs : undefined,
    pressureTokens,projectedTokens,contextUsed,contextWindow,
    contextPercent:contextUsed!==undefined && contextWindow ? 100*contextUsed/contextWindow : undefined,
    modelCalls:facts.modelCalls,toolCalls:facts.toolCalls,partialHistory:window.hasMore,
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

function useValue(source?:Snapshot<unknown>) {
  const subscribe=useCallback((listener:()=>void)=>source?.subscribe(listener) ?? (()=>{}),[source]);
  return useSyncExternalStore(subscribe,()=>source?.getSnapshot());
}
export function useUsage({session,chat,chatSnapshot,directory,stats,binding}:UsageSources):UsageSnapshot {
  const tokenUsage=useValue(session?.projections.faceOf('tokenUsage'));
  const contextPressure=useValue(session?.projections.faceOf('contextPressure'));
  const modelSelection=useValue(session?.projections.faceOf('modelSelection'));
  const catalog=useValue(directory?.store);
  const view=chatSnapshot as View|undefined;
  const legacy=(chat ?? view?.legacy) as Legacy|undefined;
  const eventSource=(binding as {eventSource?:Snapshot<Window>}|undefined)?.eventSource;
  // Chat already subscribes to the event window. Ignore transient partial-text
  // renders until the timeline, durable nodes, projections or route changes.
  return useMemo(()=>deriveUsage({chat:legacy,chatSnapshot:view,stats,catalog,tokenUsage,contextPressure,modelSelection,
    eventWindow:eventSource?.getSnapshot()}),[legacy?.nodes,legacy?.turnTimings,legacy?.turnEnds,view?.timeline,view?.nodes,
      stats,catalog,tokenUsage,contextPressure,modelSelection,eventSource]);
}
