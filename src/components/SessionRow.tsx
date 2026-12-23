import {createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent} from 'react';
import {DownloadSimpleIcon, UploadSimpleIcon, CopyIcon, ClipboardTextIcon, CaretLeftIcon, CaretRightIcon, ChatCircleIcon, CheckIcon, DotsThreeIcon, PushPinIcon, XIcon} from '@phosphor-icons/react';
import type {DesktopActions} from '../actions';
import {parentFilter,parseBackup} from '../library';
import type {Session} from '../session';
import type {Key} from '../locale';
import {Dialog, IconButton} from './Controls';
import {TextEditor} from './Overlays';

type Location = { anchor: HTMLElement; point?: {x:number;y:number} };
type Choice = { label:string; run:()=>void; hint?:string; divide?:boolean; more?:boolean; checked?:boolean; danger?:boolean; id?:string };
type Panel = 'openIn' | 'moveGroup' | 'moveSection' | 'addProjectLink' | 'nest' | 'environmentEdit';
type Props = Pick<DesktopActions,'t'|'route'|'open'> & {row:Session; wide?:boolean; depth?:number};
export const SessionActions = createContext<DesktopActions|null>(null);

// Only the active row needs the command list and its session-wide lookups.
// Closed rows keep a small button tree while the transcript streams.
export const SessionRow=memo(function SessionRow(props:Props) {
  const {row,wide,depth=0,t,route,open}=props;
  const [location,setLocation] = useState<Location>();
  const [confirm,setConfirm] = useState<'delete'|'rename'|'group'>();
  const [busy,setBusy] = useState(false);
  const [unread,setUnread] = useState(!!row.unread);
  const selected = route.page === 'thread' && route.id === row.id;
  useEffect(()=>setUnread(!!row.unread), [row.unread]);
  function show(anchor:HTMLElement,point?:Location['point']) {
    if (busy || confirm) return;
    anchor.focus({preventScroll:true});
    const rect=anchor.getBoundingClientRect();
    setLocation({anchor,point:point ?? {x:Math.max(8,rect.right-188),y:rect.bottom+3}});
  }
  function context(event:MouseEvent<HTMLDivElement>) {
    if (event.currentTarget.contains((event.target as Element).closest('dialog'))) return;
    event.preventDefault();event.stopPropagation();
    if (location && event.type==='contextmenu') return;
    const anchor=event.currentTarget.querySelector<HTMLButtonElement>('button');
    if(anchor) show(anchor,event.clientX || event.clientY ? {x:event.clientX,y:event.clientY} : undefined);
  }
  return <div className={`session-row ${wide?'history-row':''}`} data-open={!!location}
    onPointerDownCapture={event=>{if(event.button===2 && event.pointerType==='mouse')context(event);}}
    onContextMenuCapture={context} onKeyDownCapture={event=>{
      if (event.currentTarget.contains((event.target as Element).closest('dialog')) || event.nativeEvent.isComposing) return;
      if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) {
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)show(event.target as HTMLElement);
      }
    }}>
    <button type="button" className={wide?'collection-row':'nav-item'} style={{paddingInlineStart:10+Math.min(depth,5)*14}}
      aria-current={selected?'page':undefined} aria-label={row.displayTitle} title={row.displayTitle} aria-keyshortcuts="Shift+F10"
      aria-description={[row.pinned && t('pin'), unread && t('markUnread'), row.running && t('busy')].filter(Boolean).join(' ') || undefined}
      onClick={()=>{setLocation(undefined);setUnread(false);open(row);}}>
      <RowLabel title={row.displayTitle} pinned={!!row.pinned} unread={unread} running={row.running} wide={wide} cwd={row.cwd} t={t}/>
    </button>
    <IconButton icon={DotsThreeIcon} size={19} label={`${t('options')} · ${row.displayTitle}`} className="session-actions" aria-expanded={!!location}
      aria-haspopup="menu" disabled={busy} onClick={e=>{e.stopPropagation();if(location)setLocation(undefined);else show(e.currentTarget);}}/>
    {(location || confirm) && <SessionDialog {...props} location={location} closeMenu={()=>setLocation(undefined)} selected={selected} confirm={confirm}
      setConfirm={setConfirm} busy={busy} setBusy={setBusy} unread={unread} setUnread={setUnread}/>}
  </div>;
});

const RowLabel=memo(function RowLabel({title,pinned,unread,running,wide,cwd,t}:{title:string;pinned:boolean;unread:boolean;running:boolean;wide?:boolean;cwd?:string;t:Props['t']}) {
  return <>{wide && <ChatCircleIcon size={17}/>}{pinned && <PushPinIcon size={14} weight="fill" aria-label={t('pin')}/>}
    {(running || unread) && <span className={`usage ${running?'session-working':''}`} aria-label={t(running?'busy':'markUnread')}/>}
    <span className="truncate">{title}{wide && <small>{cwd}</small>}</span></>;
});

type DialogProps=Props & {
  location?:Location;closeMenu():void;selected:boolean;confirm?:'delete'|'rename'|'group';setConfirm(value?:'delete'|'rename'|'group'):void;
  busy:boolean;setBusy(value:boolean):void;unread:boolean;setUnread(value:boolean):void;
};
function SessionDialog({row,t,route,location,closeMenu,selected,confirm,setConfirm,busy,setBusy,unread,setUnread}:DialogProps) {
  const {runtime,open,go,start,library,report,openFork}=useContext(SessionActions)!;
  const [panel,setPanel]=useState<Panel>();
  const [error,setError]=useState('');
  const list=useRef<HTMLDivElement>(null);
  const code=route.mode==='code';
  const id=row.id;
  const placement=library.rows[id];
  useLayoutEffect(()=>{
    if(!location)return;
    const node=list.current;
    if(node?.parentElement)node.parentElement.scrollTop=0;
    node?.querySelector('button')?.focus({preventScroll:true});
  },[location,panel]);
  if(!runtime)return null;
  const host=runtime;
  function close(){closeMenu();setPanel(undefined);}
  function invoke(action:()=>Promise<unknown>) {
    close();setBusy(true);
    void action().catch(e=>report(e instanceof Error ? e.message : t('actionError'))).finally(()=>setBusy(false));
  }
  function ask(action:'delete'|'rename'|'group') {close();setError('');setConfirm(action);}
  const option = (key:Key,run:()=>void,hint?:string,divide=false):Choice=>({label:t(key),run,hint,divide});
  const sub = (key:Panel,divide=false):Choice=>({...option(key,()=>setPanel(key),undefined,divide),more:true});
  const pin = option(row.pinned ? 'unpin':'pin',()=>invoke(()=>host.pin(id,!row.pinned)),'P');
  const mark = option(unread ? 'markRead':'markUnread',()=>invoke(async()=>{await host.mark(id,!unread);setUnread(!unread);}), 'U');
  const rename = option('renameItem',()=>ask('rename'),'R');
  const archive = option('archive',()=>invoke(()=>library.remove(row,false)),'A',true);
  const remove = {...option('deleteItem',()=>ask('delete'),'Backspace'), danger:true};
  const fork = option('fork',()=>invoke(async()=>{
    const child = await host.fork(id);
    openFork(child);
  }),'F');
  const entries:Choice[] = code ? [sub('openIn'), {...pin,divide:true}, mark, rename, fork, sub('moveSection',true), sub('nest'), sub('environmentEdit',true),
    ...(library.canWake ? [option(library.awake===id ? 'allowSleep':'keepAwake',()=>invoke(async()=>{
      if (!selected) open(row);
      await library.wake(id);
    }),undefined,true)] : []),archive,remove] : [mark,{...pin,divide:true},rename,fork,sub('openIn'),sub('addProjectLink',true),sub('moveGroup'),archive,remove];
  let choices = entries;
  if (panel==='openIn') choices = [option('chat',()=>{close();go({mode:'chat',page:'thread',id});}),option('code',()=>{close();go({mode:'code',page:'thread',id});}),
    option('hostName',()=>{close();host.open(id);host.close();})];
  if (panel==='moveGroup' || panel==='moveSection') choices = [option('newGroup',()=>ask('group')),
    ...[undefined,...library.groups].map((group,i)=>({label:group ?? t('noGroup'), id:`g${i}`,checked:placement?.group===group,
      run:()=>{library.save(id,{group,parent:undefined});close();}}))];
  if (panel==='nest') choices = [option('noParent',()=>{library.save(id,{parent:undefined});close();}),
    ...host.sessions.filter(parentFilter(library.rows,id)).map(parent=>({id:parent.id,label:parent.displayTitle,checked:placement?.parent===parent.id,
      run:()=>{library.save(id,{parent:parent.id,group:undefined});close();}}))];
  if (panel==='addProjectLink' || panel==='environmentEdit') choices = [
    ...(panel==='addProjectLink' ? [option('original',()=>{library.save(id,{project:undefined});close();})] : []),
    ...host.workspaces.map(w=>({id:w.workspaceId,label:w.title || w.path,checked:placement?.project===w.workspaceId,
      run:()=>{close(); if (panel==='environmentEdit') start(w.workspaceId,'code'); else library.save(id,{project:w.workspaceId});}})),
    ...(panel==='environmentEdit' ? [option('projects',()=>{close();go({page:'projects',mode:'code'});})] : []),
  ];
  function shortcut(event:KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
    if (event.key==='ArrowLeft' && panel) setPanel(undefined);
    else if (event.key==='ArrowRight' && !panel && entries[index]?.more) entries[index].run();
    else if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
      const target = event.key==='Home' ? 0 : event.key==='End' ? buttons.length-1 : (index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
      buttons[target]?.focus();
    } else {
      const choice = !panel && choices.find(item=>item.hint?.toLowerCase()===event.key.toLowerCase());
      if (!choice) return;
      if (!event.repeat) choice.run();
    }
    event.preventDefault();event.stopPropagation();
  }
  return <>
    {location && <Dialog label={t('options')} className={`menu session-popup ${code?'code-popup':'chat-popup'}`} anchor={location.anchor}
      point={location.point} dismiss={close} modal={false}>
      <div role="menu" ref={list} onKeyDown={shortcut} aria-label={t('options')} onContextMenu={e=>{e.preventDefault();e.stopPropagation();}}>
        {panel && <button type="button" className="menu-back" onClick={()=>setPanel(undefined)}><CaretLeftIcon size={13}/>{t(panel)}</button>}
        {panel==='addProjectLink' && <p className="menu-explain">{t('projectNote')}</p>}
        {panel==='environmentEdit' && <p className="menu-explain">{t('environmentNote')}</p>}
        {choices.map((item,index)=><div key={item.id ?? `${panel}:${index}`} className={item.divide?'menu-section':''}>
          <button type="button" role="menuitem" className={item.danger?'danger-item':''} aria-label={item.label} aria-haspopup={item.more?'menu':undefined} onClick={item.run}>
            <span className="truncate">{item.label}</span>{item.hint && <small>{item.hint}</small>}
            {item.more && <CaretRightIcon size={13}/>}{item.checked && <CheckIcon size={13}/>}
          </button>
        </div>)}
      </div>
    </Dialog>}
    {confirm==='rename' && <TextEditor t={t} label={t('rename')} value={row.displayTitle} save={t('apply')} close={()=>setConfirm(undefined)} submit={name=>host.rename(id,name.trim())}/>}
    {confirm==='group' && <TextEditor t={t} label={t('newGroup')} value="" save={t('apply')} close={()=>setConfirm(undefined)} submit={name=>library.save(id,{group:name.trim(),parent:undefined})}/>}
    {confirm==='delete' && <Dialog className="modal remove-dialog" label={t('deleteTitle')} dismiss={()=>{if (!busy) setConfirm(undefined);}}>
      <div className="dialog-header"><h2>{t('deleteTitle')}</h2><IconButton icon={XIcon} label={t('closeWindow')} disabled={busy} onClick={()=>setConfirm(undefined)}/></div>
      <strong>{row.displayTitle}</strong><p>{t('deleteHint')}</p>
      {(row.running || error) && <p role="alert" className="error">{error || t('activeHint')}</p>}
      <div className="modal-actions"><button disabled={busy} onClick={()=>setConfirm(undefined)}>{t('cancel')}</button>
        <button className="delete-confirm" disabled={busy || row.running} onClick={async()=>{
          setBusy(true);setError('');
          try {await library.remove(row,true);setConfirm(undefined);} catch(e){setError(e instanceof Error?e.message:t('actionError'));} finally {setBusy(false);}
        }}>{t(busy?'loading':'deleteItem')}</button></div>
    </Dialog>}
  </>;
}

export function History(props:DesktopActions) {
  const {t,runtime,library,report} = props;
  const [view,setView] = useState<'recents'|'archived'|'trash'>('recents');
  const backupFile=useRef<HTMLInputElement>(null);
  const [pending,setPending]=useState<ReturnType<typeof parseBackup>>();
  const [purging,setPurging]=useState<string>();
  const [clearing,setClearing]=useState(false);
  const [backupBusy,setBackupBusy]=useState(false);
  const rows = view==='recents' ? runtime?.sessions ?? [] : library[view];
  return <div className="session-library">
    <div className="library-tabs">{(['recents','archived','trash'] as const).map(id=>
      <button type="button" key={id} aria-pressed={view===id} onClick={()=>setView(id)}>{t(id)}</button>)}
      <span className="spacer"/>
      <IconButton icon={DownloadSimpleIcon} label={t('backupGroups')} onClick={()=>library.exportRows()}/>
      <IconButton icon={CopyIcon} label={t('copyBackup')} disabled={backupBusy} onClick={async()=>{
        setBackupBusy(true);
        try { await navigator.clipboard.writeText(library.backupText()); report(t('backupCopied')); }
        catch { report(t('backupClipboardError')); }
        finally { setBackupBusy(false); }
      }}/>
      <IconButton icon={ClipboardTextIcon} label={t('pasteBackup')} disabled={clearing || backupBusy} onClick={async()=>{
        setBackupBusy(true);
        try { setPending(parseBackup(JSON.parse(await navigator.clipboard.readText()))); }
        catch { report(t('backupClipboardError')); }
        finally { setBackupBusy(false); }
      }}/>
      <IconButton icon={UploadSimpleIcon} label={t('importGroups')} disabled={clearing} onClick={()=>backupFile.current?.click()}/>
      <input hidden type="file" ref={backupFile} accept=".json,application/json" onChange={async event=>{
        const file=event.currentTarget.files?.[0];
        event.currentTarget.value='';
        if(!file)return;
        try {
          if(file.size>32*1024*1024)throw Error();
          setPending(parseBackup(JSON.parse(await file.text())));
        } catch {report(t('backupError'));}
      }}/>
    </div>
    {pending && <Dialog className="modal remove-dialog" label={t('importGroups')} dismiss={()=>{if(!clearing)setPending(undefined);}}>
      <div className="dialog-header"><h2>{t('importGroups')} · {Object.keys(pending).length}</h2></div>
      <p>{t('importHint')}</p>
      <div className="modal-actions">
        <button disabled={clearing} onClick={()=>setPending(undefined)}>{t('cancel')}</button>
        <button className="primary" disabled={clearing} onClick={async()=>{
          setClearing(true);
          try { await library.importRows(pending); }
          catch { report(t('backupError')); }
          finally {setClearing(false);setPending(undefined);}
        }}>{t(clearing?'loading':'apply')}</button>
      </div>
    </Dialog>}
    {!rows.length && <p>{t(view==='recents'?'noHistory':view==='trash'?'trashEmpty':'archivedEmpty')}</p>}
    {rows.map(row=>view==='recents' ? <SessionRow key={row.id} open={props.open} t={t} route={props.route} row={row} wide/> :
      <div className="collection-row" key={row.id}><span className="truncate">{row.displayTitle}<small>{row.cwd}</small></span><span className="spacer"/>
        {view==='trash' && <button className="soft-button error" disabled={clearing || row.running} onClick={()=>setPurging(row.id)}>{t('purgePlugin')}</button>}
        <button className="soft-button" disabled={clearing} onClick={()=>void library.restore(row.id).catch(e=>report(e instanceof Error?e.message:t('failed')))}>{t('restore')}</button></div>)}
    {purging && <Dialog className="modal remove-dialog" label={t('purgePlugin')} dismiss={()=>{if(!clearing)setPurging(undefined);}}>
      <div className="dialog-header"><h2>{t('purgePlugin')}</h2></div>
      <strong>{rows.find(row=>row.id===purging)?.displayTitle}</strong><p>{t('purgeHint')}</p>
      <div className="modal-actions"><button disabled={clearing} onClick={()=>setPurging(undefined)}>{t('cancel')}</button>
        <button className="delete-confirm" disabled={clearing} onClick={async()=>{
          setClearing(true);
          try { await library.purge(purging); }
          catch(e) { report(e instanceof Error?e.message:t('failed')); }
          finally {setClearing(false);setPurging(undefined);}
        }}>{t(clearing?'loading':'purgePlugin')}</button></div>
    </Dialog>}
  </div>;
}
