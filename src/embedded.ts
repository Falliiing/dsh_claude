// Narrow, session-scoped faces of the installed terminal controller and Browser bridge.
// No imported host code, shell commands or direct network access.
import type {Destination} from './connection';
import type {createTestRunner,TestRunnerService} from './testRunner';
function service<T>(ctx:unknown,key:string):T|undefined {
  const host=ctx as {get?(name:string):unknown};
  try { const value=host.get?.(key); if(value!==undefined && value!==null) return value as T; } catch { /* optional */ }
  try { return (ctx as Record<string,unknown>)[key] as T|undefined; } catch { return undefined; }
}
export type EmbeddedTarget = {kind:'terminal';terminalId?:string;destination?:Destination} | {kind:'browser';url?:string};
type Release=()=>void;
type Source<T>={getSnapshot():T;subscribe(fn:Release):Release};
type Info={id:string;title?:string;cwd?:string;cols:number;rows:number;state:'running'|'exited'|'failed';origin:'agent'|'user';control:'agent'|'user';shell?:{name:string;path:string};error?:string;exitCode?:number|null};
type Frame={type:'snapshot';screen:string;info:Info}|{type:'output';data:string};
export type TerminalState={
  phase:'idle'|'loading'|'creating'|'connecting'|'connected'|'disconnected'|'closing'|'closed'|'failed';
  writable:boolean;info?:Info;title?:string;error?:string;render?:{revision:number;frame:Frame};
  environment?:{maxCols:number;maxRows:number;scrollback:number};
};
export type TerminalView={
  id:string;state:Source<TerminalState>;mount():Release;write(value:string,typed?:boolean):void;
  resize(cols:number,rows:number):void;acknowledge(revision:number):void;connect():void;refresh():Promise<void>;
};
export type Terminals={
  view(sessionId:string,key:string,contentId:string,terminalId?:string,shellPath?:string):TerminalView;
  launchShells(sessionId:string,signal:AbortSignal):Promise<{shells:{path:string}[];selectedShell?:string}>;
  close(sessionId:string,key:string,contentId:string,terminalId?:string):void;
  recover?(sessionId:string,force?:boolean):Promise<Info[]>;
};
export type GuestBridge={
  acquire(workspace:string):Promise<{lease:string;partition:string}>;
  release(lease:string):Promise<void>;
  onOpenRequested(lease:string,listener:(url:string)=>void):Release;
};
type Workspaces=Source<{phase:string;items:readonly {path:string;sessionIds:readonly string[]}[]}>;
type Host={get?(key:string):unknown;workspaces?:{list?:Workspaces};sessions?:{binding?(id:string):{session?:unknown}|undefined};uiSession?:{adapter?:{current?:Source<{key?:string}>}}};
export type TerminalSeat={model:TerminalView;owned:boolean;terminate():void};
export type PreparedTerminal={seat:TerminalSeat;launch():boolean};
export type EmbeddedService={
  sessionId:string;terminalAvailable:boolean;desktop?:GuestBridge;
  tests?:TestRunnerService;
  terminal(id?:string,fresh?:boolean):TerminalSeat;
  prepare(target:Destination, format:(target:Destination)=>string, signal:AbortSignal):Promise<PreparedTerminal>;
  current():boolean;workspace(signal:AbortSignal):Promise<string>;
};

// Keys belong to this plugin's own screen. Reusing the original DSH tab key
// would mount the same TerminalView twice and detach the other tab on close.
type Seats={byId:Map<string,TerminalSeat>;last?:TerminalSeat};
const panelSeats=new WeakMap<object,Seats>();
const connections=new WeakMap<Destination,{owner:object;sessionId:string;request:PreparedTerminal}>();
export function createEmbedded(context:unknown,sessionId:string,runner?:typeof createTestRunner):EmbeddedService {
  const ctx=context as Host;
  const sessions=service<{binding?(id:string):{session?:unknown}|undefined}>(ctx,'sessions');
  const uiSession=service<{adapter?:{current?:Source<{key?:string}>}}>(ctx,'uiSession');
  const workspaces=service<{list?:Workspaces}>(ctx,'workspaces');
  const session=sessionId?sessions?.binding?.(sessionId)?.session:undefined;
  const owner=session && typeof session==='object'?session:{};
  const terminals=ctx.get?.('webTerminals') as Terminals|undefined;
  const carrier=(globalThis as {dshDesktop?:{protocolVersion?:number;browser?:GuestBridge}}).dshDesktop;
  const desktop=carrier?.protocolVersion===1?carrier.browser:undefined;
  const current=()=>{
    const selected=uiSession?.adapter?.current?.getSnapshot().key;
    return !!sessionId && (!selected||selected===sessionId) && (!sessions?.binding || (!!session && sessions.binding(sessionId)?.session===session));
  };
  function terminal(id?:string,fresh=false,shellPath?:string):TerminalSeat {
    if(!terminals?.view || !current())throw Error('Terminal unavailable for this session');
    if(id!==undefined && (!id || /[\u0000-\u001f]/.test(id)))throw Error('Invalid terminal id');
    const seats:Seats=panelSeats.get(owner)??{byId:new Map()};panelSeats.set(owner,seats);
    const existing=id?seats.byId.get(id):seats.last;
    if(existing && !fresh){
      const state=existing.model.state.getSnapshot();
      if(state.phase!=='closed' && state.phase!=='closing' && state.info?.state!=='exited')return existing;
      seats.byId.delete(existing.model.id);
      if(existing===seats.last)seats.last=undefined;
    }
    const key='claude-terminal-'+crypto.randomUUID();
    const model=terminals.view(sessionId,key,key,id,shellPath);
    if(id && model.id!==id)throw Error('Terminal no longer available');
    const seat:TerminalSeat={model,owned:id===undefined,terminate(){
      if(!seat.owned || !current() || seats.byId.get(model.id)!==seat)return;
      terminals!.close(sessionId,key,key,model.id);
      seats.byId.delete(model.id);if(seats.last===seat)seats.last=undefined;
    }};
    seats.byId.set(model.id,seat);if(!id)seats.last=seat;
    // A restored SSH or background terminal can have been created since the
    // controller last cached the roster. Refresh discovery, never relaunch it.
    if(id && terminals.recover){
      void terminals.recover(sessionId,true).then(()=>{
        if(current() && model.state.getSnapshot().phase==='failed')return model.refresh();
      }).catch(()=>{});
    }
    return seat;
  }
  function prepared(target:Destination) {
    const cached=connections.get(target);
    if(cached && (cached.owner!==owner || cached.sessionId!==sessionId))throw Error('Session changed');
    return cached?.request;
  }
  async function prepare(target:Destination,format:(value:Destination)=>string,signal:AbortSignal) {
    signal.throwIfAborted();
    if(!current() || !terminals?.launchShells)throw Error('Terminal unavailable');
    const known=prepared(target);
    if(known)return known;
    const line=format(target);
    const {shells,selectedShell}=await terminals.launchShells(sessionId,signal);
    signal.throwIfAborted();
    const windows=shells.filter(s=>/(?:^|[\\/])(?:cmd|powershell|pwsh)\.exe$/i.test(s.path));
    const shell=windows.find(s=>s.path===selectedShell) ?? windows[0];
    if(!shell || !current())throw Error('Windows shell unavailable');
    const concurrent=prepared(target);if(concurrent)return concurrent;
    const seat=terminal(undefined,true,shell.path);
    let consumed=false;
    const request={seat,launch(){
      if(consumed)return true;
      signal.throwIfAborted();
      if(!current())throw Error('Session changed');
      const {info,writable,phase}=seat.model.state.getSnapshot();
      if(!writable || phase!=='connected')return false;
      if(!info || info.id!==seat.model.id || info.origin!=='user' || info.control!=='user' || info.state!=='running' || info.shell?.path!==shell.path)throw Error('Terminal ownership changed');
      consumed=true;
      seat.model.write(line+'\r',true);
      return true;
    }};
    connections.set(target,{owner,sessionId,request});
    return request;
  }
  return {sessionId,terminalAvailable:!!sessionId && !!terminals?.view,desktop,terminal,current,prepare,
    tests:terminals && typeof terminals.view==='function' && typeof terminals.launchShells==='function' && typeof terminals.close==='function' && sessionId && session
      ? runner?.(owner,sessionId,terminals,current) : undefined,
    workspace:signal=>workspaceKey(workspaces?.list,sessionId,signal)};
}

export async function workspaceKey(list:Workspaces|undefined,id:string,signal:AbortSignal) {
  signal.throwIfAborted();
  if(!id)throw Error('No session');
  if(!list)return `session:${id}`;
  if(list.getSnapshot().phase!=='ready')await new Promise<void>((resolve,reject)=>{
    const release=list.subscribe(()=>{if(list.getSnapshot().phase==='ready'){clean();resolve();}});
    const cancel=()=>{clean();reject(signal.reason);};
    function clean(){release();signal.removeEventListener('abort',cancel);}
    signal.addEventListener('abort',cancel,{once:true});
  });
  signal.throwIfAborted();
  const path=list.getSnapshot().items.find(item=>item.sessionIds.includes(id))?.path;
  return path?`cwd:${path}`:`session:${id}`;
}

export function browserURL(raw:string,origin=globalThis.location?.origin):string|undefined {
  const input=raw.trim();
  if(!input || input.length>16384 || /[\u0000-\u001f\\]/.test(input))return;
  const candidate=/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(input)?input:'https://'+input;
  try {
    const url=new URL(candidate);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password || (origin && origin!=='null' && url.origin===new URL(origin).origin))return;
    return url.href;
  } catch {return;}
}

export type BrowserView=HTMLElement & {
  loadURL(url:string):Promise<void>; getURL():string;getTitle():string;isLoading():boolean;
  canGoBack():boolean;canGoForward():boolean;goBack():void;goForward():void;reload():void;clearHistory():void;
};
export type BrowserReading={url:string;title:string;back:boolean;next:boolean;loading:boolean};
export type GuestHandle={go(url:string):void;command(name:'goBack'|'goForward'|'reload'):void;dispose():void};
export function attachGuest(service:EmbeddedService,container:HTMLElement,initial:string,notify:(reading:BrowserReading)=>void,failed:()=>void):GuestHandle {
  const bridge=service.desktop;
  const first=browserURL(initial);
  if(!bridge||!first)throw Error('Browser unavailable');
  const lifetime=new AbortController();
  let view:BrowserView|undefined,lease:string|undefined,stop:Release|undefined;
  let ready=false,initializing=true,revision=0,pending:string|undefined=first;
  const signal=lifetime.signal;
  const release=(token:string)=>{void bridge.release(token).catch(()=>{});};
  function dispose(){
    if(signal.aborted)return;
    lifetime.abort();stop?.();view?.remove();view=undefined;
    if(lease)release(lease);lease=undefined;
  }
  function error(){if(!signal.aborted){dispose();failed();}}
  function go(raw:string){
    const url=browserURL(raw);if(!url || signal.aborted)return;
    const attempt=++revision;
    if(!ready || !view){pending=url;return;}
    pending=undefined;
    try{void view.loadURL(url).catch(e=>{if(attempt===revision && e?.code!=='ERR_ABORTED')error();});}catch{error();}
  }
  function observe(){
    if(!view||!ready||signal.aborted)return;
    try{
      const url=browserURL(view.getURL());if(!url)return;
      if(initializing){view.clearHistory();initializing=false;}
      notify({url,title:view.getTitle(),back:view.canGoBack(),next:view.canGoForward(),loading:view.isLoading()});
    }catch{error();}
  }
  async function acquire(){
    const key=await service.workspace(signal);
    if(signal.aborted)return;
    if(!service.current())return error();
    const reservation=await bridge!.acquire(key);
    if(signal.aborted){release(reservation.lease);return;}
    lease=reservation.lease;
    if(!service.current()||!lease||!reservation.partition)return error();
    view=container.ownerDocument.createElement('webview') as BrowserView;
    view.setAttribute('name',lease);view.setAttribute('partition',reservation.partition);
    view.setAttribute('allowpopups','');view.setAttribute('src','about:blank#'+lease);
    stop=bridge!.onOpenRequested(lease,go);
    view.addEventListener('dom-ready',()=>{ready=true;if(pending)go(pending);else observe();},{signal});
    for(const event of ['did-navigate','did-navigate-in-page','page-title-updated','did-stop-loading','did-start-loading'])view.addEventListener(event,observe,{signal});
    view.addEventListener('did-fail-load',event=>{
      const e=event as Event & {isMainFrame:boolean;errorCode:number};if(e.isMainFrame && e.errorCode!==-3)error();
    },{signal});
    for(const event of ['destroyed','render-process-gone'])view.addEventListener(event,error,{signal});
    container.append(view);
  }
  void acquire().catch(error);
  return {go,dispose,command(name){if(ready && view && !signal.aborted){try{revision++;view[name]();}catch{error();}}}};
}

export type Screen={reset():void;resize(cols:number,rows:number):void;write(text:string,callback:Release):void};
export function frameRenderer(model:TerminalView,screen:Screen){
  let revision=-1,live=true;
  return {paint(state:TerminalState){
    const render=state.render;
    if(!live || !render || render.revision<=revision)return;
    revision=render.revision;
    const frame=render.frame;
    if(frame.type==='snapshot'){screen.reset();screen.resize(frame.info.cols,frame.info.rows);}
    screen.write(frame.type==='snapshot'?frame.screen:frame.data,()=>{if(live)model.acknowledge(render.revision);});
  },dispose(){live=false;}};
}
