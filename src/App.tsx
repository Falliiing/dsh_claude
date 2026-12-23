import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { en, type Translate } from './locale';
import { useLibrary } from './library';
import { SurfaceActive } from './clock';
import { translator } from './languages';
import { LanguageDialog } from './components/LanguageDialog';
import type { Mode, Runtime, Session } from './session';
import { draftKey, initialNav, isLocalDbPage, navigate, readPrefs, storePrefs, switchDestination, validatePrefs, withoutSession, type LocalDbPage, type Prefs, type Route, type Section } from './desktop';
import { Dialog, IconButton } from './components/Controls';
import { UploadSimpleIcon, XIcon } from '@phosphor-icons/react';
import { useFileIntake } from './useFileIntake';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { SessionActions } from './components/SessionRow';
import { Search, TextEditor, Collection } from './components/Overlays';
import { Settings } from './components/Settings';
import { Workspace } from './components/Workspace';
import { emptyDraft, type Draft, type DraftChange } from './components/Composer';
import tokens from './styles/tokens.css?inline';
import layout from './styles/app.css?inline';
import workspace from './styles/workspace.css?inline';
import popups from './styles/popups.css?inline';
import settingsStyles from './styles/settings.css?inline';
import modelStyles from './styles/model-settings.css?inline';

import interactions from './styles/interactions.css?inline';
import conversation from './styles/conversation.css?inline';
import media from './styles/media.css?inline';
import { InspectorPanel } from './components/InspectorPanel';
import { FileEditor } from './components/FileEditor';
import { Embedded } from './components/Embedded';
import { Management } from './components/Management';
import { ConsoleEnv } from './components/ConsoleEnv';
import { Skills } from './components/Skills';
import { LocalDbPane } from './components/LocalDb';
import type { EmbeddedTarget } from './embedded';
import type { Inspector, PanelTarget } from './activity';
import inspectorStyles from './styles/inspector.css?inline';
import editorStyles from './styles/editor.css?inline';
import backgroundStyles from './styles/background.css?inline';
import usageStyles from './styles/usage.css?inline';
import embeddedStyles from './styles/embedded.css?inline';
import managementStyles from './styles/management.css?inline';
import consoleStyles from './styles/console.css?inline';
import skillsStyles from './styles/skills.css?inline';
import pickerStyles from './styles/pickers.css?inline';
import motion from './styles/motion.css?inline';
import requests from './styles/requests.css?inline';
const styles = `@scope (.dsh-claude) {${[tokens,layout,workspace,popups,settingsStyles,modelStyles,interactions,conversation,media,editorStyles,backgroundStyles,usageStyles,inspectorStyles,embeddedStyles,managementStyles,consoleStyles,skillsStyles,requests,motion,pickerStyles].join('\n')}}`;
function subscribePanel(notify:()=>void) {
  const query=window.matchMedia('(max-width: 1080px)');
  query.addEventListener('change',notify);
  return ()=>query.removeEventListener('change',notify);
}
const smallScreen = '(max-width: 767px)';
function listenSize(callback: () => void) {
  const media = window.matchMedia(smallScreen);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}
const projectKey = 'dsh.claude.desktop.last-project';
const initialProject = () => { try { return localStorage.getItem(projectKey) ?? ''; } catch { return ''; } };
const fallback: Translate = key => en[key];
// The host uses the same route as the view to acquire only the data on screen.
export function useDesktopState() {
  const [prefs, setPrefs] = useState(readPrefs);
  const [navigation, setNav] = useState(() => initialNav(prefs.defaultMode === 'code' ? 'code' : 'chat'));
  return {prefs,setPrefs,navigation,setNav,route:navigation.routes[navigation.cursor]};
}

export default function App() {
  const desktop = useDesktopState();
  return <Desktop desktop={desktop}/>;
}

export function Desktop({ desktop, runtime, t: hostText = fallback, language = 'en', visible = true, foreground = true }: {
  desktop: ReturnType<typeof useDesktopState>; runtime?: Runtime; t?: Translate; language?: string; visible?: boolean; foreground?: boolean;
}) {
  const {prefs, setPrefs, navigation, setNav, route} = desktop;
  const lang = prefs.language === 'auto' ? language : prefs.language;
  const t = useMemo(() => translator(lang,hostText),[lang,hostText]);
  const {mode, page} = route;
  const [collapsed, setCollapsed] = useState(false);
  const [localDbNonce, setLocalDbNonce] = useState(0);
  const [overlay, setOverlay] = useState<'search' | 'settings' | 'instructions' | 'drawer' | 'logout' | 'language' | null>(null);
  const [section, setSection] = useState<Section>('account');
  const [error, setError] = useState('');
  const [lastProject, setLastProject] = useState(initialProject);
  const narrow = useSyncExternalStore(listenSize, () => window.matchMedia(smallScreen).matches);
  const sidebarVisible = !narrow && !collapsed;
  const [panel,setPanel]=useState<PanelTarget>();
  const [embedded,setEmbedded]=useState<EmbeddedTarget>();
  const [editorTarget,setEditorTarget]=useState<{path:string;initialDraft?:string;sessionId?:string}>();
  const documentPath=editorTarget?.path;
  const compactPanel=useSyncExternalStore(subscribePanel,()=>window.matchMedia('(max-width: 1080px)').matches);
  const sessionOpen=page==='thread' && !!route.id && runtime?.current?.id===route.id;
  const inspector=useMemo<Inspector>(()=>({lang,target:panel,open:setPanel,close:()=>setPanel(undefined),edit:(path,initialDraft)=>{
    if(sessionOpen)setEditorTarget({path,initialDraft,sessionId:route.id});
  }}),[lang,panel,sessionOpen,route.id]);
  useEffect(()=>{setPanel(current=>current && !compactPanel ? {tab:current.tab} : undefined);},[route.id,mode]);
  const main = runtime?.current;
  const workspaces = runtime?.workspaces ?? [];
  const currentWorkspace = workspaces.find(w => main && w.sessionIds.includes(main.id));
  const selected = route.project ?? (prefs.autoMemory && lastProject || undefined);
  const project = (page === 'home' && workspaces.find(w => w.workspaceId === selected)) || currentWorkspace || workspaces[0];
  // Bind each new draft to the project it started in, even if the other mode later opens a different session.
  useEffect(() => {
    if (page !== 'home' || !project || route.project) return;
    setNav(state => {
      if (state.routes[state.cursor] !== route) return state;
      const pinned = {...route, project:project.workspaceId};
      const routes = state.routes.slice();
      routes[state.cursor] = pinned;
      return {...state, routes, last:{...state.last,[mode]:pinned}};
    });
  }, [mode, page, project, route]);
  const key = draftKey(route, page === 'thread' ? undefined : project?.workspaceId);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[key] ?? emptyDraft;
  const update = (change: DraftChange) => setDrafts(all => {
    const previous = all[key] ?? emptyDraft;
    const next = typeof change==='function' ? change(previous) : change;
    return {...all, [key]: {...previous, ...next}};
  });
  const transfers = useRef(new Set<AbortController>());
  useEffect(()=>{
    const pending=transfers.current;
    return ()=>{for(const job of pending) job.abort();pending.clear();};
  },[]);
  const prior = useRef({id: main?.id, running: runtime?.lifecycle?.running});
  const title = (prefs.alias.trim() || runtime?.account.name || (runtime?.account.signedIn ? t('signedIn') : t('guest')));
  const sessions = runtime?.sessions ?? [];
  const selectPrefs = (delta: Partial<Prefs>) => {
    const value = validatePrefs({...prefs, ...delta});
    setPrefs(value);
    try {
      storePrefs(value);
      if (!value.autoMemory || !value.remember) localStorage.removeItem(projectKey);
      else if (project) localStorage.setItem(projectKey, project.workspaceId);
    } catch { setError(t('storageError')); }
  };
  function fail(reason: unknown) { setError(reason instanceof Error ? reason.message : t('failed')); }
  function dismiss() { setOverlay(null); }
  function settings(tab: Section = 'account') { setSection(tab); setOverlay('settings'); }
  function search() { setOverlay('search'); }
  function toggle() { if (narrow) setOverlay('drawer'); else setCollapsed(v => !v); }
  function go(next: Route, cursor?: number) {
    setError(''); dismiss();
    if (next.page === 'thread' && next.id && main?.id !== next.id) {
      if (!sessions.some(s => s.id === next.id)) { setError(t('missing')); return; }
      try { runtime?.open(next.id); } catch (e) { fail(e); return; }
    }
    setNav(state => cursor === undefined ? navigate(state, next) : {...state, cursor,
      last: next.page === 'home' || next.page === 'thread' ? {...state.last, [next.mode]: next} : state.last});
  }
  function move(step: number) {
    const cursor = navigation.cursor + step;
    const target = navigation.routes[cursor];
    if (target) go(target, cursor);
  }
  function switchMode(next: Mode) { go(switchDestination(navigation, next)); }
  // A stream publication should not replace the click handler of every sidebar row.
  const navigateTo = useRef(go);
  useLayoutEffect(()=>{navigateTo.current=go;});
  const open=useCallback((row:Session)=>navigateTo.current({mode,page:'thread',id:row.id}),[mode]);
  function start(workspaceId = project?.workspaceId, targetMode: Mode = mode) {
    const dest: Route = {mode:targetMode, page:'home', project:workspaceId};
    if (page === 'home' && targetMode === mode && project?.workspaceId === workspaceId && !draft.sending) update(emptyDraft);
    go(dest);
    if (workspaceId && prefs.autoMemory) {
      setLastProject(workspaceId);
      try { if (prefs.remember) localStorage.setItem(projectKey, workspaceId); } catch { setError(t('storageError')); }
    }
  }
  async function addProject() {
    try {
      if (!runtime) { setError(t('previewHint')); return; }
      const created = await runtime.addProject();
      if (created) start(created.workspaceId, 'code');
    } catch (e) { fail(e); }
  }
  function toolPage(next: 'projects' | 'plugins' | 'schedules' | 'artifacts' | 'skills') { go({ mode, page: next }); }
  function openLocalDb(next: LocalDbPage) {
    if (page === next) setLocalDbNonce(value => value + 1);
    go({ mode, page: next });
  }
  // Terminal, browser, plugin, schedule and skill work stays inside this window.
  function embeddedTarget(target: EmbeddedTarget) { setEmbedded(target); }
  function useSkill(name: string) {
    const destination: Route = page === 'thread' ? route : navigation.last[mode] ?? { mode, page: 'home' };
    const target = draftKey(destination, destination.page === 'thread' ? undefined : project?.workspaceId);
    setDrafts(all => {
      const previous = all[target] ?? emptyDraft;
      return { ...all, [target]: { ...previous, text: previous.text.trim() ? `/${name} ${previous.text}` : `/${name} ` } };
    });
    go(destination);
  }
  function openSession(id: string) {
    if (!runtime) { setError(t('previewHint')); return; }
    try { runtime.open(id); setNav(state => navigate(state, { mode, page: 'thread', id })); } catch (e) { fail(e); }
  }
  const activeRoute = useRef(route);
  activeRoute.current = route;
  function submitted(id: string) {
    // A delayed receipt must not take the user away from another page or draft.
    if (activeRoute.current !== route || page === 'thread') return;
    try { runtime?.open(id); setNav(state => navigate(state, {mode, page:'thread', id})); }
    catch (e) { fail(e); }
  }
  const focusTarget = useRef<HTMLDivElement>(null);
  const intake = useFileIntake({draft,update,t,runtime,visible,thread:page==='thread',content:focusTarget,
    enabled:!overlay && !documentPath && !(panel && compactPanel) && (page==='home' || page==='thread')});
  useEffect(() => {
    if (!visible) { dismiss(); return; }
    if (page === 'home' || page === 'thread') focusTarget.current?.querySelector<HTMLTextAreaElement>('.input-box textarea')?.focus({preventScroll:true});
  }, [route, visible, page]);
  useEffect(() => { if (!narrow && overlay === 'drawer') dismiss(); }, [narrow, overlay]);
  useEffect(() => {
    if (prefs.notify && prior.current.id === main?.id && prior.current.running && runtime?.lifecycle?.running === false &&
        document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(t('finished'), {tag: 'dsh-claude-done'}); } catch { /* unavailable in this browser */ }
    }
    prior.current = {id:main?.id, running:runtime?.lifecycle?.running};
  }, [main?.id, runtime?.lifecycle?.running, prefs.notify, t]);
  const library = useLibrary(runtime,visible,t,(id,trash) => {
    setNav(state=>withoutSession(state,id));
    if (trash) setDrafts(all => Object.fromEntries(Object.entries(all).filter(([key])=>JSON.parse(key)[1] !== id)));
    dismiss();
  },setError);
  const actions = {t, runtime, inspector, title, route, prefs, search, settings, dismiss, open, go, start, toolPage, openLocalDb, embeddedTarget, useSkill, library, report:setError,
    openFork:(id:string)=>{runtime?.open(id);dismiss();setNav(state=>navigate(state,{mode,page:'thread',id}));},
    chooseLanguage:() => setOverlay('language'),
    logout: () => setOverlay('logout'), showHelp: () => go({mode,page:'help'})};
  const sidebar = <Sidebar {...actions}/>;
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const css = useMemo(() => ({'--content-size': `${prefs.fontSize}px`}) as CSSProperties, [prefs.fontSize]);
  return <SurfaceActive.Provider value={visible && foreground}><SessionActions.Provider value={actions}><div {...intake.events} className={`app ${mode} ${sidebarVisible ? 'has-sidebar' : ''}`} data-theme={prefs.theme} data-code-theme={prefs.codeTheme}
    data-font={prefs.fontFamily} data-reduce-motion={prefs.reduceMotion} data-compact={prefs.compact} style={css} lang={lang} data-view={page}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      // Let inputs and modals owned by the embedded LocalDB plugin handle their own keys.
      if ((event.target as Element).closest?.('.ldb-root')) return;
      if (event.key === 'Escape' && overlay) return;
      event.stopPropagation();
      if (overlay || documentPath || (event.target as Element).closest('dialog')) return;
      if (event.key==='Escape' && embedded) {setEmbedded(undefined);return;}
      if (event.key==='Escape' && panel) {inspector.close();return;}
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.altKey && event.key === 'ArrowRight') switchMode('code');
      else if (event.altKey && event.key === 'ArrowLeft') switchMode('chat');
      else if (event.key.toLowerCase() === 'k') search();
      else if (event.key.toLowerCase()==='b' && event.shiftKey) panel?inspector.close():inspector.open({tab:'activity'});
      else if (event.key.toLowerCase() === 'b') toggle();
      else if (event.key.toLowerCase() === 'n') start();
      else if (event.key === ',') settings();
      else return;
      event.preventDefault();
    }}>
    <style>{styles}</style>
    <TitleBar {...actions} visible={sidebarVisible} toggle={toggle} onMode={switchMode} back={navigation.cursor > 0 ? () => move(-1) : undefined}
      forward={navigation.cursor + 1 < navigation.routes.length ? () => move(1) : undefined}/>
    {sidebarVisible && sidebar}
    <div className="content" ref={focusTarget} data-inspecting={!!panel && !compactPanel && (page==='home'||page==='thread')}>
      {runtime?.pending && !sessionOpen && <div className="notice request-notice" role="status">{t('pending')}
        {runtime.interaction && main ? <button className="soft-button" onClick={()=>open(main)}>{lang.startsWith('zh')?'处理请求':'Review request'}</button>
          : <button className="soft-button" onClick={runtime.close}>{t('close')}</button>}</div>}
      {page === 'home' || page === 'thread' ? <Workspace {...actions} project={project} draft={draft} update={update} submitted={submitted}
        addFiles={intake.add} transfers={transfers.current} addProject={addProject} editInstructions={() => setOverlay('instructions')} />
        : page === 'plugins' || page === 'schedules' ? <Management page={page} service={runtime?.management} lang={lang} sessionId={runtime?.current?.id} openSession={openSession}/>
        : page === 'console' ? <ConsoleEnv service={runtime?.console} lang={lang} active={visible}/>
        : page === 'skills' ? <Skills service={runtime?.skills} lang={lang} onUse={useSkill} active={visible}/>
        : isLocalDbPage(page) ? <LocalDbPane key={`${page}:${localDbNonce}`} page={page} active={visible} navigate={next => go({mode, page: next})} t={t}/>
        : <Collection {...actions} addProject={addProject}/>}
      {(page==='home'||page==='thread') && panel && <InspectorPanel inspector={inspector} runtime={sessionOpen?runtime:undefined} t={t} compact={compactPanel} active={visible}
        onTerminal={terminalId => setEmbedded({kind:'terminal', terminalId})} onAgent={openSession}/>}
      {embedded && <div className="embedded-dock"><Embedded service={runtime?.embedded} target={embedded} lang={lang} active={visible} onClose={() => setEmbedded(undefined)}/></div>}
      {editorTarget && <FileEditor editor={sessionOpen && editorTarget.sessionId===route.id?runtime?.editor:undefined}
        path={editorTarget.path} initialDraft={editorTarget.initialDraft} lang={lang} active={visible} onClose={()=>setEditorTarget(undefined)}/>}
      {intake.dragging && <div role="status" className="file-drop"><UploadSimpleIcon size={30}/>{t('dropFiles')}</div>}
      {error && <div className="notice" role="alert">{error}<IconButton icon={XIcon} label={t('closeWindow')} onClick={() => setError('')}/></div>}
    </div>
    {visible && overlay === 'drawer' && narrow && <Dialog label={t('show')} className="drawer" dismiss={dismiss}>{sidebar}</Dialog>}
    {visible && overlay === 'search' && <Search t={t} runtime={runtime} close={dismiss} open={open}/>}
    {visible && overlay === 'settings' && <Settings {...actions} tab={section} setTab={setSection} set={selectPrefs} close={dismiss}
      selection={page==='home'?draft.selection:undefined} sending={draft.sending}
      stageModel={selection=>{
        if(page==='home'){update({selection,error:undefined});return;}
        const next:Route={mode,page:'home',project:project?.workspaceId};
        const to=draftKey(next,project?.workspaceId);
        setDrafts(all=>({...all,[to]:{...all[to]??emptyDraft,selection,error:undefined}}));
        go(next);
      }}/>}
    {visible && overlay === 'language' && <LanguageDialog t={t} language={prefs.language} active={lang} close={dismiss}
      choose={language=>{selectPrefs({language});dismiss();}}/>}
    {visible && overlay === 'instructions' && <TextEditor label={t('instructions')} hint={t('scope')} save={t('save')} value={draft.instructions}
      close={dismiss} t={t} submit={value => update({instructions:value.trim()})}/>}
    {visible && overlay === 'logout' && <Dialog label={t('signOut')} className="modal" dismiss={dismiss}>
      <p className="config-notice">{t('logoutPrompt')}</p>{logoutError && <p role="alert">{logoutError}</p>}
      <div className="modal-actions"><button onClick={dismiss}>{t('cancel')}</button>
        <button className="primary" disabled={signingOut} onClick={async () => {
          if (!runtime?.account.signOut) return;
          setSigningOut(true);
          try { await runtime.account.signOut(); dismiss(); } catch (e) { setLogoutError(e instanceof Error ? e.message : t('failed')); }
          finally { setSigningOut(false); }
        }}>{t('signOut')}</button></div></Dialog>}
  </div></SessionActions.Provider></SurfaceActive.Provider>;
}
