import {useEffect, useMemo, useRef, useState} from 'react';
import type {Runtime, Session} from './session';
import type {Translate} from './locale';

export type Placement = {project?: string; group?: string; parent?: string; deleted?: boolean};
type Library = Record<string, Placement>;
const storageKey = 'dsh.claude.library.v1';
function readLibrary(): Library {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string,Placement] => {
        const row = entry[1];
        return !!row && typeof row === 'object' && !Array.isArray(row) && Object.entries(row).every(([k,v]) =>
          k === 'deleted' ? typeof v === 'boolean' : ['project','parent','group'].includes(k) && typeof v === 'string');
      }));
  } catch { /* session-only storage */ }
  return {};
}
export function canNest(rows: Library, id: string, parent: string) {
  const seen = new Set([id]);
  let cursor: string | undefined = parent;
  while (cursor) {
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = rows[cursor]?.parent;
  }
  return true;
}
function organize(active:Session[],archived:Session[],rows:Library) {
  const groups = [...new Set(active.map(s => rows[s.id]?.group).filter((group):group is string => !!group))];
  const organized = new Map<string,{session:Session;depth:number}[]>();
  const children = new Map<string,Session[]>();
  const present = new Set(active.map(s => s.id));
  for (const session of active) {
    const parent = rows[session.id]?.parent;
    if (parent && present.has(parent)) {
      const entries = children.get(parent) ?? [];
      entries.push(session);
      children.set(parent,entries);
    }
  }
  const seen = new Set<string>();
  function add(session:Session,depth:number,group:string) {
    if (seen.has(session.id)) return;
    seen.add(session.id);
    const items = organized.get(group) ?? [];
    items.push({session,depth});
    organized.set(group,items);
    for (const child of children.get(session.id) ?? []) add(child,depth+1,group);
  }
  for (const s of active) if (!present.has(rows[s.id]?.parent ?? '')) add(s,0,rows[s.id]?.group ?? '');
  for (const s of active) if (!seen.has(s.id)) add(s,0,'');
  return {groups,organized,archived:archived.filter(s=>!rows[s.id]?.deleted),trash:archived.filter(s=>rows[s.id]?.deleted)};
}
export function useLibrary(runtime:Runtime|undefined, visible:boolean, t:Translate, removed:(id:string,trash:boolean)=>void, report:(message:string)=>void) {
  const [rows, setRows] = useState(readLibrary);
  const latest = useRef(rows);
  const lock = useRef<WakeLockSentinel | null>(null);
  const [awake, setAwake] = useState('');
  function save(id:string, patch:Placement, detach=false) {
    const next:Library = {...latest.current, [id]:{...latest.current[id], ...patch}};
    if (detach) for (const [child,info] of Object.entries(next)) if (info.parent === id) next[child] = {...info,parent:undefined};
    setRows(next);
    latest.current = next;
    try { window.localStorage.setItem(storageKey,JSON.stringify(next)); } catch { report(t('storageError')); }
  }
  const index=useMemo(()=>organize(runtime?.sessions??[],runtime?.archived??[],rows),[runtime?.sessions,runtime?.archived,rows]);
  const current = runtime?.current?.id;
  useEffect(() => {
    if (!visible || awake !== current) {
      if (lock.current) void lock.current.release().catch(()=>{});
      lock.current=null;
      if (awake) setAwake('');
    }
  }, [current,visible,awake]);
  useEffect(() => () => { if (lock.current) void lock.current.release().catch(()=>{}); }, []);
  return {
    rows, ...index, awake, save,
    canWake: typeof navigator !== 'undefined' && !!navigator.wakeLock,
    async wake(id:string) {
      if (lock.current) await lock.current.release();
      if (awake === id) { setAwake(''); return; }
      const request = await navigator.wakeLock.request('screen');
      lock.current = request;
      request.addEventListener('release', () => { if (lock.current===request) { lock.current=null; setAwake(''); } },{once:true});
      setAwake(id);
    },
    async remove(row:Session,trash:boolean) {
      if (!runtime) throw Error(t('unavailable'));
      if (row.running || (row.id === current && (runtime.pending || runtime.lifecycle?.running || runtime.lifecycle?.awaitingFirstTurn))) throw Error(t('activeHint'));
      await runtime.archive(row.id);
      save(row.id,trash ? {deleted:true,group:undefined,parent:undefined,project:undefined} : {deleted:false},trash);
      removed(row.id,trash);
    },
    async restore(id:string) {
      if (!runtime) throw Error(t('unavailable'));
      await runtime.restore(id);
      save(id,{deleted:false});
    },
  };
}
export type SessionLibrary = ReturnType<typeof useLibrary>;
