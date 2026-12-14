import type { Snapshot } from './session';
import type { Translate } from './locale';

export type Destination = {kind:'ssh'|'rdp'; host:string; port:number; user?:string};
type Tab = {id:string;kind:string;contentId:string};
export type TabManager = {
  openTab(kind:string, options?:{params:{shellPath:string}}):void;
  tabsIn(id:string):readonly Tab[];
};
type Shell = {path:string};
type TerminalState = {phase:string;writable:boolean;error?:string;info?:{id:string;origin:string;control:string;state:string;shell:Shell}};
export type Terminals = {
  launchShells(id:string, signal:AbortSignal):Promise<{shells:Shell[];selectedShell?:string}>;
  view(sessionId:string, tabId:string, contentId:string, terminalId?:undefined, shellPath?:string):{
    id:string; state:Snapshot<TerminalState>; write(data:string,typed?:boolean):void;
  };
};

// Only a host or an OpenSSH alias belongs here. Never accept a URL, options,
// shell syntax, a credential string or an arbitrary terminal command.
export function validDestination(target:Destination) {
  const {kind,host,port,user} = target;
  if (kind!=='ssh' && kind!=='rdp') return false;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || host.length > 253) return false;
  if (user && (kind!=='ssh' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(user))) return false;
  if (host.includes(':')) {
    if (!/^[0-9a-fA-F:]+$/.test(host)) return false;
    try { return !!new URL(`https://[${host}]/`).hostname; } catch {return false;}
  }
  if (/^[0-9.]+$/.test(host)) return host.split('.').length===4 && host.split('.').every(n=>/^\d{1,3}$/.test(n) && Number(n)<=255);
  return host.split('.').every(part=>/^[a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?$/.test(part));
}
export function address(target:Destination) {
  if (!validDestination(target)) throw Error('Invalid destination');
  return `${target.host.includes(':') ? `[${target.host}]` : target.host}:${target.port}`;
}
export function connectionLine(target:Destination) {
  if (!validDestination(target)) throw Error('Invalid destination');
  if (target.kind==='rdp') return `mstsc.exe /v:${address(target)} /prompt`;
  return `ssh -p ${target.port} ${target.user ? target.user+'@' : ''}${target.host}`;
}
export function desktopFile(target:Destination) {
  if (target.kind!=='rdp') throw Error('Not an RDP target');
  return [`full address:s:${address(target)}`,'prompt for credentials:i:1','authentication level:i:2','enablecredsspsupport:i:1',
    'redirectclipboard:i:0','redirectprinters:i:0','redirectdrives:i:0','drivestoredirect:s:',''].join('\r\n');
}

// A user gesture creates a dedicated tab. Never send input to a pre-existing
// terminal or an agent-controlled tab. No command is replayed after a timeout.
export async function openConnection(tabs:TabManager, terminals:Terminals, id:string, isCurrent:()=>boolean,
  destination:Destination, signal:AbortSignal, t:Translate) {
  if (!validDestination(destination)) throw Error(t('badAddress'));
  const {shells,selectedShell} = await terminals.launchShells(id,signal);
  const shell = shells.find(s=>s.path===selectedShell && /(?:^|[\\/])(?:pwsh|powershell|cmd)\.exe$/i.test(s.path))
    ?? shells.find(s=>/(?:^|[\\/])(?:pwsh|powershell|cmd)\.exe$/i.test(s.path));
  if (!shell) throw Error(t('noTerminal'));
  signal.throwIfAborted();
  if (!isCurrent()) throw Error(t('missing'));
  const previous = new Set(tabs.tabsIn(id).map(tab=>tab.id));
  tabs.openTab('terminal',{params:{shellPath:shell.path}});
  const created = tabs.tabsIn(id).filter(tab=>tab.kind==='terminal' && !previous.has(tab.id));
  if (created.length!==1) throw Error(t('noTerminal'));
  const tab = created[0];
  const view = terminals.view(id,tab.id,tab.contentId,undefined,shell.path);
  await new Promise<void>((resolve,reject)=>{
    let off=()=>{};
    let done=false;
    function finish(error?:Error) {
      if (done) return;
      done=true;
      off(); signal.removeEventListener('abort',cancel);
      if (error) reject(error); else resolve();
    }
    const cancel=()=>finish(new Error(t('cancelled')));
    function inspect() {
      if (signal.aborted || !isCurrent()) return cancel();
      const state=view.state.getSnapshot();
      if (['failed','closing','closed','disconnected'].includes(state.phase)) return finish(Error(state.error || t('noTerminal')));
      if (!state.writable || state.phase!=='connected') return;
      const info=state.info;
      if (!info || info.id!==view.id || info.control!=='user' || info.origin!=='user' || info.state!=='running' ||
          info.shell.path!==shell!.path || !tabs.tabsIn(id).some(s=>s.id===tab.id && s.contentId===tab.contentId)) return finish(Error(t('noTerminal')));
      finish();
    }
    signal.addEventListener('abort',cancel,{once:true});
    off=view.state.subscribe(inspect);
    inspect();
  });
  signal.throwIfAborted();
  if (!isCurrent() || !view.state.getSnapshot().writable) throw Error(t('noTerminal'));
  view.write(connectionLine(destination)+'\r');
}
