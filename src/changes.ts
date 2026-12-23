import {useCallback,useEffect,useMemo,useSyncExternalStore} from 'react';
import type {EventWindow} from './activity';

export type ChangeFile = {path:string;display:string;added:number;deleted:number;binary?:boolean;oversized?:boolean};
export type ChangeSummary = {turn:number;cwd:string;files:ChangeFile[];total:number;added:number;deleted:number};
export type Hunk={oldStart:number;newStart:number;oldLines:number;newLines:number;lines:string[]};
export type Comparison = {kind:'text'|'binary'|'oversized';path:string;before?:boolean;after?:boolean;hunks?:Hunk[];coarse?:boolean};
export type ChangeRecord={seq:number;turn:number;status:'deferred'|'loading'|'missing'|'error'|'done';summary?:ChangeSummary};
export type Changes={records:ChangeRecord[];loadTurn(turn:number):void;loadMore():void;retry():void;compare(seq:number,index:number,signal:AbortSignal):Promise<Comparison>};
const count=(n:unknown)=>Number.isSafeInteger(n) && Number(n)>=0;
function verifySummary(summary:ChangeSummary,turn:number){
  return summary?.turn===turn && typeof summary.cwd==='string' && count(summary.total) && count(summary.added) && count(summary.deleted) &&
    Array.isArray(summary.files) && summary.files.every(file=>file && typeof file.path==='string' && typeof file.display==='string' && count(file.added) && count(file.deleted));
}
// Same document-relative routes and coordinates as DSH's changed-files card.
async function request(id:string,seq:number,signal:AbortSignal,index?:number) {
  if(!id || !count(seq) || (index!==undefined && !count(index)))throw Error('Invalid coordinates');
  const query=new URLSearchParams({sessionId:id,seq:String(seq)});
  if(index!==undefined)query.set('index',String(index));
  const result=await fetch(`api/changes.${index===undefined?'summary':'diff'}?${query}`,{
    signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',
  });
  if(result.status===404)return undefined;
  if(!result.ok)throw Error(`DSH ${result.status}`);
  return result.json();
}
const PAGE_SIZE=12;
type Coordinate=[turn:number,seq:number];

// Keep the queue local to one foreground session. Adding a page or selecting a
// turn must not restart the in-flight requests for the current page.
function summaryStore(id:string) {
  const items=new Map<number,ChangeRecord>();
  const selected=new Set<number>();
  const running=new Map<number,AbortController>();
  const listeners=new Set<()=>void>();
  let queue:Coordinate[]=[], refs:Coordinate[]=[], enabled=false, version=0;
  const publish=()=>{version++;for(const notify of listeners)notify();};
  async function resolve([turn,seq]:Coordinate,job:AbortController){
    let entry:ChangeRecord;
    try {
      const summary:ChangeSummary|undefined=await request(id,seq,job.signal);
      if(summary && !verifySummary(summary,turn))throw Error('Invalid summary');
      entry={seq,turn,status:summary?'done':'missing',summary};
    } catch {entry={seq,turn,status:'error'};}
    if(running.get(seq)!==job)return;
    running.delete(seq);
    items.set(seq,entry);
    publish();
    pump();
  }
  function pump(){
    while(enabled && running.size<3 && queue.length) {
      const row=queue.shift()!;
      const job=new AbortController();
      running.set(row[1],job);
      void resolve(row,job);
    }
  }
  function refresh(priority?:number){
    queue=refs.filter(([,seq])=>selected.has(seq) && !items.has(seq) && !running.has(seq));
    if(priority!==undefined)queue.sort((a,b)=>Number(b[1]===priority)-Number(a[1]===priority));
    publish();
    pump();
  }
  function stop(){
    enabled=false;
    queue=[];
    for(const job of running.values())job.abort();
    running.clear();
  }
  return {
    subscribe(notify:()=>void){listeners.add(notify);return ()=>{listeners.delete(notify);};},
    snapshot:()=>version,
    stop,
    update(next:Coordinate[],active:boolean){
      if(!active || !id)stop();
      else enabled=true;
      refs=next;
      const available=new Set(refs.map(row=>row[1]));
      for(const seq of selected)if(!available.has(seq)){
        running.get(seq)?.abort();
        running.delete(seq);
        selected.delete(seq);
        items.delete(seq);
      }
      for(const [,seq] of refs.slice(0,PAGE_SIZE))selected.add(seq);
      refresh();
    },
    records:()=>refs.map(([turn,seq]):ChangeRecord=>items.get(seq)??{turn,seq,status:selected.has(seq)?'loading':'deferred'}),
    loadTurn(turn:number){
      const seq=refs.find(row=>row[0]===turn)?.[1];
      if(seq===undefined || selected.has(seq))return;
      selected.add(seq);
      refresh(seq);
    },
    loadMore(){
      let count=0;
      for(const [,seq] of refs){
        if(selected.has(seq))continue;
        selected.add(seq);
        if(++count>=PAGE_SIZE)break;
      }
      if(count)refresh();
    },
    retry(){
      for(const [seq,item] of items)if(item.status!=='done')items.delete(seq);
      refresh();
    },
  };
}

export function useChanges(id:string,events:EventWindow|undefined,enabled:boolean):Changes {
  const revision=useMemo(()=>{
    const turns=new Map<number,number>();
    for(const {event} of events?.entries??[]) {
      const turn=event.type==='workspace/changes'?event.data?.turn:undefined;
      if(turn && count(turn) && count(event.seq))turns.set(turn,event.seq);
    }
    return JSON.stringify(Array.from(turns.entries()).reverse());
  },[events]);
  const refs=useMemo(()=>JSON.parse(revision) as [number,number][],[revision]);
  const store=useMemo(()=>summaryStore(id),[id]);
  const version=useSyncExternalStore(store.subscribe,store.snapshot);
  useEffect(()=>()=>store.stop(),[store]);
  useEffect(()=>store.update(refs,enabled),[store,refs,enabled]);
  const compare=useCallback(async(seq:number,index:number,signal:AbortSignal)=>{
    const value:Comparison=await request(id,seq,signal,index);
    if(!value || !['text','binary','oversized'].includes(value.kind) || typeof value.path!=='string')throw Error('Unavailable');
    if(value.kind==='text' && (!Array.isArray(value.hunks) || value.hunks.some(h=>!count(h.oldStart)||!count(h.newStart)||!Array.isArray(h.lines)||h.lines.some(s=>typeof s!=='string'))))throw Error('Invalid diff');
    return value;
  },[id]);
  return useMemo(()=>({
    records:store.records(),compare,loadTurn:store.loadTurn,loadMore:store.loadMore,retry:store.retry,
  }),[store,version,compare]);
}
