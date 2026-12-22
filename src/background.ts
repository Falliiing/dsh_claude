import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

// The desktop client owns the streams. Only these read-only faces and explicit
// navigation operations are visible to this panel. There is no job_output,
// terminal input, attachment, process creation or cancellation API here.
type Release = () => void;
type Store<T> = { subscribe(fn: Release): Release; getSnapshot(): T };
type JobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed';
type Status = JobStatus | 'inactive' | 'external' | 'unknown';
type Job = {
  id: string; owner?: string; kind: string; label: string; status: JobStatus;
  progress?: string; detail?: string; exitCode?: number; startedAt: number; finishedAt?: number;
  output: { total: number; earliest: number };
};
type Observation = { jobId: string; text: string; streaming: boolean; gapBefore: boolean; error?: string };
type JobsService = {
  state: Store<{rows: Record<string, readonly Job[]>; observed: Record<string, Observation>}>;
  watchRows(sessionId: string): Release;
  observe(sessionId: string, jobId: string): Release;
};
type Child = {id: string; name?: string; label?: string; createdAt: number; mode: 'external'|'continuable'|'one-shot'|'unknown'};
type Timing = {settledMs: number; active?: {since: number; through: number}; lastTurnCompleted?: boolean; lastTurnEndedAt?: number};
type Selection = {model: string; provider?: string; reasoningEffort?: string};
type Projections = {
  subagentCatalog?: readonly Child[];
  subagentTiming?: Timing;
  modelSelection?: {lastUsed?: Selection | null; next?: Selection | null};
  tokenUsage?: {uncachedInputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number};
};
type SessionList = {
  projectionsBySession?: Record<string, {state?: string; values?: Projections}>;
  byId?: Record<string, {running?: boolean; displayTitle?: string; formatStatus?: string; projectionValues?: Projections}>;
};
type StatusMap = ReadonlyMap<string, {running?: boolean}>;
type Terminal = {
  id: string; title: string; state: 'running'|'exited'|'failed'; origin: 'agent'|'user'; control: 'agent'|'user';
  cwd?: string; shell?: {name: string}; exitCode?: number | null; error?: string;
};
type Terminals = {
  watch(sessionId: string, listener:(rows: readonly Terminal[])=>void): Release;
  boundTerminal?(sessionId: string, contentId: string): string | undefined;
  bind?(sessionId: string, contentId: string, terminalId: string): void;
};
type Sidebar = {
  tabsIn?(id: string): readonly {id:string; kind:string; contentId:string}[];
  focus?(id: string): void;
  isExpanded?(): boolean;
  toggleExpanded?(): void;
  openTabIn?(sessionId: string, kind: 'terminal', options: {params:{terminalId:string}}): void;
  openResource?(address: string, options: {kind:'subagentchat';preferNewPane:true}): void;
};
type Host = {
  get?(key:string):unknown;
  sessions?: {list?: Store<SessionList>; binding?(id:string):{session:unknown}|undefined};
  uiSession?: {adapter?: {current?: Store<{key?: string}>}};
};
type Session = {projections?: {faceOf(key:string): Store<readonly Child[] | undefined> | undefined}};

export type BackgroundRow = {
  key: string; id: string; kind: 'job'|'agent'|'terminal'; label: string; status: Status;
  source?: string; progress?: string; detail?: string; exitCode?: number;
  time?: number; elapsed?: number; since?: number; output?: boolean;
  model?: Selection; nextModel?: boolean; tokens?: number; parent?: string; mode?: Child['mode'];
  cwd?: string; control?: Terminal['control'];
};
export type BackgroundState = {
  sessionId: string; rows: readonly BackgroundRow[]; running: number; loading: boolean;
  unavailable: boolean; incomplete: boolean;
  jobs?: JobsService; openTerminal?(id: string):void; openAgent?(id: string):void;
};

export const inProgress = (row: BackgroundRow) => row.status === 'running' || row.status === 'stopping';

/** Elapsed process time or active-turn time, never the lifetime of a child session. */
export function elapsedMs(row: BackgroundRow, now: number) {
  if (row.since !== undefined) return (row.elapsed ?? 0) + Math.max(0, now - row.since);
  return row.elapsed;
}

/** Only explicit percentages and step counts represent measured progress. */
export function progressPercent(text?: string) {
  const match = text?.trim().match(/^(\d+(?:\.\d+)?)\s*(?:%|\/\s*(\d+))(?=$|[\s·,，:：-])/);
  if (!match) return;
  const total = Number(match[2] ?? 100), done = Number(match[1]);
  if (Number.isFinite(total) && total > 0 && done <= total) return done / total * 100;
}

export function backgroundRows(sessionId: string, jobs: readonly Job[], terminals: readonly Terminal[],
  list?: SessionList, status?: StatusMap, children?: readonly Child[]): BackgroundRow[] {
  if (!sessionId) return [];
  const rows: BackgroundRow[] = [];
  for (const job of jobs) {
    // DSH includes unowned (global) jobs in every roster. They cannot be
    // attributed to this conversation and must not leak into its drawer.
    if (job.owner !== sessionId || !job.id) continue;
    const live = job.status==='running' || job.status==='stopping';
    const failed = job.status==='completed' && job.exitCode != null && job.exitCode !== 0;
    rows.push({kind:'job',key:`job:${job.id}`,id:job.id,label:job.label || job.id,source:job.kind,
      status:failed ? 'failed' : job.status,progress:live ? job.progress : undefined,detail:job.detail,exitCode:job.exitCode,
      output:live || job.output?.total > job.output?.earliest,time:job.finishedAt ?? job.startedAt,
      since:live ? job.startedAt : undefined,elapsed:!live && job.finishedAt != null ? Math.max(0,job.finishedAt-job.startedAt) : undefined});
  }
  // Walk only the held catalogs reachable from this session, including the
  // direct parent's address for navigation. Do not open or hydrate new sessions.
  const seen = new Set([sessionId]);
  const queue = [sessionId];
  for (const parent of queue) {
    const held = list?.projectionsBySession?.[parent];
    if (held?.state==='migration-required' || list?.byId?.[parent]?.formatStatus==='migration-required') continue;
    const catalog = (parent===sessionId ? children : undefined) ?? held?.values?.subagentCatalog ?? list?.byId?.[parent]?.projectionValues?.subagentCatalog;
    if (!Array.isArray(catalog)) continue;
    for (const child of catalog as Child[]) {
      if (!child?.id || seen.has(child.id)) continue;
      seen.add(child.id);
      const external = child.mode==='external';
      if (!external) queue.push(child.id);
      const summary = external ? undefined : list?.byId?.[child.id];
      const values = external ? undefined : list?.projectionsBySession?.[child.id]?.values;
      const timing = values?.subagentTiming ?? summary?.projectionValues?.subagentTiming;
      const selection = values?.modelSelection ?? summary?.projectionValues?.modelSelection;
      const usage = values?.tokenUsage ?? summary?.projectionValues?.tokenUsage;
      const tokens = usage && usage.uncachedInputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
      const active = external ? undefined : status?.get(child.id)?.running ?? summary?.running;
      const state = external ? 'external' : active ? 'running' : timing?.lastTurnCompleted ? 'completed' : active===false ? 'inactive' : 'unknown';
      const extra = timing?.active && !active ? Math.max(0,timing.active.through-timing.active.since) : 0;
      rows.push({kind:'agent',key:`agent:${child.id}`,id:child.id,parent,mode:child.mode,
        label:child.label || summary?.displayTitle || child.name || child.id,source:child.name,status:state,
        time:timing?.active?.since ?? timing?.lastTurnEndedAt ?? child.createdAt,
        since:active ? timing?.active?.since : undefined,elapsed:timing ? timing.settledMs+extra : undefined,
        model:selection?.lastUsed ?? selection?.next ?? undefined,nextModel:!selection?.lastUsed && !!selection?.next,
        tokens:Number.isFinite(tokens) ? tokens : undefined});
    }
  }
  for (const terminal of terminals) {
    if (!terminal.id) continue;
    const status = terminal.state==='running' ? 'running' : terminal.state==='failed' || terminal.exitCode ? 'failed' : 'completed';
    rows.push({kind:'terminal',key:`terminal:${terminal.id}`,id:terminal.id,label:terminal.title || terminal.shell?.name || terminal.id,
      source:terminal.shell?.name,detail:terminal.error,exitCode:terminal.exitCode ?? undefined,cwd:terminal.cwd,control:terminal.control,status});
  }
  return rows.sort((a,b)=> Number(inProgress(b))-Number(inProgress(a)) || (b.time ?? 0)-(a.time ?? 0));
}

function useSource<T>(store?: Store<T>) {
  const subscribe = useCallback((notify:Release) => store?.subscribe?.(notify) ?? (()=>{}),[store]);
  return useSyncExternalStore(subscribe,()=>store?.getSnapshot?.());
}
function service<T>(ctx:Host,key:string):T|undefined {
  try { return ctx.get?.(key) as T|undefined; } catch { return undefined; }
}

/** Focus a retained terminal. Never request a new shell when the target vanishes. */
export function revealTerminal(sidebar: Sidebar, terminals: Terminals, sessionId:string, terminalId:string) {
  const before = [...(sidebar.tabsIn?.(sessionId) ?? [])];
  const existing = before.find(tab=>tab.kind==='terminal' && terminals.boundTerminal?.(sessionId,tab.contentId)===terminalId);
  if (existing && sidebar.focus) {
    sidebar.focus(existing.id);
    if (sidebar.isExpanded?.()===false) sidebar.toggleExpanded?.();
    return;
  }
  if (!sidebar.openTabIn) throw Error('Missing terminal viewer');
  sidebar.openTabIn(sessionId,'terminal',{params:{terminalId}});
  const opened = sidebar.tabsIn?.(sessionId).filter(tab=>tab.kind==='terminal' && !before.some(old=>old.id===tab.id));
  if (opened?.length===1) terminals.bind?.(sessionId,opened[0].contentId,terminalId);
}

const EMPTY_TERMINALS: readonly Terminal[] = [];
const EMPTY_JOBS: readonly Job[] = [];

export function useBackground(context: unknown, id: string, session: unknown, enabled: boolean, close?: Release): BackgroundState {
  const ctx = context as Host;
  const sessionId = enabled && session ? id : '';
  // Cordis may bind a fresh service facade to a caller. Keep it for this
  // session generation so publishing a roster cannot reopen its own stream.
  const {jobs,terminals,sidebar,sessionStatus} = useMemo(()=>sessionId ? {
    jobs:service<JobsService>(ctx,'jobs'), terminals:service<Terminals>(ctx,'webTerminals'),
    sidebar:service<Sidebar>(ctx,'sidebarRight'), sessionStatus:service<Store<StatusMap>>(ctx,'uiSession.sessionStatus'),
  } : {},[ctx,sessionId,session]);
  const list = useSource(sessionId ? service<{list?:Store<SessionList>}>(ctx,'sessions')?.list : undefined);
  const status = useSource(sessionStatus);
  const catalog = useMemo(()=>sessionId ? (session as Session).projections?.faceOf('subagentCatalog') : undefined,[sessionId,session]);
  const children = useSource(catalog);
  const subscribe = useCallback((notify:Release)=>jobs?.state.subscribe(notify) ?? (()=>{}),[jobs]);
  const roster = useSyncExternalStore(subscribe,()=>jobs?.state.getSnapshot().rows[sessionId] ?? EMPTY_JOBS);
  // This generation object also fences stale terminal callbacks, including A→B→A.
  const source = useMemo(()=>({sessionId,session,jobs,terminals}),[sessionId,session,jobs,terminals]);
  const [watch,setWatch] = useState<{source:typeof source; terminals:readonly Terminal[]; failed:boolean}>();
  useEffect(()=>{
    const {sessionId,jobs,terminals}=source;
    if (!sessionId) return;
    let current = true, failed = false;
    let latest = EMPTY_TERMINALS;
    const release:Release[]=[];
    const publish=()=>{if(current) setWatch({source,terminals:latest,failed});};
    try { if(jobs?.watchRows) release.push(jobs.watchRows(sessionId)); } catch {failed=true;}
    try {
      if(terminals?.watch) release.push(terminals.watch(sessionId,rows=>{latest=rows;publish();}));
    } catch {failed=true;}
    publish();
    return ()=>{current=false;for(const off of release) off?.();};
  },[source]);
  const terminalRows = watch?.source===source ? watch.terminals : EMPTY_TERMINALS;
  const rows=useMemo(()=>backgroundRows(sessionId,roster,terminalRows,list,status,children),[sessionId,roster,terminalRows,list,status,children]);
  function checkCurrent() {
    const current=service<{adapter?:{current?:Store<{key?:string}>}}>(ctx,'uiSession')?.adapter?.current?.getSnapshot()?.key;
    const sessions=service<{binding?(id:string):{session?:unknown}|undefined}>(ctx,'sessions');
    if (!sessionId || (current && current!==sessionId) || (sessions?.binding && sessions.binding(sessionId)?.session!==session)) throw Error('Session changed');
  }
  return {
    sessionId,rows,jobs,running:rows.filter(row=>row.kind!=='terminal' && inProgress(row)).length,
    loading:!!sessionId && (watch?.source!==source || list?.projectionsBySession?.[sessionId]?.state==='loading'),
    unavailable:!sessionId || (!jobs && !terminals?.watch && !list && !children),
    incomplete:(watch?.source===source && watch.failed) || list?.projectionsBySession?.[sessionId]?.state==='error',
    openTerminal:sidebar?.openTabIn && terminals ? terminalId=>{
      checkCurrent();
      if(!terminalRows.some(row=>row.id===terminalId)) throw Error('Terminal unavailable');
      revealTerminal(sidebar,terminals,sessionId,terminalId);
      close?.();
    } : undefined,
    openAgent:sidebar?.openResource ? childId=>{
      checkCurrent();
      const agent=rows.find(row=>row.kind==='agent' && row.id===childId);
      if(!agent?.parent || !agent.mode || agent.mode==='external') throw Error('Missing subagent');
      const query = new URLSearchParams({parent:agent.parent,mode:agent.mode});
      sidebar.openResource!(`dsh-resource://subagentchat/session/${encodeURIComponent(childId)}?${query}`,{kind:'subagentchat',preferNewPane:true});
      close?.();
    } : undefined,
  };
}

/** Acquired by the expanded item only. The host owns both retention and cursors. */
export function observeOutput(jobs: JobsService, sessionId: string, jobId: string, notify:Release) {
  const owns = jobs.state.getSnapshot().rows[sessionId]?.some(job=>job.id===jobId && job.owner===sessionId);
  if (!sessionId || !owns) throw Error('Job unavailable');
  const release = jobs.observe(sessionId,jobId);
  try {
    const off=jobs.state.subscribe(notify);
    return ()=>{off();release();};
  } catch (error) {release();throw error;}
}

export function useJobOutput(state:BackgroundState, id:string) {
  const {jobs,sessionId}=state;
  const [retry,setRetry]=useState(0);
  const [failed,setFailed]=useState(false);
  const subscribe=useCallback((notify:Release)=>{
    if(!jobs?.observe) return ()=>{};
    try {return observeOutput(jobs,sessionId,id,notify);}
    catch {setFailed(true);return ()=>{};}
  },[jobs,sessionId,id,retry]);
  const output=useSyncExternalStore(subscribe,()=>jobs?.state.getSnapshot().observed?.[id]);
  return {output:output?.jobId===id ? output : undefined,failed:failed || !jobs?.observe,
    retry:()=>{setFailed(false);setRetry(n=>n+1);}};
}
