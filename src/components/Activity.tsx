import {memo,useId,useMemo,useState} from 'react';
import {useClock} from '../clock';
import {StopCircleIcon,ArrowSquareOutIcon,CaretRightIcon,CheckIcon,CopyIcon,FileTextIcon,GlobeIcon,WarningCircleIcon} from '@phosphor-icons/react';
import {LiveStatus} from './ConversationContent';
import {actionLabel,summaryLabel,type Activity,type Inspector,type SourceLink} from '../activity';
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
  const [open,setOpen]=useState(false);
  const sources=useMemo(()=>{
    const unique=new Map<string,SourceLink>();
    for(const item of items)for(const source of item.sources)unique.set(source.url,source);
    return Array.from(unique.values());
  },[items]);
  if(!sources.length)return null;
  return <details className="trace-sources" onToggle={e=>setOpen(e.currentTarget.open)}><summary><GlobeIcon size={14}/>{zh?`${sources.length} 个来源`:`${sources.length} source${sources.length===1?'':'s'}`}<CaretRightIcon className="disclosure" size={12}/></summary>
    {open && sources.map(source=><a key={source.url} href={source.url} target="_blank" rel="noreferrer noopener" title={source.url}>
      <span>{source.title}<ArrowSquareOutIcon size={13}/></span><small>{new URL(source.url).hostname}</small>{source.snippet && <p>{source.snippet}</p>}
    </a>)}
  </details>;
}
export function Tasks({action}:{action:Activity}) {
  return <ul className="trace-plan">{action.todos.map(({status,text},i)=><li key={i} data-state={status}>
    {status==='completed'?<CheckIcon size={14}/>:<i/>}<span>{text}</span></li>)}</ul>;
}
function LiveTime({start}:{start:number}) {
  const now=useClock();
  return <Duration duration={Math.max(0,now-start)}/>;
}
function Time({action}:{action:Activity}) {
  if((action.state==='running'||action.state==='preparing') && action.time!=null)
    return <LiveTime start={action.time}/>;
  return <Duration duration={action.duration}/>;
}
function Duration({duration}:{duration?:number}) {
  if(duration==null)return null;
  return <time>{duration<1000?`${duration} ms`:duration<60000?`${+(duration/1000).toFixed(1)}s`:`${Math.floor(duration/60000)}m ${Math.floor(duration/1000)%60}s`}</time>;
}
type DetailProps = {action:Activity;inspector:Inspector;expanded?:boolean;showSources?:boolean};
function ActionBody({action:a,inspector,showSources=true}:DetailProps) {
  const zh=inspector.lang.startsWith('zh');
  return <div className="trace-info">
    {a.paths.map(path=><FilePath key={path} path={path} inspector={inspector}/>)}
    {a.dir && <p className="trace-dir">{zh?'工作目录':'Working directory'} <code>{a.dir}</code></p>}
    {a.command && <pre className="trace-command"><code>{a.command}</code></pre>}
    {!!a.todos.length && <Tasks action={a}/>}
    {a.detail && a.kind==='other' && <p>{a.detail}</p>}
    {showSources && <Sources items={[a]} zh={zh}/>}
    {a.output && <pre className="trace-output" tabIndex={0}>{a.output}</pre>}
    <div className="trace-meta">
      <span>{a.tool || (zh?'工具调用':'Tool call')}</span>
      {a.time!=null && <time>{new Date(a.time).toLocaleTimeString()}</time>}
      <Time action={a}/>
    </div>
  </div>;
}
export const ActionDetail=memo(function ActionDetail({action:a,inspector,expanded=false,showSources=true}:DetailProps) {
  const zh=inspector.lang.startsWith('zh');
  const [choice,setChoice]=useState<boolean>();
  const open=choice??(expanded || a.state==='error');
  return <details className="trace-step" data-status={a.state} open={open}>
    <summary title={actionLabel(a,zh)} onClick={e=>{e.preventDefault();setChoice(!open);}}>
      {a.state==='error'?<WarningCircleIcon size={15}/>:a.state==='stopped'?<StopCircleIcon size={14}/>:
        a.state==='done'?<CheckIcon size={14}/>:<i className="media-spinner"/>}
      <span>{actionLabel(a,zh,true)}</span>{!open && <Time action={a}/>}<CaretRightIcon className="disclosure" size={12}/>
    </summary>
    {open && <ActionBody action={a} inspector={inspector} showSources={showSources}/>}
  </details>;
});

export const ActivityGroup=memo(function ActivityGroup({items,inspector,verbose=false}:{items:Activity[];inspector:Inspector;verbose?:boolean}) {
  const zh=inspector.lang.startsWith('zh');
  const [choice,setChoice]=useState<boolean>();
  const open=choice??verbose;
  const id=useId();
  const [limit,setLimit]=useState(40);
  const {current,failed,unavailable,file,title,label}=useMemo(()=>{
    let current:Activity|undefined,file:Activity|undefined,active=0,failed=false,unavailable=false;
    for(const a of items){
      if(a.state==='running'||a.state==='preparing'){
        active++;
        if(!current || (current.state==='preparing' && a.state==='running'))current=a;
      }
      if(a.state==='error'){
        failed=true;
        if(a.kind==='web' && /\b402\b|insufficient balance|余额不足/i.test(a.output||''))unavailable=true;
      }
      if(!file && a.paths.length)file=a;
    }
    const title=items.slice(0,12).map(a=>actionLabel(a,zh)).join('\n');
    const label=current ? actionLabel(current,zh,true)+(active>1?' +'+(active-1):'') : summaryLabel(items,zh);
    return {current,failed,unavailable,file,title,label};
  },[items,zh]);
  const single=items.length===1;
  return <section className="trace-group" data-live={!!current} data-failed={failed}>
    <button className="trace-summary" type="button" aria-expanded={open} aria-controls={id} title={title} onClick={()=>setChoice(!open)}>
      {failed && <WarningCircleIcon size={14}/>}
      {current?<LiveStatus phase={current.state==='preparing'?'progressPreparing':'progressTool'} label={label}/>:<span>{label}</span>}
      <CaretRightIcon className="disclosure" size={11}/>
    </button>
    {unavailable && <p role="alert">{zh?'搜索服务返回余额不足（402）。可点输入栏的地球图标，改用浏览器搜索。':'Search provider has insufficient balance (402). Open the globe menu to search in your browser.'}</p>}
    <div className="trace-steps" id={id} hidden={!open}>
      {open && <>
        {single?<ActionBody action={items[0]} inspector={inspector}/>:<>
          {items.slice(0,limit).map(a=><ActionDetail key={a.key} action={a} inspector={inspector} expanded={verbose} showSources={false}/>)}
          {limit<items.length && <button type="button" className="inspect-more" onClick={()=>setLimit(n=>n+40)}>{zh?'更多操作':'More actions'} ({items.length-limit})</button>}
          <Sources items={items} zh={zh}/>
        </>}
        {file && <button type="button" className="trace-review" onClick={()=>inspector.open({tab:'files',turn:file.turn,path:file.paths[0]})}>
          {zh?'查看文件':'View files'}<CaretRightIcon size={11}/>
        </button>}
      </>}
    </div>
  </section>;
});
