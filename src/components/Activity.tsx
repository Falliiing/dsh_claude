import {useEffect,useState} from 'react';
import {ArrowSquareOutIcon,CaretRightIcon,CheckIcon,CopyIcon,FileTextIcon,GlobeIcon,WarningCircleIcon} from '@phosphor-icons/react';
import {actionLabel,filename,summaryLabel,type Activity,type Inspector} from '../activity';
import {IconButton} from './Controls';

export function FilePath({path,inspector}:{path:string;inspector:Inspector}) {
  const [copy,setCopy]=useState<'idle'|'done'|'failed'>('idle');
  const zh=inspector.lang.startsWith('zh');
  return <div className="trace-path">
    <button type="button" onClick={()=>inspector.edit(path)} title={path}><FileTextIcon size={15}/><span>{path}</span></button>
    <IconButton icon={copy==='done'?CheckIcon:CopyIcon} size={14} label={zh?'复制路径':'Copy path'} onClick={async()=>{
      try{await navigator.clipboard.writeText(path);setCopy('done');}catch{setCopy('failed');}
    }}/>
    {copy==='failed' && <span role="alert">{zh?'请手动复制':'Select the path to copy'}</span>}
  </div>;
}
export function Sources({items,zh}:{items:Activity[];zh:boolean}) {
  const sources=Array.from(new Map(items.flatMap(a=>a.sources).map(s=>[s.url,s])).values());
  if(!sources.length)return null;
  return <details className="trace-sources"><summary><GlobeIcon size={14}/>{zh?`${sources.length} 个来源`:`${sources.length} source${sources.length===1?'':'s'}`}<CaretRightIcon className="disclosure" size={12}/></summary>
    {sources.map(source=><a key={source.url} href={source.url} target="_blank" rel="noreferrer noopener" title={source.url}>
      <span>{source.title}<ArrowSquareOutIcon size={13}/></span><small>{new URL(source.url).hostname}</small>{source.snippet && <p>{source.snippet}</p>}
    </a>)}
  </details>;
}
export function Tasks({action}:{action:Activity}) {
  return <ul className="trace-plan">{action.todos.map(({status,text},i)=><li key={i} data-state={status}>
    {status==='completed'?<CheckIcon size={14}/>:<i/>}<span>{text}</span></li>)}</ul>;
}
function Time({action}:{action:Activity}) {
  const [now,setNow]=useState(Date.now);
  const live=action.state==='running'||action.state==='preparing';
  useEffect(()=>{if(!live)return;const tick=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(tick);},[live]);
  const duration=live && action.time ? Math.max(0,now-action.time) : action.duration;
  if(duration==null)return null;
  return <time>{duration<1000?`${duration} ms`:duration<60000?`${+(duration/1000).toFixed(1)}s`:`${Math.floor(duration/60000)}m ${Math.floor(duration/1000)%60}s`}</time>;
}
export function ActionDetail({action:a,inspector,expanded=false,showSources=true}:{action:Activity;inspector:Inspector;expanded?:boolean;showSources?:boolean}) {
  const zh=inspector.lang.startsWith('zh');
  const [open,setOpen]=useState(expanded || a.state==='error');
  return <details className="trace-step" data-status={a.state} open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary title={actionLabel(a,zh)}>{a.state==='error'?<WarningCircleIcon size={16}/>:a.state==='done'?<CheckIcon size={14}/>:<i className="media-spinner"/>}
      <span>{actionLabel(a,zh,true)}</span><Time action={a}/><CaretRightIcon className="disclosure" size={12}/></summary>
    {open && <div className="trace-info">
      {a.paths.map(path=><FilePath key={path} path={path} inspector={inspector}/>)}
      {a.dir && <p className="trace-dir">{zh?'工作目录':'Working directory'} <code>{a.dir}</code></p>}
      {a.command && <pre className="trace-command"><code>{a.command}</code></pre>}
      {!!a.todos.length && <Tasks action={a}/>}
      {showSources && <Sources items={[a]} zh={zh}/>}
      {a.output && <pre className="trace-output" tabIndex={0}>{a.output}</pre>}
      <div className="trace-meta"><span>{a.tool}</span>{a.time!=null && <time>{new Date(a.time).toLocaleTimeString()}</time>}</div>
    </div>}
  </details>;
}
export function ActivityGroup({items,inspector,verbose=false,live=false}:{items:Activity[];inspector:Inspector;verbose?:boolean;live?:boolean}) {
  const zh=inspector.lang.startsWith('zh');
  const [open,setOpen]=useState(verbose);
  const paths=Array.from(new Set(items.flatMap(a=>a.paths)));
  const failed=items.some(a=>a.state==='error');
  const unavailable=items.some(a=>a.kind==='web' && a.state==='error' && /\b402\b|insufficient balance|余额不足/i.test(a.output||''));
  const [limit,setLimit]=useState(40);
  const first=items.find(a=>a.paths.length) ?? items[0];
  const title=items.map(a=>actionLabel(a,zh)).join('\n');
  return <section className="trace-group" data-live={live} data-failed={failed}>
    <button className="trace-summary" type="button" aria-expanded={open} title={title} onClick={()=>setOpen(!open)}>
      {live?<i className="media-spinner"/>:failed?<WarningCircleIcon size={15}/>:null}
      <span>{live?actionLabel(items[0],zh,true)+(items.length>1?` +${items.length-1}`:''):summaryLabel(items,zh)}</span>
      <CaretRightIcon className="disclosure" size={12}/>
    </button>
    {paths.length>0 && <div className="trace-files">
      {paths.slice(0,2).map(path=><button type="button" key={path} title={path} onClick={()=>inspector.edit(path)}><FileTextIcon size={14}/><span>{path}</span></button>)}
      <button type="button" className="view-files" title={paths.map(filename).join('\n')} onClick={()=>inspector.open({tab:'files',turn:first.turn,path:paths[0]})}>
        {zh?'查看文件':'View files'}{paths.length>1?` (${paths.length})`:''}<CaretRightIcon size={11}/>
      </button>
    </div>}
    {unavailable && <p role="alert">{zh?'搜索服务返回余额不足（402）。可点输入栏的地球图标，改用浏览器搜索。':'Search provider has insufficient balance (402). Open the globe menu to search in your browser.'}</p>}
    {open && <div className="trace-steps">{items.slice(0,limit).map(a=><ActionDetail key={a.key} action={a} inspector={inspector} expanded={items.length===1 || verbose} showSources={false}/>)}
      {limit<items.length && <button type="button" className="inspect-more" onClick={()=>setLimit(n=>n+40)}>{zh?'更多操作':'More actions'} ({items.length-limit})</button>}
    </div>}
    <Sources items={items} zh={zh}/>
  </section>;
}
