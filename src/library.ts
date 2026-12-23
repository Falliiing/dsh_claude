import {useEffect, useMemo, useRef, useState} from 'react';
import type {Runtime, Session} from './session';
import type {Translate} from './locale';

export type Placement = {project?: string; group?: string; parent?: string; deleted?: boolean};
type Library = Record<string, Placement>;
type Change = {id: string; patch: Record<string, string | boolean | null> | null; opId: string};
type StoredState = {initialized: boolean; revision: number; rows: Library};
const storageKey = 'dsh.claude.library.v1';
const pendingStorageKey = 'dsh.claude.library.pending.v1';
const forbiddenIds = new Set(['__proto__', 'prototype', 'constructor']);
function operationId(): string { return crypto.randomUUID(); }

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !forbiddenIds.has(value) && !/[\u0000-\u001f\u007f]/.test(value);
}
function validField(key: string, value: unknown): value is string | boolean {
  if (key === 'deleted') return typeof value === 'boolean';
  if (key === 'group') return typeof value === 'string' && value.length <= 1024 && !value.includes('\0');
  return (key === 'project' || key === 'parent') && validId(value);
}
function readLibrary(): Library {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return Object.create(null) as Library;
    const rows: Library = Object.create(null) as Library;
    for (const [id, raw] of Object.entries(value).slice(0, 10000)) {
      if (!validId(id) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const placement: Placement = {};
      for (const [key, field] of Object.entries(raw)) {
        if (validField(key, field)) Object.assign(placement, {[key]: field});
      }
      if (Object.keys(placement).length) rows[id] = placement;
    }
    return rows;
  } catch { /* Browser storage remains a best-effort offline cache. */ }
  return Object.create(null) as Library;
}
function readPendingChanges(): Change[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(pendingStorageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    const changes: Change[] = [];
    for (const raw of value) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const row = raw as Record<string, unknown>;
      if (!validId(row.id) || Object.keys(row).some(key => !['id', 'patch', 'opId'].includes(key)) ||
          !('patch' in row)) continue;
      const opId = row.opId === undefined ? operationId() : row.opId;
      if (typeof opId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(opId)) continue;
      if (row.patch === null) {
        changes.push({id: row.id, patch: null, opId});
        continue;
      }
      if (!row.patch || typeof row.patch !== 'object' || Array.isArray(row.patch)) continue;
      const patch: Record<string, string | boolean | null> = {};
      let valid = true;
      for (const [key, field] of Object.entries(row.patch)) {
        if (field === null && ['project', 'group', 'parent', 'deleted'].includes(key)) patch[key] = null;
        else if (validField(key, field)) patch[key] = field;
        else { valid = false; break; }
      }
      if (valid) changes.push({id: row.id, patch, opId});
    }
    return changes;
  } catch { /* A missing or damaged outbox leaves the old browser cache usable. */ }
  return [];
}
function applyBatch(base: Library, changes: readonly Change[]): Library {
  if (!changes.length) return base;
  const rows: Library = Object.assign(Object.create(null) as Library, base);
  for (const change of changes) applyChange(rows, change);
  return rows;
}
function applyChange(rows: Library, change: Change): void {
  const {id, patch} = change;
  if (patch === null) {
    delete rows[id];
    for (const [child, row] of Object.entries(rows)) {
      if (row.parent !== id) continue;
      const next = {...row};
      delete next.parent;
      if (Object.keys(next).length) rows[child] = next;
      else delete rows[child];
    }
    return;
  }
  const next: Placement = {...rows[id]};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key as keyof Placement];
    else Object.assign(next, {[key]: value});
  }
  if (Object.keys(next).length) rows[id] = next;
  else delete rows[id];
}
function stateOf(raw: unknown): StoredState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid DSH organization response');
  const row = raw as Record<string, unknown>;
  if (typeof row.initialized !== 'boolean' || !Number.isSafeInteger(row.revision) ||
      (row.revision as number) < 0 || !row.rows || typeof row.rows !== 'object' || Array.isArray(row.rows)) {
    throw Error('Invalid DSH organization response');
  }
  const rows: Library = Object.create(null) as Library;
  for (const [id, value] of Object.entries(row.rows)) {
    if (!validId(id) || !value || typeof value !== 'object' || Array.isArray(value)) {
      throw Error('Invalid DSH organization entry');
    }
    const placement: Placement = {};
    for (const [key, field] of Object.entries(value)) {
      if (!validField(key, field)) throw Error('Invalid DSH organization entry');
      Object.assign(placement, {[key]: field});
    }
    rows[id] = placement;
  }
  const complete = new Set<string>();
  for (const key of Object.keys(rows)) {
    if (complete.has(key)) continue;
    const path = new Set<string>();
    let id: string | undefined = key;
    while (id && !complete.has(id)) {
      if (path.has(id)) throw Error('Cyclic session nesting');
      path.add(id);
      id = rows[id]?.parent;
    }
    for (const visited of path) complete.add(visited);
  }
  return {initialized: row.initialized, revision: row.revision as number, rows};
}
async function requestLibrary(method: 'GET' | 'POST', body?: unknown): Promise<StoredState> {
  const response = await fetch('/api/claude.library', {
    method, mode: 'same-origin', redirect: 'error', cache: 'no-store', credentials: 'same-origin',
    signal: AbortSignal.timeout(20000),
    ...(method === 'POST' ? {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {}),
  });
  const payload: unknown = await response.json().catch(() => undefined);
  const result = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown> : {};
  if (result.ok === false || result.error) {
    const error = result.error && typeof result.error === 'object' ? result.error as Record<string, unknown> : {};
    throw Error(typeof error.message === 'string' ? error.message : 'DSH organization request failed');
  }
  if (!response.ok || payload === undefined || !('value' in result)) throw Error(`DSH ${response.status}`);
  return stateOf(result.value);
}

const backupFormat = 'dsh.claude.organization.v1';
export function parseBackup(value: unknown): Library {
  const backup = value as {format?:unknown;rows?:unknown};
  if (!backup || backup.format !== backupFormat || !backup.rows || typeof backup.rows !== 'object' ||
    Object.keys(backup.rows).length > 10000) throw Error('Invalid backup');
  return stateOf({initialized:true,revision:0,rows:backup.rows}).rows;
}

// Cache shared ancestors across candidates in the open "Nest" menu.
export function parentFilter(rows: Library, id: string) {
  const allowed = new Map<string, boolean>([[id, false]]);
  return ({id: parent}: Pick<Session,'id'>) => {
    const path = new Set<string>();
    let key: string | undefined = parent;
    while (key && !allowed.has(key) && !path.has(key)) {
      path.add(key);
      key = rows[key]?.parent;
    }
    const valid = !key || allowed.get(key) === true;
    for (const visited of path) allowed.set(visited, valid);
    return valid;
  };
}
export function organize(active:Session[],archived:Session[],rows:Library) {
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
  function add(root:Session, group:string) {
    if (seen.has(root.id)) return;
    const items = organized.get(group) ?? [];
    organized.set(group,items);
    const pending = [{session:root,depth:0}];
    while (pending.length) {
      const item = pending.pop()!;
      if (seen.has(item.session.id)) continue;
      seen.add(item.session.id);
      items.push(item);
      const nested = children.get(item.session.id);
      if (!nested) continue;
      for (let i=nested.length-1;i>=0;i--) pending.push({session:nested[i],depth:item.depth+1});
    }
  }
  for (const s of active) if (!present.has(rows[s.id]?.parent ?? '')) add(s,rows[s.id]?.group ?? '');
  for (const s of active) if (!seen.has(s.id)) add(s,'');
  return {groups,organized,archived:archived.filter(s=>!rows[s.id]?.deleted),trash:archived.filter(s=>rows[s.id]?.deleted)};
}

export function useLibrary(runtime:Runtime|undefined, visible:boolean, t:Translate, removed:(id:string,trash:boolean)=>void, report:(message:string)=>void) {
  const legacyRows = useRef<Library | undefined>(undefined);
  const [rows, setRows] = useState<Library>(() => {
    const initial = readLibrary();
    legacyRows.current = initial;
    return initial;
  });
  const latest = useRef(rows);
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const pendingChanges = useRef<Change[]>([]);
  const pendingLoaded = useRef(false);
  if (!pendingLoaded.current) {
    pendingChanges.current = readPendingChanges();
    pendingLoaded.current = true;
  }
  const remoteState = useRef<StoredState | undefined>(undefined);
  const remoteTask = useRef<Promise<void> | undefined>(undefined);
  const outboxDurable = useRef(true);
  const lock = useRef<WakeLockSentinel | null>(null);
  const [awake, setAwake] = useState('');

  function cache(next: Library) {
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { report(t('storageError')); }
  }
  function cachePending() {
    try {
      if (pendingChanges.current.length) {
        window.localStorage.setItem(pendingStorageKey, JSON.stringify(pendingChanges.current));
      } else {
        window.localStorage.removeItem(pendingStorageKey);
      }
      outboxDurable.current = true;
      return true;
    } catch {
      outboxDurable.current = false;
      report(t('storageError'));
      return false;
    }
  }
  function reconcile(state: StoredState) {
    if (remoteState.current && remoteState.current.revision > state.revision) state = remoteState.current;
    remoteState.current = state;
    const view = applyBatch(state.rows, pendingChanges.current);
    latest.current = view;
    setRows(view);
    cache(view);
  }
  async function syncRemote() {
    if (!runtimeRef.current) return;
    if (remoteTask.current) return remoteTask.current;
    const task = (async () => {
      try {
        if (pendingChanges.current.length && !cachePending()) return;
        let state = remoteState.current;
        if (!state) {
          state = await requestLibrary('GET');
          if (!state.initialized) {
            const migrating = pendingChanges.current.slice();
            if (migrating.length && !outboxDurable.current) return;
            state = await requestLibrary('POST', {
              action: 'sync', legacy: legacyRows.current ?? latest.current, changes: migrating.slice(0, 10000),
            });
            pendingChanges.current.splice(0, Math.min(migrating.length, 10000));
            cachePending();
          }
          reconcile(state);
        }
        while (pendingChanges.current.length && outboxDurable.current) {
          const changes = pendingChanges.current.slice(0, 10000);
          const updated = await requestLibrary('POST', {action: 'sync', legacy: {}, changes});
          pendingChanges.current.splice(0, changes.length);
          cachePending();
          reconcile(updated);
        }
      } catch (error) {
        report(error instanceof Error ? error.message : t('storageError'));
      }
    })();
    remoteTask.current = task;
    try { await task; }
    finally { if (remoteTask.current === task) remoteTask.current = undefined; }
  }
  function save(id:string, patch:Placement, detach=false) {
    const normalized: Record<string, string | boolean | null> = {};
    for (const [key, value] of Object.entries(patch)) normalized[key] = value === undefined ? null : value;
    const changes: Change[] = [{id, patch: normalized, opId: operationId()}];
    if (detach) {
      for (const [child, info] of Object.entries(latest.current)) {
        if (info.parent === id) changes.push({id: child, patch: {parent: null}, opId: operationId()});
      }
    }
    const next = applyBatch(latest.current, changes);
    latest.current = next;
    setRows(next);
    pendingChanges.current.push(...changes);
    // Persist each stable operation ID before sending so a lost response can be replayed safely.
    cachePending();
    cache(next);
    void syncRemote();
  }
  const index=useMemo(()=>organize(runtime?.sessions??[],runtime?.archived??[],rows),[runtime?.sessions,runtime?.archived,rows]);
  const current = runtime?.current?.id;
  const hasRuntime = !!runtime;
  useEffect(() => {
    if (!hasRuntime) return;
    const sync = () => { void syncRemote(); };
    sync();
    window.addEventListener('online', sync);
    return () => window.removeEventListener('online', sync);
  }, [hasRuntime]);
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
    backupText() {
      return JSON.stringify({format:backupFormat,rows:latest.current});
    },
    exportRows() {
      const body=JSON.stringify({format:backupFormat,rows:latest.current});
      const url=URL.createObjectURL(new Blob([body],{type:'application/json'}));
      const link=document.createElement('a');
      link.href=url;
      link.download='dsh-organization-'+new Date().toISOString().slice(0,10)+'.json';
      try { link.click(); } finally { window.setTimeout(()=>URL.revokeObjectURL(url),30000); }
    },
    async importRows(backup:Library) {
      await syncRemote();
      if (!remoteState.current || pendingChanges.current.length) throw Error(t('storageError'));
      const merged=await requestLibrary('POST',{action:'import',rows:backup});
      reconcile(merged);
    },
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
    async purge(id:string) {
      const session = runtimeRef.current?.archived.find(row => row.id === id);
      if (!session || session.running || !latest.current[id]?.deleted) throw Error(t('activeHint'));
      await syncRemote();
      if (!remoteState.current || pendingChanges.current.length) throw Error(t('storageError'));
      const archived = runtimeRef.current?.archived.find(row=>row.id===id);
      if (!archived || archived.running || !latest.current[id]?.deleted) throw Error(t('activeHint'));
      reconcile(await requestLibrary('POST', {action:'purge', id, confirm:true}));
    },
    async restore(id:string) {
      if (!runtime) throw Error(t('unavailable'));
      await runtime.restore(id);
      save(id,{deleted:false});
    },
  };
}
export type SessionLibrary = ReturnType<typeof useLibrary>;
