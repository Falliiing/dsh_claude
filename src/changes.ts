import {useCallback,useEffect,useMemo,useState} from 'react';
import type {EventWindow} from './activity';

export type ChangeFile = {path:string;display:string;added:number;deleted:number;binary?:boolean;oversized?:boolean};
export type ChangeSummary = {turn:number;cwd:string;files:ChangeFile[];total:number;added:number;deleted:number};
export type Hunk={oldStart:number;newStart:number;oldLines:number;newLines:number;lines:string[]};
export type Comparison = {kind:'text'|'binary'|'oversized';path:string;before?:boolean;after?:boolean;hunks?:Hunk[];coarse?:boolean};
export type ChangeRecord={seq:number;turn:number;status:'loading'|'missing'|'error'|'done';summary?:ChangeSummary};
export type Changes={records:ChangeRecord[];retry():void;compare(seq:number,index:number,signal:AbortSignal):Promise<Comparison>};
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
  const [loaded,setLoaded]=useState<{id:string;items:Map<number,ChangeRecord>}>({id:'',items:new Map()});
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!id || !enabled || !refs.length)return;
    const stop=new AbortController();
    const queue=refs.filter(([,seq])=>loaded.id!==id || !loaded.items.has(seq));
    async function worker(){
      for(let row=queue.shift();row && !stop.signal.aborted;row=queue.shift()) {
        const [turn,seq]=row;
        let entry:ChangeRecord;
        try {
          const summary:ChangeSummary|undefined=await request(id,seq,stop.signal);
          if(summary && !verifySummary(summary,turn))throw Error('Invalid summary');
          entry={seq,turn,status:summary?'done':'missing',summary};
        } catch {entry={seq,turn,status:'error'};}
        if(!stop.signal.aborted)setLoaded(old=>({id,items:new Map(old.id===id?old.items:[]).set(seq,entry)}));
      }
    }
    for(let i=0;i<3;i++)void worker();
    return ()=>stop.abort();
  },[id,enabled,refs,attempt]);
  const compare=useCallback(async(seq:number,index:number,signal:AbortSignal)=>{
    const value:Comparison=await request(id,seq,signal,index);
    if(!value || !['text','binary','oversized'].includes(value.kind) || typeof value.path!=='string')throw Error('Unavailable');
    if(value.kind==='text' && (!Array.isArray(value.hunks) || value.hunks.some(h=>!count(h.oldStart)||!count(h.newStart)||!Array.isArray(h.lines)||h.lines.some(s=>typeof s!=='string'))))throw Error('Invalid diff');
    return value;
  },[id]);
  const retry=useCallback(()=>{setLoaded({id,items:new Map()});setAttempt(v=>v+1);},[id]);
  return useMemo(()=>({records:refs.map(([turn,seq])=>(loaded.id===id?loaded.items.get(seq):undefined)??{turn,seq,status:'loading' as const}),compare,retry}),[id,refs,loaded,compare,retry]);
}
