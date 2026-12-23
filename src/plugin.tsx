import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentType } from 'react';
import { Desktop, useDesktopState } from './App';
import { ClaudeMark } from './components/Controls';
import { en, zh, type Translate } from './locale';
import { readPrefs } from './desktop';
import { activityOf, withStream, type EventWindow } from './activity';
import { createSettledThoughtsSelector, partialThought, type ChatView } from './thought';
import { useBackground } from './background';
import { useChanges } from './changes';
import { createEditor } from './editor';
import { useUsage } from './usage';
import { type TabManager, type Terminals } from './connection';
import { createEmbedded } from './embedded';
import { createTestRunner } from './testRunner';
import { createManagement } from './manage';
import { createModelSettings } from './modelSettings';
import { createSkills } from './skills';
import { createConsoleService } from './console';
import { abortable, checkFiles, uploadBatch, watchdog, type UploadService } from './media';
import { call, observable, projection, read, service, withSession } from './compat';
import { commandFor, requestOf } from './requests';
import { messagesOf, phaseOf, send, unwrap, type Catalog, type Directory, type Permission, type Preset, type Result, type Runtime,
  type Session, type SessionFace, type Snapshot, type Submission, type ImageRef, type ImageLimits, type Workspace } from './session';

const ns = 'dsh-external.claude-code';
type Selector<T> = <V>(select: (state: T) => V) => V;
interface SlotProps {
  useSessions: Selector<{ ids: string[]; byId: Record<string, Session> }>;
  usePanelInfo: Selector<{activePanelId: string | null}>;
  useWorkspaces: Selector<{ items: Workspace[]; archivedSessionIds: string[]; pinnedSessionIds: string[] }>;
  useSessionStatus: Selector<ReadonlyMap<string, {completionUnread: boolean; running?: boolean}>>;
  useSessionAccess(id: string, action: string): boolean;
  useRemoteAccess(action: string): boolean;
}
interface Binding { sessionId: string; session: SessionFace; eventSource?:Snapshot<EventWindow> }
interface AccountSnapshot {
  view?: { status: string };
  details?: {profile?: {status: string; value?: {name?: string}}};
}
interface Context {
  inject?(names: string[], callback: (scope: unknown) => unknown): unknown;
  slots: {
    inject(name: string, callback: () => () => void): void;
    register(options: { name: string; id: string; order: number }, component: ComponentType<SlotProps>): () => void;
  };
  locale: Snapshot<{ active: string; revision: number }> & {
    register(ns: string, language: string, dict: typeof en): () => void;
    bind(ns: string): Translate;
  };
  effect(run: () => () => void): void;
  on(name: string, callback: () => void): () => void;
  sessions: {
    list?: Snapshot<{ids: string[]; byId: Record<string, Session>}>;
    binding(id: string): Binding | undefined;
    fork?(options:{sessionId:string;atSeq:number;increaseTitle:boolean}):Promise<string>;
    create(options: { workspaceId?: string; agentPreset?: string; sessionId?:string }): Promise<string>;
    using<T>(id: string, options: {source: string; facets: {conversation: true}; signal?:AbortSignal}, run: (ref:{binding: Binding}) => Promise<T>): Promise<T>;
  };
  uiSession: { pendingInteractions: Snapshot<ReadonlyMap<string, unknown>>; adapter: {current: Snapshot<{key?: string}>} };
  uiConversation: {
    binding(binding: Binding): {target(name: 'chat'): Snapshot<ChatView | undefined>};
    imageUrl(sessionId:string,ref:ImageRef):Promise<string>;
    peekImageUrl(sessionId:string,ref:ImageRef):string|undefined;
  };
  uiWorkspace: {
    openSession(id: string): void; pickDirectory(): Promise<string | null>;
    pinSession(id:string):Promise<void>; unpinSession(id:string):Promise<void>;
    archiveSession(id:string):Promise<void>; unarchiveSession(id:string):Promise<void>;
    forkSession(id:string):Promise<string>;
  };
  get(key: 'uiSession.sessionStatus'): {mark(id:string,unread:boolean):Promise<void>} | undefined;
  workspaces: {create(input: {path: string}): Promise<Workspace>};
  layout: { selectPanel(id: string | null): void };
  get(key: 'modelDirectories'): { directoryFor(id: string): Directory } | undefined;
  get(key: 'remote.models'): {catalog(): Promise<Result<{default: Catalog['current']; groups: Catalog['groups']}>>} | undefined;
  get(key: 'conversation'): { blocks?: { storeFor(id: string): Snapshot<{ reason: string } | undefined> } } | undefined;
  get(key: 'remote.permissionPresets'): {
    catalog(): Promise<Result<{ options: Permission[]; defaultPreset?:string }>>;
    set(request:{sessionId:string;preset:string}):Promise<Result<{currentValue:string}>>;
  } | undefined;
  get(key: 'remote.agentPresets'): { list(): Promise<Result<{presets: Preset[]}>> } | undefined;
  get(key: 'sidebarRight'): TabManager | undefined;
  get(key: 'webTerminals'): Terminals | undefined;
  get(key: 'accountUi'): {getSnapshot(): AccountSnapshot; clientMetadata(locale: string): unknown} | undefined;
  get(key: 'accountSignIn'): {open(): void} | undefined;
  get(key: 'remote.account'): {hasRunningAccountTasks(): Promise<Result<boolean>>; signOut(meta: unknown): Promise<Result<void>>} | undefined;
  get(key: 'fileUpload'): UploadService | undefined;
  get(key: 'remote.web'): {listProviders():Promise<Result<{search:{id:string;title?:string}[]}>>} | undefined;
  get(key: 'fileDrag'): {read(data:DataTransfer):File|undefined} | undefined;
}

function useValue<T>(store?: Snapshot<T>, active = true) {
  const subscribe = useCallback((fn: () => void) => active && store ? store.subscribe(fn) : () => {}, [store,active]);
  // Another service may still notify the host while this surface is hidden.
  // Preserve its last displayed snapshot without reading a disabled feed.
  const snapshot = useMemo(()=>{
    let last:T|undefined;
    return (enabled:boolean)=>enabled ? (last=store?.getSnapshot()) : last;
  },[store]);
  return useSyncExternalStore(subscribe, () => snapshot(active));
}

// The event feed can publish independently of Chat. Avoid expanding the
// whole history on each streaming delta. A revision gap forces a fresh read.
function useDurableEvents(source?:Snapshot<EventWindow>, active = true) {
  const store=useMemo(()=>{
    if(!source) return;
    let seen:EventWindow|undefined, durable:EventWindow|undefined;
    return {
      subscribe:(fn:()=>void)=>source.subscribe?.(fn) ?? (()=>{}),
      getSnapshot() {
        const next=call(()=>source.getSnapshot());
        if(next===seen) return durable;
        const transient=seen?.revision!==undefined && next?.revision===seen.revision+1
          && next.hasMore===seen.hasMore && next.change?.kind==='append'
          && next.change.entries?.every(entry=>entry.type==='transient');
        seen=next;
        if(!transient) durable=next;
        return durable;
      },
    };
  },[source]);
  return useValue(store, active);
}

type OptionalServiceName = 'sessions' | 'uiSession' | 'uiConversation' | 'uiWorkspace' | 'workspaces' | 'layout';
type OptionalService<K extends OptionalServiceName> = Context[K];
type WorkspacesService = {list?: Snapshot<unknown>; create?: (input: {path: string}) => Promise<Workspace>};
type LayoutService = Context['layout'] & {panelInfo?: Snapshot<{activePanelId: string | null}>};
function optional<K extends OptionalServiceName>(ctx: Context, name: K): OptionalService<K> | undefined {
  return service<OptionalService<K>>(ctx, name);
}

const OPTIONAL_SERVICES: readonly OptionalServiceName[] = ['sessions', 'uiSession', 'uiConversation', 'uiWorkspace', 'workspaces', 'layout'];
/** DSH services can register after this plugin; re-render once each optional service arrives. */
function useOptionalServices(ctx: Context) {
  const [, bump] = useState(0);
  useEffect(() => {
    const handles: {dispose?: () => void}[] = [];
    for (const name of OPTIONAL_SERVICES) {
      if (optional(ctx, name) !== undefined || typeof ctx.inject !== 'function') continue;
      try {
        const handle = ctx.inject([name], () => { bump(value => value + 1); });
        if (handle && typeof handle === 'object' && 'dispose' in handle) handles.push(handle as {dispose?: () => void});
        else if (typeof handle === 'function') handles.push({dispose: handle as unknown as () => void});
      } catch { /* Cordis without inject: render with whatever is available now. */ }
    }
    return () => { for (const handle of handles) { try { handle.dispose?.(); } catch { /* disposed */ } } };
  }, [ctx]);
}

const EMPTY_SESSIONS = {ids: [] as string[], byId: {} as Record<string, Session>};
const EMPTY_WORKSPACES = {items: [] as Workspace[], archivedSessionIds: [] as string[], pinnedSessionIds: [] as string[]};
const EMPTY_STATUS = new Map<string, {completionUnread: boolean; running?: boolean}>();

/** Fill any slot standard prop missing in a DSH release with a safe fallback hook. */
function normalizeSlotProps(raw: SlotProps, ctx: Context): SlotProps {
  const sessions = optional(ctx, 'sessions');
  const workspaces = service<WorkspacesService>(ctx, 'workspaces');
  const layout = service<LayoutService>(ctx, 'layout');
  const props = raw as Partial<SlotProps>;
  const useSessions: SlotProps['useSessions'] = typeof props.useSessions === 'function'
    ? (select) => select((call(() => props.useSessions!(state => state)) ?? EMPTY_SESSIONS) as never)
    : (select) => select(useValue(observable(sessions?.list)) ?? EMPTY_SESSIONS as never);
  const useWorkspaces: SlotProps['useWorkspaces'] = typeof props.useWorkspaces === 'function'
    ? (select) => select((call(() => props.useWorkspaces!(state => state)) ?? EMPTY_WORKSPACES) as never)
    : (select) => select(useValue(observable(workspaces?.list)) ?? EMPTY_WORKSPACES as never);
  const useSessionStatus: SlotProps['useSessionStatus'] = typeof props.useSessionStatus === 'function'
    ? (select) => select((call(() => props.useSessionStatus!(state => state)) ?? EMPTY_STATUS) as never)
    : (select) => select(EMPTY_STATUS as never);
  const usePanelInfo: SlotProps['usePanelInfo'] = typeof props.usePanelInfo === 'function'
    ? (select) => select((call(() => props.usePanelInfo!(state => state)) ?? {activePanelId: null}) as never)
    : (select) => select(useValue(observable(layout?.panelInfo)) ?? {activePanelId: null} as never);
  const useSessionAccess: SlotProps['useSessionAccess'] = typeof props.useSessionAccess === 'function'
    ? props.useSessionAccess : () => true;
  const useRemoteAccess: SlotProps['useRemoteAccess'] = typeof props.useRemoteAccess === 'function'
    ? props.useRemoteAccess : () => true;
  return {useSessions, useWorkspaces, useSessionStatus, usePanelInfo, useSessionAccess, useRemoteAccess};
}

// Before a session exists, browse the deployment catalog without creating a blank session.
function draftDirectory(ctx: Context): Directory {
  let state: Catalog = {current:null, groups:[], status:'idle', error:null};
  let loading: Promise<Catalog> | undefined;
  const listeners = new Set<() => void>();
  const publish = (value: Catalog) => {
    state = value;
    listeners.forEach(listener => listener());
    return value;
  };
  return {
    store: {getSnapshot: () => state, subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }},
    load() {
      if (loading) return loading;
      publish({...state,status:'loading'});
      loading = Promise.resolve().then(async () => {
        const models = ctx.get('remote.models');
        if (!models) throw Error('No model catalog');
        const result = unwrap(await models.catalog());
        return publish({groups:result.groups, current:result.default, status:'ready', error:null});
      }).catch(error => publish({...state, status:'error', error:String(error)})).finally(() => { loading = undefined; });
      return loading;
    },
    async select() { throw Error('Model selection requires a session'); },
  };
}

async function prepareWorkflow(sessionId:string, requestId:string, signal:AbortSignal, t:Translate, prompt:string) {
  try {
    const response = await fetch('/api/claude.workflow', {
      method:'POST', mode:'same-origin', credentials:'same-origin', cache:'no-store', redirect:'error',
      signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify({sessionId,requestId,prompt}),
    });
    if (response.ok && (await response.json())?.ok === true) return;
  } catch {
    signal.throwIfAborted();
  }
  throw Error(t('workflowFailed'));
}

async function applyPermission(ctx:Context, sessionId:string, preset:string) {
  const service = ctx.get('remote.permissionPresets');
  const fail = () => Error(ctx.locale.bind(ns)('permissionFailed'));
  if (!service || !sessionId) throw fail();
  const {options} = unwrap(await service.catalog());
  if (!options.some(option=>option.value===preset)) throw fail();
  const reply = unwrap(await service.set({sessionId,preset}));
  if (reply.currentValue !== preset) throw fail();
}

// A new draft gets its own DSH identity only on first submission. Never send
// to a previous conversation just because the user has it open underneath.
export async function submitToDSH(ctx: Context, input: Submission) {
  const t: Translate = input.t ?? (key=>en[key]);
  const guard = watchdog(input.signal,t);
  try {
    guard.signal.throwIfAborted();
    return await abortable(deliver(ctx,input,guard,t),guard.signal);
  } finally { guard.dispose(); }
}

async function deliver(ctx:Context,input:Submission,guard:ReturnType<typeof watchdog>,t:Translate) {
  const {signal,arm}=guard;
  const sessions = optional(ctx, 'sessions');
  if (!sessions?.create) throw Error('Session service unavailable');
  const id = input.id ?? await sessions.create({
    ...(input.workspaceId ? {workspaceId: input.workspaceId} : {}),
    ...(input.preset ? {agentPreset: input.preset} : {}),
    ...(input.reuseId ? {sessionId:input.reuseId} : {}),
  });
  signal.throwIfAborted();
  if (!input.id) input.onCreated?.(id);
  return withSession(sessions, id, {source:'controllerOperation',facets:{conversation:true},signal}, async ({binding}) => {
    signal.throwIfAborted();
    const session = binding.session;
    const state = session.getSnapshot();
    if (state.removed || state.openState !== 'open') throw Error(state.openError?.message ?? 'Session unavailable');
    if (input.files.length) {
      const limits=read<ImageLimits>(projection(session,'imageLimits'));
      const invalid=checkFiles(input.files,limits,t);
      if (invalid) throw Error(invalid);
    }
    if (input.selection) {
      const directory = ctx.get('modelDirectories')?.directoryFor(id);
      if (!directory) throw Error('Model selection unavailable');
      const {current} = await directory.load();
      signal.throwIfAborted();
      const choice = input.selection;
      if (!current || current.provider !== choice.provider || current.model !== choice.model || current.reasoningEffort !== choice.reasoningEffort) {
        unwrap(await directory.select(choice));
      }
    }
    signal.throwIfAborted();
    if (!input.id && input.permission) await applyPermission(ctx,id,input.permission);
    signal.throwIfAborted();
    const blocked = ctx.get('conversation')?.blocks?.storeFor(id).getSnapshot();
    if (blocked) throw Error(blocked.reason);
    const uploader = input.files.length ? ctx.get('fileUpload') : undefined;
    if (input.files.length && !uploader) throw Error(t('uploadFailed'));
    const uploads = uploader ? await uploadBatch(uploader,id,input.files,signal,progress=>{
      arm();input.progress?.(progress);
    },t) : [];
    signal.throwIfAborted();
    arm(true);
    input.progress?.({stage:'sending'});
    await send(session,input.text,uploads,signal,input.workflow
      ? requestId=>prepareWorkflow(id,requestId,signal,t,input.workflowPrompt ?? '') : undefined);
    return id;
  });
}

// Only the slot and locale registries are hard dependencies. Other DSH services
// are resolved conditionally so a renamed/optional service cannot block the shell.
export const inject = ['slots', 'locale'];
export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register(ns, 'en', en));
  ctx.effect(() => ctx.locale.register(ns, 'zh', zh));
  const t = ctx.locale.bind(ns);
  // Keep the switch on the plugin run, so changing sessions does not close
  // the desktop, and unloading never changes DSH's page or layout preferences.
  let enabled = readPrefs().startup;
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
  function show(value: boolean) { enabled = value; listeners.forEach(fn => fn()); }
  const close = () => show(false);
  function Launcher() {
    useValue(ctx.locale);
    return <button type="button" title={t('workspace')} aria-label={t('workspace')}
      style={{display:'inline-flex', alignItems:'center', justifyContent:'center', width:32, height:32,
        border:0, borderRadius:8, background:'transparent', cursor:'pointer'}} onClick={() => {
        optional(ctx, 'layout')?.selectPanel?.(null); show(true);
      }}>
      <ClaudeMark size={19}/></button>;
  }
  function Shell(raw: SlotProps) {
    useOptionalServices(ctx);
    const props = normalizeSlotProps(raw, ctx);
    const visible = useSyncExternalStore(subscribe, () => enabled);
    const panel = props.usePanelInfo(info => info?.activePanelId ?? null);
    const locale = useValue(ctx.locale);
    return <div className="dsh-claude" data-host="true" hidden={!visible || !!panel}
      style={{position:'absolute', inset:'var(--dsh-frame-chrome-top, 0px) 0 0', pointerEvents:visible && !panel ? 'auto' : 'none'}}>
      <Connected hooks={props} ctx={ctx} t={t} language={locale?.active} visible={visible && !panel} close={close} />
    </div>;
  }
  const mount = (name: string, id: string, order: number, component: ComponentType<SlotProps>) => {
    try {
      ctx.slots.inject(name, () => ctx.slots.register({name, id, order}, component));
    } catch (error) {
      try { console.warn(`[claude-code] slot "${name}" is unavailable in this DSH version.`, error); } catch { /* no console */ }
    }
  };
  mount('shell.overlay', 'claude-desktop', -20, Shell);
  mount('conversation.input.left', 'claude-conversation-launcher', 20, Launcher);
  mount('sidebar.footer.action', 'claude-desktop-launcher', 20, Launcher);
}

function onVisibilityChange(notify:()=>void) {
  document.addEventListener('visibilitychange',notify);
  return ()=>document.removeEventListener('visibilitychange',notify);
}
const inForeground=()=>!document.hidden;
function Connected({ hooks, ctx, t, close, language, visible }: {
  hooks: SlotProps; ctx: Context; t: Translate; close(): void; language?: string; visible: boolean;
}) {
  const desktop = useDesktopState();
  const {route, prefs} = desktop;
  const foreground = useSyncExternalStore(onVisibilityChange,inForeground);
  const streaming = visible && foreground;
  const sessionsState = hooks.useSessions(s => s);
  const workspaceState = hooks.useWorkspaces(s => s);
  const byId = sessionsState?.byId ?? EMPTY_SESSIONS.byId;
  const ids = sessionsState?.ids ?? EMPTY_SESSIONS.ids;
  const workspaces = workspaceState?.items ?? EMPTY_WORKSPACES.items;
  const archived = workspaceState?.archivedSessionIds ?? EMPTY_WORKSPACES.archivedSessionIds;
  const pins = workspaceState?.pinnedSessionIds ?? EMPTY_WORKSPACES.pinnedSessionIds;
  const status = hooks.useSessionStatus(s => s) ?? EMPTY_STATUS;
  const sessions = optional(ctx, 'sessions');
  const uiSession = optional(ctx, 'uiSession');
  const uiConversation = optional(ctx, 'uiConversation');
  const workspacesService = service<WorkspacesService>(ctx, 'workspaces');
  const main = useValue(observable<{key?: string}>(uiSession?.adapter?.current));
  const id = main?.key ?? ids.find(key => byId[key]?.retainedBy?.mainView) ?? '';
  const thread = route.page === 'thread' && route.id === id;
  const historyNeeded = thread || route.page === 'artifacts';
  const current = byId[id];
  const binding = id ? call(() => sessions?.binding?.(id)) : undefined;
  const session = binding?.session;
  const canSend = hooks.useSessionAccess(id, 'session/prompt');
  const canStop = hooks.useSessionAccess(id, 'session/cancel');
  const canUpload = hooks.useSessionAccess(id, 'fileUploads/upload');
  const canCreate = hooks.useRemoteAccess('session/create');
  const lifecycle = useValue(session, visible || prefs.notify);
  const source = useMemo(() => {
    if (!historyNeeded || !binding || !uiConversation?.binding) return undefined;
    return call(() => uiConversation.binding(binding).target('chat'));
  }, [binding, uiConversation, historyNeeded]);
  const chatSnapshot = useValue(source, streaming);
  const chat = chatSnapshot?.legacy;
  const events = useDurableEvents(thread ? binding?.eventSource : undefined, streaming);
  const changes = useChanges(id,events,streaming && thread);
  const background = useBackground(ctx,id,session,visible && thread,close);
  const editor = useMemo(()=>id && session ? createEditor(ctx,id,close) : undefined,[ctx,id,session]);
  const permission = useValue(projection<{currentValue?: string}>(session, 'permissions'))?.currentValue;
  const counters = useMemo(() => thread ? {
    stats: projection(session, 'sessionStats'), usage: projection(session, 'tokenUsage'),
    pressure: projection(session, 'contextPressure'), selection: projection(session, 'modelSelection'),
  } : {}, [session,thread]);
  const stats = useValue(counters.stats, streaming);
  const tokenUsage = useValue(counters.usage, streaming);
  const contextPressure = useValue(counters.pressure, streaming);
  const modelSelection = useValue(counters.selection, streaming);
  const limits = useValue(projection<ImageLimits>(session, 'imageLimits'));
  const imageUrl = useCallback(async (ref:ImageRef) => {
    const api = optional(ctx, 'uiConversation');
    if (api?.imageUrl) return api.imageUrl(id, ref);
    return api?.peekImageUrl?.(id, ref) ?? '';
  }, [ctx,id]);
  const peekImageUrl = useCallback((ref:ImageRef)=>optional(ctx, 'uiConversation')?.peekImageUrl?.(id,ref),[ctx,id]);
  const registry = observable<ReadonlyMap<string,unknown>>(uiSession?.pendingInteractions);
  const requests = useValue(registry);
  const pending = !!requests?.has?.(id);
  const carrier = requests?.get?.(id);
  const request = useMemo(()=>call(()=>requestOf(carrier,id)),[carrier,id]);
  const interaction = useMemo(()=>{
    if(!visible || !request || !session || !registry || lifecycle?.removed)return;
    return { request, command:request.kind==='approval' ? commandFor(chatSnapshot,request.callId) : undefined,
      current:()=> {
        const ui=optional(ctx,'uiSession');
        const active=ui?.adapter?.current?.getSnapshot()?.key;
        return (!active || active===id) && ui?.pendingInteractions?.getSnapshot().get(id)===request
          && optional(ctx,'sessions')?.binding(id)?.session===session && !session.getSnapshot().removed;
      } };
  },[visible,request,session,registry,lifecycle?.removed,ctx,id,chatSnapshot]);
  type QuestionList = {active?:{callId:string;questions?:{question:string}[]}[]};
  const questionList = useValue(thread ? projection<QuestionList>(session,'userQuestions') : undefined, visible);
  const reopenQuestions = useMemo(()=>{
    if(pending || !questionList?.active?.length)return;
    const panels=service<{reveal(id:string,callId:string):boolean}>(ctx,'userQuestionPanels');
    if(!panels?.reveal)return;
    return questionList.active.map(({callId,questions})=>({callId,title:questions?.[0]?.question || t('pending'),
      reveal:()=>panels.reveal(id,callId)}));
  },[pending,questionList,ctx,id,t]);
  const blockStore = useMemo(() => id ? ctx.get('conversation')?.blocks?.storeFor(id) : undefined, [ctx, id]);
  const blocked = useValue(blockStore)?.reason;
  const phase=pending || blocked || lifecycle?.removed ? undefined : phaseOf(chat,lifecycle);
  const directory = useMemo(() => {
    if (!session) return draftDirectory(ctx);
    try { return ctx.get('modelDirectories')?.directoryFor(id); } catch { return undefined; }
  }, [ctx, session, id]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [defaultPermission, setDefaultPermission] = useState<string>();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [, refresh] = useState(0);
  useEffect(() => {
    if (typeof ctx.on !== 'function') return;
    return ctx.on('account-ui/change', () => refresh(value => value + 1));
  }, [ctx]);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const catalog = ctx.get('remote.permissionPresets');
      if (catalog) {
        const result = await catalog.catalog();
        if (active && result.ok) { setPermissions(result.value.options); setDefaultPermission(result.value.defaultPreset); }
      }
    };
    const roster = async () => {
      const presetsService = ctx.get('remote.agentPresets');
      if (presetsService) { const result = await presetsService.list(); if (active && result.ok) setPresets(result.value.presets.filter(p => !p.broken)); }
    };
    if (visible) { void load().catch(() => {}); void roster().catch(() => {}); }
    return () => { active = false; };
  }, [ctx, visible, permission]);
  const readThoughts = useMemo(createSettledThoughtsSelector,[id]);
  // DSH publishes a stable visible order and finalized list on text deltas.
  // Without that visibility index, recheck the node store on every publication.
  const visibility = chatSnapshot?.order ?? chatSnapshot;
  const thoughts = useMemo(()=>readThoughts(thread ? chatSnapshot : undefined),[thread,readThoughts,visibility,chatSnapshot?.nodes,chat?.nodes]);
  const nodes=chat?.nodes;
  const pendingSubmissions=lifecycle?.pendingSubmissions;
  // Activities already own the displayed history. Avoid retaining an additional
  // tool-message array or concatenating all settled messages on every delta.
  const history = useMemo(()=>{
    const settled={nodes:thread ? nodes??[] : [],runningCalls:[],partial:null};
    const rows=messagesOf(settled,[],prefs.instructions);
    return {count:rows.length,feed:activityOf(settled,rows,current?.cwd,thoughts)};
  },[thread,id,nodes,current?.cwd,thoughts,prefs.instructions]);
  const readConversation = useCallback(()=>messagesOf(
    {nodes:nodes??[],runningCalls:[],partial:null},pendingSubmissions??[],prefs.instructions,
  ),[nodes,pendingSubmissions,prefs.instructions]);
  const tail=useMemo(()=>messagesOf({nodes:[],runningCalls:[],partial:chat?.partial??null},lifecycle?.pendingSubmissions??[]),[chat?.partial,lifecycle?.pendingSubmissions]);
  const hasMessages=!!(history.count || tail.length);
  const activity=useMemo(()=>{
    // Preparing tool arguments may grow in place between Chat publications.
    const calls=phase ? chat?.runningCalls??[] : [];
    return withStream(history.feed,tail,calls,current?.cwd,partialThought(chatSnapshot,phase==='progressThinking'));
  },[history,tail,chatSnapshot,phase,current?.cwd]);
  const catalog = useValue(directory?.store);
  const usage = useUsage({chat,chatSnapshot,catalog,stats,tokenUsage,contextPressure,modelSelection,
    eventWindow:events,hasMore:lifecycle?.hasMore});
  const web = ctx.get('remote.web');
  const library = useMemo(() => {
    const hidden = new Set(archived), pinned = new Set(pins);
    const rows = ids.map(key => byId[key]).filter(s => s && !s.blank && s.origin !== 'subagent' && s.origin !== 'side')
      .map(s => ({...s,pinned:pinned.has(s.id),unread:status.get(s.id)?.completionUnread ?? false,running:status.get(s.id)?.running ?? s.running}))
      .sort((a,b) => Number(b.pinned)-Number(a.pinned) || b.updatedAt-a.updatedAt);
    return {sessions:rows.filter(s => !hidden.has(s.id)), archived:rows.filter(s => hidden.has(s.id))};
  }, [ids, byId, archived, pins, status]);
  const ui = ctx.get('accountUi');
  const account = ui?.getSnapshot();
  const login = ctx.get('accountSignIn');
  const auth = ctx.get('remote.account');
  // Own services keep terminal, browser, plugin, schedule and skill work inside this window.
  const embedded = useMemo(() => createEmbedded(ctx, id, (owner,sessionId,terminals,current) =>
    createTestRunner(owner,sessionId,terminals,current,() => projection<{currentValue?:string}>(session,'permissions')?.getSnapshot()?.currentValue)
  ), [ctx, id, session]);
  const management = useMemo(() => createManagement(ctx), [ctx]);
  const modelSettings = useMemo(() => createModelSettings(ctx), [ctx]);
  const skills = useMemo(() => createSkills(ctx, id), [ctx, id]);
  const consoleService = useMemo(() => createConsoleService(), []);
  const runtime: Runtime = {
    session, current, ...library, workspaces, readConversation, hasMessages, lifecycle, directory, permission, permissions, presets,
    phase,
    activity,changes,editor,background,usage,
    searchProviders:web ? async()=>unwrap(await web.listProviders()).search.map(s=>s.title||s.id) : undefined,
    imageUrl,peekImageUrl,limits,readDrag:transfer=>ctx.get('fileDrag')?.read(transfer),
    defaultPermission,
    async setPermission(value) {
      if (!session || optional(ctx, 'sessions')?.binding(id)?.session !== session || session.getSnapshot().removed) throw Error(t('missing'));
      await applyPermission(ctx,id,value);
    },
    pin:(id,value) => {
      const workspace = optional(ctx, 'uiWorkspace');
      if (!workspace) return Promise.reject(Error(t('unavailable')));
      return value ? workspace.pinSession(id) : workspace.unpinSession(id);
    },
    async mark(id,value) {
      const statusService = ctx.get('uiSession.sessionStatus');
      if (!statusService) throw Error(t('unavailable'));
      await statusService.mark(id,value);
    },
    rename:(id,title) => withSession(sessions,id,{source:'controllerOperation',facets:{conversation:true}},async ({binding}) => {
      unwrap(await binding.session.rename(title));
    }),
    fork:id => {
      const workspace = optional(ctx, 'uiWorkspace');
      if (!workspace) return Promise.reject(Error(t('unavailable')));
      return workspace.forkSession(id);
    },
    forkAt:sessions?.fork ? (sessionId,atSeq)=>sessions.fork!({sessionId,atSeq,increaseTitle:true}) : undefined,
    archive:id => {
      const workspace = optional(ctx, 'uiWorkspace');
      if (!workspace) return Promise.reject(Error(t('unavailable')));
      return workspace.archiveSession(id);
    },
    restore:id => {
      const workspace = optional(ctx, 'uiWorkspace');
      if (!workspace) return Promise.reject(Error(t('unavailable')));
      return workspace.unarchiveSession(id);
    },
    canSend, canStop, canCreate, canUpload, pending, interaction, reopenQuestions, blocked, close,
    account: {
      signedIn: account?.view?.status === 'credential-stored',
      name: account?.details?.profile?.value?.name,
      signIn: login ? () => { close(); login.open(); } : undefined,
      signOut: auth && ui ? async () => {
        if (unwrap(await auth.hasRunningAccountTasks())) throw Error(t('accountBusy'));
        unwrap(await auth.signOut(ui.clientMetadata(ctx.locale.getSnapshot().active)));
      } : undefined,
    },
    submit: request => submitToDSH(ctx, request),
    embedded, management, modelSettings, skills, console: consoleService,
    open: sessionId => optional(ctx, 'uiWorkspace')?.openSession(sessionId),
    async addProject() {
      const workspace = optional(ctx, 'uiWorkspace');
      if (!workspace) return undefined;
      const path = await workspace.pickDirectory();
      if (!path) return undefined;
      if (!workspacesService?.create) throw Error(t('unavailable'));
      return await workspacesService.create({path});
    },
  };
  return <Desktop desktop={desktop} runtime={runtime} t={t} language={language} visible={visible} foreground={foreground}/>;
}
