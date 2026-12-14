import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DotsThreeIcon } from '@phosphor-icons/react';
import { MessageMenu, type MessageTarget } from './MessageMenu';
import { useTimeline, entryKey } from './Timeline';
import { CaretDownIcon, CheckIcon, CopyIcon, FileTextIcon, LaptopIcon, SlidersIcon } from '@phosphor-icons/react';
import type { WorkspaceActions } from '../actions';
import { ClaudeMark, IconButton, Menu } from './Controls';
import { Composer, type DraftStore } from './Composer';
import { Markdown } from './ConversationContent';
import { MessageMedia } from './Media';
import { ActivityGroup } from './Activity';
import { TurnFooter } from './Usage';
import type { Inspector } from '../activity';

type Props = DraftStore & WorkspaceActions;

function Greeting({t}: Pick<Props, 't'>) {
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const timer = window.setInterval(() => setHour(new Date().getHours()), 60000);
    return () => window.clearInterval(timer);
  }, []);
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
            <Menu label={t('project')} items={[...(runtime?.workspaces ?? []).map(row => ({ id:row.workspaceId,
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
            items={[{label:t('default'), checked:!preset, action:() => update({preset:''})}, ...runtime.presets.map(p => ({
              id:p.id, label:typeof p.name === 'string' ? p.name : p.id, checked:p.id === preset, action:() => update({preset:p.id}),
            }))]}>{t('preset')}<span className="spacer"/><span className="truncate">{preset || t('default')}</span><CaretDownIcon size={12}/></Menu>}
          <button className="environment-action" onClick={() => props.settings('code')}><SlidersIcon size={16}/>{t('codeSetup')}<span className="spacer"/>{t('settings')}</button>
        </section>
      </div>
    </div>}
    <Composer key={`${route.mode}:${route.id ?? 'new'}:${project?.workspaceId ?? ''}`} {...props}/>
  </main>;
}

function Footer({runtime,inspector,t,messageKey}:{runtime:NonNullable<WorkspaceActions['runtime']>;inspector:Inspector;t:WorkspaceActions['t'];messageKey:string}) {
  const turn=runtime.usage.byMessage.get(messageKey);
  if(!turn)return null;
  const record=runtime.changes.records.find(r=>r.turn===turn.turn);
  const changes=record?.summary;
  const zh=inspector.lang.startsWith('zh');
  return <div className="trace-footer">
    <ClaudeMark size={16}/>
    <TurnFooter turn={turn} added={changes?.added} removed={changes?.deleted} t={t} lang={inspector.lang}/>
    {record && <button type="button" className="trace-review" onClick={()=>inspector.open({tab:'files',turn:turn.turn})}>
      {record.status==='loading'?<i className="media-spinner"/>:changes?(zh?`查看 ${changes.total} 个文件`:`Review files (${changes.total})`):(zh?'查看文件':'View files')}<CaretDownIcon size={11}/>
    </button>}
  </div>;
}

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
  const { messages, lifecycle, activity } = runtime!;
  const view = route.mode === 'code' ? prefs.transcript : 'normal';
  const showActions=prefs.showTools && view!=='focus';
  const events=useMemo(()=>showActions ? activity.entries : activity.entries.filter(entry=>entry.kind==='message'||entry.actions.some(a=>a.state==='error')),[activity.entries,showActions]);
  const timeline=useTimeline(events,box,follow,zh);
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
    onPointerDownCapture={e=>{if(e.button===2 && !(e.target as Element).closest('dialog,input,textarea')){e.preventDefault();e.stopPropagation();showMenu(e.target as Element,e.clientX,e.clientY);}}}
    onContextMenu={e=>{if((e.target as Element).closest('dialog,input,textarea'))return;e.stopPropagation();e.preventDefault();if(!menu)showMenu(e.target as Element,e.clientX,e.clientY);}}
    onKeyDown={e=>{if(e.key==='ContextMenu'||(e.key==='F10'&&e.shiftKey)){e.preventDefault();const el=e.target as HTMLElement;const r=el.getBoundingClientRect();showMenu(el,r.left+10,r.top+12);}}}>
    <div className="thread-content">
      {!messages.length && (lifecycle?.openState === 'loading' || lifecycle?.openState === 'cold') &&
        <div className="history-loading" role="status" aria-label={t('loading')}><i/><i/><i/></div>}
      {timeline.top || (lifecycle?.hasMore && <button disabled={lifecycle.loadingOlder} onClick={async () => {
        follow.current = false;
        try { await runtime?.session?.loadOlder(); } catch { setError(t('failed')); }
      }}>{lifecycle.loadingOlder && <i className="media-spinner"/>}{t(lifecycle.loadingOlder ? 'loading' : 'more')}</button>)}
      {timeline.rows.map(entry => {
        if(entry.kind==='actions')return <div key={entry.key} data-timeline-key={entry.key} data-match={timeline.match===entry.key}><ActivityGroup items={entry.actions} inspector={inspector} verbose={view==='verbose'}/></div>;
        const item=entry.message;
        return <article key={item.key} data-timeline-key={item.key} data-match={timeline.match===item.key} className={item.role}>
        {item.key!=='stream' && <IconButton className="message-more" icon={DotsThreeIcon} label={zh?'消息操作':'Message actions'} onClick={e=>{const b=e.currentTarget.getBoundingClientRect();showMenu(e.currentTarget,b.left,b.bottom);}}/>}
        {!!item.media?.length && runtime && <MessageMedia media={item.media} runtime={runtime} t={t}/>}
        {item.name ? <details key={view} open={view === 'verbose'}><summary>{item.name}</summary>{item.content && <pre>{item.content}</pre>}</details>
          : item.content && (item.role === 'assistant' ? <Markdown text={item.content} t={t} streaming={item.key==='stream' && runtime?.phase==='progressWriting'}/> : <p>{item.content}</p>)}
        {item.content && item.role === 'assistant' && item.key !== 'stream' && <div className="answer-tools">
          <IconButton label={t(copied === item.key ? 'copied' : 'copy')} icon={copied === item.key ? CheckIcon : CopyIcon} size={15}
            onClick={async () => {
              try { await navigator.clipboard.writeText(item.content); setCopied(item.key); setError(''); }
              catch { setError(t('failed')); }
            }} />
        </div>}
        {runtime && <Footer runtime={runtime} inspector={inspector} t={t} messageKey={item.key}/>}
      </article>;})}
      {timeline.more}
      {timeline.atEnd && showActions && !!activity.live.length && <ActivityGroup items={activity.live} inspector={inspector} live/>}
      {view === 'thinking' && <div className="activity">{t('process')} · {t('steps')} {runtime?.stats?.steps ?? 0} · {runtime?.runningTools.join(', ') || t('toolTime') + ' ' + ((runtime?.stats?.toolMs ?? 0) / 1000).toFixed(1) + 's'}</div>}
      {(error || lifecycle?.lastAgentError) && <div role="alert" className="error">{error || lifecycle?.lastAgentError}</div>}
    </div>
    </div>
    {timeline.jump}
    {menu && <MessageMenu target={menu} props={props} close={closeMenu} find={timeline.find}/>}
  </div>;
}
