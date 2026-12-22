import { SurfaceActive } from '../clock';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DotsThreeIcon } from '@phosphor-icons/react';
import { MessageMenu, type MessageTarget } from './MessageMenu';
import { useTimeline, entryKey } from './Timeline';
import { CaretDownIcon, CheckIcon, CopyIcon, FileTextIcon, LaptopIcon, SlidersIcon } from '@phosphor-icons/react';
import type { WorkspaceActions } from '../actions';
import { ClaudeMark, IconButton, Menu } from './Controls';
import { Composer, type DraftStore } from './Composer';
import { LiveStatus, Markdown, ThoughtProcess } from './ConversationContent';
import { MessageMedia, type MediaSource } from './Media';
import { ActivityGroup } from './Activity';
import { TurnFooter } from './Usage';
import type { Inspector } from '../activity';
import type { Message } from '../session';
import type { TurnUsage } from '../usage';
import type { ChangeRecord } from '../changes';

type Props = DraftStore & WorkspaceActions;

function Greeting({t}: Pick<Props, 't'>) {
  const [hour, setHour] = useState(() => new Date().getHours());
  const active = useContext(SurfaceActive);
  useEffect(() => {
    if (!active) return;
    let timer:number;
    function refresh() {
      const now=new Date();
      const hour=now.getHours();
      setHour(hour);
      now.setHours(hour<12 ? 12 : hour<18 ? 18 : 24,0,0,0);
      timer=window.setTimeout(refresh,Math.max(1,now.getTime()-Date.now()));
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, [active]);
  return <h1><ClaudeMark size={30}/>{t(hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening')}</h1>;
}

export function Workspace(props: Props) {
  const { runtime, route, t, draft, editInstructions, project, addProject, start, update, prefs } = props;
  const thread = route.page === 'thread';
  const welcome = route.mode === 'chat' && !thread;
  const folder = project?.path || runtime?.current?.cwd || t('selectWorkspace');
  const preset = draft.preset ?? prefs.preset;
  return <main className={welcome ? 'welcome' : 'work-area'}>
    {welcome && <Greeting t={t}/>}
    {thread && (runtime?.current?.id === route.id && runtime?.session
      ? <Conversation key={route.id} {...props}/>
      : <div className="thread unavailable" role="status">{t('missing')}
        <button className="soft-button" onClick={() => start()}>{t('new')}</button></div>)}
    {!thread && !welcome && <div className="environment-stage">
      <div className="environment-stack">
        <section className="environments" aria-label={t('environment')}>
          <svg className="pixel-mark" width="42" height="28" viewBox="0 0 42 28" aria-hidden shapeRendering="crispEdges">
            <path fill="currentColor" d="M8 2h26v6h7v6h-7v13h-5v-7h-3v7h-5v-7h-4v7h-5v-7H9v7H5V14H0V8h8z" />
            <path fill="var(--ink)" d="M13 6h3v4h-3zm17 0h3v4h-3z" />
          </svg>
          <div className="environment-active" title={folder}>
            <LaptopIcon size={16}/><span className="truncate">{project?.title || folder}</span><span className="spacer"/>
            {project && <CheckIcon size={16}/>}
          </div>
          <div className="env-footer">
            <Menu label={t('project')} items={()=>[...(runtime?.workspaces ?? []).map(row => ({ id:row.workspaceId,
              label:row.title || row.path, description:row.path, checked:project?.workspaceId === row.workspaceId,
              action:() => { if (row.workspaceId !== project?.workspaceId) start(row.workspaceId, 'code'); },
            })), {label:t('addProject'), divider:!!project, action:addProject}]}>{t('project')}<CaretDownIcon size={12}/></Menu>
          </div>
        </section>
        <section className="environment-actions">
          <button type="button" className="environment-action" disabled={draft.sending} onClick={editInstructions}>
            <FileTextIcon size={16}/>{t(draft.instructions ? 'edit' : 'instructions')}{draft.instructions && <CheckIcon size={16}/>}
          </button>
          {runtime && runtime.presets.length > 0 && <Menu className="environment-action" label={t('preset')}
            items={()=>[{label:t('default'), checked:!preset, action:() => update({preset:''})}, ...runtime.presets.map(p => ({
              id:p.id, label:typeof p.name === 'string' ? p.name : p.id, checked:p.id === preset, action:() => update({preset:p.id}),
            }))]}>{t('preset')}<span className="spacer"/><span className="truncate">{preset || t('default')}</span><CaretDownIcon size={12}/></Menu>}
          <button className="environment-action" onClick={() => props.settings('code')}><SlidersIcon size={16}/>{t('codeSetup')}<span className="spacer"/>{t('settings')}</button>
        </section>
      </div>
    </div>}
    <Composer key={`${route.mode}:${route.id ?? 'new'}:${project?.workspaceId ?? ''}`} {...props}/>
  </main>;
}

type FooterProps = {inspector:Inspector;t:Props['t'];turn:TurnUsage;record?:ChangeRecord};
function Footer({inspector,t,turn,record}:FooterProps) {
  const changes=record?.summary;
  const zh=inspector.lang.startsWith('zh');
  return <div className="trace-footer">
    <TurnFooter turn={turn} added={changes?.added} removed={changes?.deleted} t={t} lang={inspector.lang}/>
    {record && <button type="button" className="trace-review" onClick={()=>inspector.open({tab:'files',turn:turn.turn})}>
      {record.status==='loading'?<i className="media-spinner"/>:changes?(zh?`查看 ${changes.total} 个文件`:`Review files (${changes.total})`):(zh?'查看文件':'View files')}<CaretDownIcon size={11}/>
    </button>}
  </div>;
}

// Only pass data for this row. The host runtime is replaced even for a single
// streaming delta, while settled message text and attachment loaders are stable.
type RowProps = Pick<Message,'name'|'role'|'content'|'media'> & {
  messageKey:string; matched:boolean; streaming:boolean; copied:boolean;
  view:string; t:Props['t']; inspector:Inspector; turn?:TurnUsage; record?:ChangeRecord;
  source?:MediaSource; copy(key:string,text:string):void;
};
const MessageRow=memo(function MessageRow({
  messageKey,matched,role,media,source,name,view,content,t,inspector,streaming,copied,copy,turn,record,
}:RowProps) {
  const zh=inspector.lang.startsWith('zh');
  const footer=turn && <Footer {...{turn,record,inspector,t}}/>;
  return <article data-timeline-key={messageKey} data-match={matched} className={role}>
    {messageKey!=='stream' && <IconButton className="message-more" icon={DotsThreeIcon} label={zh?'消息操作':'Message actions'}/>}
    {!!media?.length && source && <MessageMedia media={media} source={source} t={t}/>}
    {name ? <details key={view} open={view==='verbose'}><summary>{name}</summary>{content && <pre>{content}</pre>}</details>
      : content && (role==='assistant' ? <Markdown text={content} t={t} streaming={streaming}/> : <p>{content}</p>)}
    {content && role==='assistant' && messageKey!=='stream' && <div className="answer-tools">
      <IconButton label={t(copied?'copied':'copy')} icon={copied?CheckIcon:CopyIcon} size={15} onClick={()=>copy(messageKey,content)}/>
      {footer}
    </div>}
    {(!content || role!=='assistant') && footer}
  </article>;
});

const Conversation = memo(ConversationView,(before,after)=>before.runtime===after.runtime && before.inspector===after.inspector && before.prefs===after.prefs && before.route===after.route && before.t===after.t && before.draft.sending===after.draft.sending);
function ConversationView(props:Props) {
  const {runtime,t,prefs,route,inspector}=props;
  const zh=inspector.lang.startsWith('zh');
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [menu,setMenu]=useState<MessageTarget>();
  const closeMenu=useCallback(()=>setMenu(undefined),[]);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const copy=useCallback(async (key:string,text:string)=>{
    try { await navigator.clipboard.writeText(text); setCopied(key); setError(''); }
    catch { setError(t('failed')); }
  },[t]);
  const { hasMessages, lifecycle, activity, phase, changes, usage, session, imageUrl, peekImageUrl } = runtime!;
  const source=useMemo(()=>({id:route.id,session,imageUrl,peekImageUrl}),[route.id,session,imageUrl,peekImageUrl]);
  const records=useMemo(()=>new Map(changes.records.map(r=>[r.turn,r])),[changes.records]);
  const view = route.mode === 'code' ? prefs.transcript : 'normal';
  const showActions=prefs.showTools && view!=='focus';
  const events=useMemo(()=>showActions ? activity.entries : activity.entries.filter(entry=>{
    if(entry.kind==='thought')return view!=='focus';
    if(entry.kind==='actions')return entry.actions.some(a=>a.state==='error'||a.state==='stopped');
    return true;
  }),[activity.entries,showActions,view]);
  const timeline=useTimeline(events,box,follow,zh);
  const waiting=timeline.atEnd && phase && phase!=='progressWriting' && !runtime?.pending && !runtime?.blocked &&
    !timeline.rows.some(entry=>entry.kind==='thought' ? entry.running :
      entry.kind==='actions' && entry.actions.some(a=>a.state==='running'||a.state==='preparing'));
  function showMenu(target:Element,x:number,y:number) {
    if(target.closest('dialog,input,textarea,select,.session-row,.session-popup'))return;
    const article=target.closest<HTMLElement>('article[data-timeline-key]');
    const anchor=article??box.current;if(!anchor)return;
    const match=timeline.rows.find(e=>entryKey(e)===article?.dataset.timelineKey);
    const selection=anchor.ownerDocument.getSelection();
    setMenu({anchor,point:{x,y},message:match?.kind==='message'?match.message:undefined,
      selection:selection?.anchorNode && anchor.contains(selection.anchorNode)?selection.toString():''});
  }
  useLayoutEffect(()=>{if(menu && !menu.anchor.isConnected)closeMenu();},[menu,closeMenu,events]);
  return <div className="thread-shell">{timeline.search}<div className="thread" ref={box} tabIndex={-1} onScroll={timeline.onScroll}
    onClick={e=>{
      const button=(e.target as Element).closest('.message-more');
      if(button){const b=button.getBoundingClientRect();showMenu(button,b.left,b.bottom);}
    }}
    onClickCapture={e=>{
      // Expanding a long result should keep its header under the pointer.
      if((e.target as Element).closest('.trace-summary,details > summary'))follow.current=false;
    }}
    onPointerDownCapture={e=>{if(e.button===2 && !(e.target as Element).closest('dialog,input,textarea')){e.preventDefault();e.stopPropagation();showMenu(e.target as Element,e.clientX,e.clientY);}}}
    onContextMenu={e=>{if((e.target as Element).closest('dialog,input,textarea'))return;e.stopPropagation();e.preventDefault();if(!menu)showMenu(e.target as Element,e.clientX,e.clientY);}}
    onKeyDown={e=>{if(e.key==='ContextMenu'||(e.key==='F10'&&e.shiftKey)){e.preventDefault();const el=e.target as HTMLElement;const r=el.getBoundingClientRect();showMenu(el,r.left+10,r.top+12);}}}>
    <div className="thread-content">
      {!hasMessages && (lifecycle?.openState === 'loading' || lifecycle?.openState === 'cold') &&
        <div className="history-loading" role="status" aria-label={t('loading')}><i/><i/><i/></div>}
      {timeline.top || (lifecycle?.hasMore && <button disabled={lifecycle.loadingOlder} onClick={async () => {
        follow.current = false;
        try { await runtime?.session?.loadOlder(); } catch { setError(t('failed')); }
      }}>{lifecycle.loadingOlder && <i className="media-spinner"/>}{t(lifecycle.loadingOlder ? 'loading' : 'more')}</button>)}
      {timeline.rows.map(entry => {
        if(entry.kind!=='message')return <div key={entry.key} data-timeline-key={entry.key} data-match={timeline.match===entry.key}>
          {entry.kind==='thought' ? <ThoughtProcess thought={entry} t={t} expanded={view==='verbose'||view==='thinking'}/> :
           entry.kind==='actions' ? <ActivityGroup items={entry.actions} inspector={inspector} verbose={view==='verbose'}/> :
           <div className="trace-stopped" role="status">{zh?'已停止生成':'Response stopped'}</div>}
        </div>;
        const {key,role,name,content,media}=entry.message;
        const turn=usage.byMessage.get(key);
        return <MessageRow key={key} messageKey={key} matched={timeline.match===key}
          role={role} name={name} content={content} media={media} source={media?.length?source:undefined}
          view={view} t={t} inspector={inspector} streaming={key==='stream' && phase==='progressWriting'}
          copied={copied===key} copy={copy} turn={turn} record={turn && records.get(turn.turn)}/>;
      })}
      {timeline.more}
      {waiting && <LiveStatus phase={phase} label={phase==='progressWaiting'||phase==='progressThinking'?'Thinking':t(phase)}/>}
      {(error || lifecycle?.lastAgentError) && <div role="alert" className="error">{error || lifecycle?.lastAgentError}</div>}
    </div>
    </div>
    {timeline.jump}
    {menu && <MessageMenu target={menu} props={props} close={closeMenu} find={timeline.find}/>}
  </div>;
}
