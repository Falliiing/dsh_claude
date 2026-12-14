import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentType } from 'react';
import App from './App';
import { ClaudeMark } from './components/Controls';
import { en, zh, type Translate } from './locale';
import { readPrefs } from './desktop';
import { activityOf, type EventWindow } from './activity';
import { useBackground } from './background';
import { useChanges } from './changes';
import { createEditor } from './editor';
import { useUsage } from './usage';
import { type TabManager, type Terminals } from './connection';
import { createEmbedded } from './embedded';
import { createManagement } from './manage';
import { createSkills } from './skills';
import { abortable, checkFiles, uploadBatch, watchdog, type UploadService } from './media';
import { messagesOf, phaseOf, send, unwrap, type Catalog, type Directory, type Permission, type Preset, type Result, type Runtime,
  type Session, type SessionFace, type Snapshot, type Stats, type Submission, type Transcript, type ImageRef, type ImageLimits, type Workspace } from './session';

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
    binding(id: string): Binding | undefined;
    fork?(options:{sessionId:string;atSeq:number;increaseTitle:boolean}):Promise<string>;
    create(options: { workspaceId?: string; agentPreset?: string; sessionId?:string }): Promise<string>;
    using<T>(id: string, options: {source: string; facets: {conversation: true}; signal?:AbortSignal}, run: (ref:{binding: Binding}) => Promise<T>): Promise<T>;
  };
  uiSession: { pendingInteractions: Snapshot<ReadonlyMap<string, unknown>>; adapter: {current: Snapshot<{key?: string}>} };
  uiConversation: {
    binding(binding: Binding): {target(name: 'chat'): Snapshot<{legacy: Transcript} | undefined>};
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

function useValue<T>(store?: Snapshot<T>) {
  const subscribe = useCallback((fn: () => void) => store?.subscribe(fn) ?? (() => {}), [store]);
  return useSyncExternalStore(subscribe, () => store?.getSnapshot());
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
  const id = input.id ?? await ctx.sessions.create({
    ...(input.workspaceId ? {workspaceId: input.workspaceId} : {}),
    ...(input.preset ? {agentPreset: input.preset} : {}),
    ...(input.reuseId ? {sessionId:input.reuseId} : {}),
  });
  signal.throwIfAborted();
  if (!input.id) input.onCreated?.(id);
  return ctx.sessions.using(id, {source:'controllerOperation',facets:{conversation:true},signal}, async ({binding}) => {
    signal.throwIfAborted();
    const session = binding.session;
    const state = session.getSnapshot();
    if (state.removed || state.openState !== 'open') throw Error(state.openError?.message ?? 'Session unavailable');
    if (input.files.length) {
      const limits=session.projections?.faceOf('imageLimits')?.getSnapshot() as ImageLimits|undefined;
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
    await send(session,input.text,uploads,signal);
    return id;
  });
}

export const inject = ['slots', 'locale', 'sessions', 'uiSession', 'uiWorkspace', 'uiConversation', 'workspaces', 'layout'];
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
  function Launcher() {
    useValue(ctx.locale);
    return <button type="button" title={t('workspace')} aria-label={t('workspace')}
      style={{display:'inline-flex', alignItems:'center', justifyContent:'center', width:32, height:32,
        border:0, borderRadius:8, background:'transparent', cursor:'pointer'}} onClick={() => { ctx.layout.selectPanel(null); show(true); }}>
      <ClaudeMark size={19}/></button>;
  }
  function Shell(props: SlotProps) {
    const visible = useSyncExternalStore(subscribe, () => enabled);
    const panel = props.usePanelInfo(info => info.activePanelId);
    const locale = useValue(ctx.locale);
    return <div className="dsh-claude" data-host="true" hidden={!visible || !!panel}
      style={{position:'absolute', inset:'var(--dsh-frame-chrome-top, 0px) 0 0', pointerEvents:visible && !panel ? 'auto' : 'none'}}>
      <Connected hooks={props} ctx={ctx} t={t} language={locale?.active} visible={visible && !panel} close={() => show(false)} />
    </div>;
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({name: 'shell.overlay', id: 'claude-desktop', order: -20}, Shell));
  for (const name of ['conversation.input.left', 'sidebar.footer.action']) {
    const id = name === 'sidebar.footer.action' ? 'claude-desktop-launcher' : 'claude-conversation-launcher';
    ctx.slots.inject(name, () => ctx.slots.register({name, id, order:20}, Launcher));
  }
}

function Connected({ hooks, ctx, t, close, language, visible }: {
  hooks: SlotProps; ctx: Context; t: Translate; close(): void; language?: string; visible: boolean;
}) {
  const byId = hooks.useSessions(s => s.byId);
  const ids = hooks.useSessions(s => s.ids);
  const workspaces = hooks.useWorkspaces(s => s.items);
  const archived = hooks.useWorkspaces(s => s.archivedSessionIds);
  const pins = hooks.useWorkspaces(s => s.pinnedSessionIds);
  const status = hooks.useSessionStatus(s => s);
  const main = useValue(ctx.uiSession.adapter?.current);
  const id = main?.key ?? ids.find(key => byId[key]?.retainedBy?.mainView) ?? '';
  const current = byId[id];
  const binding = id ? ctx.sessions.binding(id) : undefined;
  const session = binding?.session;
  const canSend = hooks.useSessionAccess(id, 'session/prompt');
  const canStop = hooks.useSessionAccess(id, 'session/cancel');
  const canUpload = hooks.useSessionAccess(id, 'fileUploads/upload');
  const canCreate = hooks.useRemoteAccess('session/create');
  const lifecycle = useValue(session);
  const source = useMemo(() => binding ? ctx.uiConversation.binding(binding).target('chat') : undefined, [binding,ctx]);
  const chatSnapshot = useValue(source);
  const chat = chatSnapshot?.legacy;
  const events = useMemo(()=>binding?.eventSource?.getSnapshot(),[binding,chat?.nodes,chat?.turnEnds,lifecycle?.running,lifecycle?.loadingOlder]);
  const changes = useChanges(id,events,visible);
  const background = useBackground(ctx,id,session,visible,close);
  const editor = useMemo(()=>id && session ? createEditor(ctx,id,close) : undefined,[ctx,id,session]);
  const permission = (useValue(session?.projections.faceOf('permissions')) as {currentValue?: string} | undefined)?.currentValue;
  const stats = useValue(session?.projections.faceOf('sessionStats')) as Stats | undefined;
  const limits = useValue(session?.projections.faceOf('imageLimits')) as ImageLimits | undefined;
  const imageUrl = useCallback((ref:ImageRef)=>ctx.uiConversation.imageUrl(id,ref),[ctx,id]);
  const peekImageUrl = useCallback((ref:ImageRef)=>ctx.uiConversation.peekImageUrl?.(id,ref),[ctx,id]);
  const pending = !!useValue(ctx.uiSession.pendingInteractions)?.has(id);
  const blockStore = useMemo(() => id ? ctx.get('conversation')?.blocks?.storeFor(id) : undefined, [ctx, id]);
  const blocked = useValue(blockStore)?.reason;
  const directory = useMemo(() => {
    if (!session) return draftDirectory(ctx);
    try { return ctx.get('modelDirectories')?.directoryFor(id); } catch { return undefined; }
  }, [ctx, session, id]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [defaultPermission, setDefaultPermission] = useState<string>();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [, refresh] = useState(0);
  useEffect(() => ctx.on('account-ui/change', () => refresh(value => value + 1)), [ctx]);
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
      const service = ctx.get('remote.agentPresets');
      if (service) { const result = await service.list(); if (active && result.ok) setPresets(result.value.presets.filter(p => !p.broken)); }
    };
    if (visible) { void load().catch(() => {}); void roster().catch(() => {}); }
    return () => { active = false; };
  }, [ctx, visible, permission]);
  const history = useMemo(()=>{
    const settled={nodes:chat?.nodes??[],runningCalls:[],partial:null};
    const rows=messagesOf(settled,[]);
    return {rows,feed:activityOf(settled,rows,current?.cwd)};
  },[id,chat?.nodes,current?.cwd]);
  const tail=useMemo(()=>messagesOf({nodes:[],runningCalls:[],partial:chat?.partial??null},lifecycle?.pendingSubmissions??[]),[chat?.partial,lifecycle?.pendingSubmissions]);
  const messages=useMemo(()=>tail.length?history.rows.concat(tail):history.rows,[history,tail]);
  const activity=useMemo(()=>{
    const transient=activityOf({nodes:[],runningCalls:chat?.runningCalls??[],partial:null},tail,current?.cwd);
    return {...history.feed,live:transient.live,entries:tail.length?history.feed.entries.concat(transient.entries):history.feed.entries};
  },[history,tail,chat?.runningCalls,current?.cwd]);
  const usage = useUsage({session,chat,chatSnapshot,directory,stats,binding});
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
  const embedded = useMemo(() => createEmbedded(ctx, id), [ctx, id]);
  const management = useMemo(() => createManagement(ctx), [ctx]);
  const skills = useMemo(() => createSkills(ctx, id), [ctx, id]);
  const runtime: Runtime = {
    session, current, ...library, workspaces, messages, lifecycle, directory, permission, permissions, stats, presets,
    phase:phaseOf(chat,lifecycle),
    activity,changes,editor,background,usage,
    searchProviders:web ? async()=>unwrap(await web.listProviders()).search.map(s=>s.title||s.id) : undefined,
    imageUrl,peekImageUrl,limits,readDrag:transfer=>ctx.get('fileDrag')?.read(transfer),
    defaultPermission,
    async setPermission(value) {
      if (!session || ctx.sessions.binding(id)?.session !== session || session.getSnapshot().removed) throw Error(t('missing'));
      await applyPermission(ctx,id,value);
    },
    pin:(id,value) => value ? ctx.uiWorkspace.pinSession(id) : ctx.uiWorkspace.unpinSession(id),
    async mark(id,value) {
      const service = ctx.get('uiSession.sessionStatus');
      if (!service) throw Error(t('unavailable'));
      await service.mark(id,value);
    },
    rename:(id,title) => ctx.sessions.using(id,{source:'controllerOperation',facets:{conversation:true}},async ({binding}) => {
      unwrap(await binding.session.rename(title));
    }),
    fork:id => ctx.uiWorkspace.forkSession(id),
    forkAt:ctx.sessions.fork ? (sessionId,atSeq)=>ctx.sessions.fork!({sessionId,atSeq,increaseTitle:true}) : undefined,
    archive:id => ctx.uiWorkspace.archiveSession(id),
    restore:id => ctx.uiWorkspace.unarchiveSession(id),
    canSend, canStop, canCreate, canUpload, pending, blocked, runningTools: chat?.runningCalls.map(call => call.name) ?? [], close,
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
    embedded, management, skills,
    open: sessionId => ctx.uiWorkspace.openSession(sessionId),
    async addProject() {
      const path = await ctx.uiWorkspace.pickDirectory();
      return path ? await ctx.workspaces.create({path}) : undefined;
    },
  };
  return <App runtime={runtime} t={t} language={language} visible={visible}/>;
}
