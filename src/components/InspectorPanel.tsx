import {useEffect,useMemo,useState} from 'react';
import {CaretRightIcon,ChartPieSliceIcon,FilesIcon,PencilSimpleIcon,PulseIcon,TerminalWindowIcon,XIcon} from '@phosphor-icons/react';
import {absolutePath, filename, type Inspector, type PanelTab} from '../activity';
import type {Runtime} from '../session';
import type {ChangeFile,ChangeRecord,Changes,Comparison} from '../changes';
import type {Translate} from '../locale';
import {Dialog, IconButton} from './Controls';
import {ActionDetail,FilePath,Tasks} from './Activity';
import {BackgroundJobs} from './BackgroundJobs';
import {UsageDetails} from './Usage';
import {GitView} from './GitView';
import {LocalHistory} from './LocalHistory';
import {TestRunner} from './TestRunner';

function Difference({changes,seq,index,path,zh}:{changes:Changes;seq:number;index:number;path:string;zh:boolean}) {
  const [data,setData]=useState<Comparison>();
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [limit,setLimit]=useState(250);
  const compare=changes.compare;
  useEffect(()=>{
    const job=new AbortController();
    setFailed(false);setData(undefined);
    void compare(seq,index,job.signal).then(value=>{
      if(job.signal.aborted)return;
      if(value.path!==path)setFailed(true);else setData(value);
    },()=>{if(!job.signal.aborted)setFailed(true);});
    return ()=>job.abort();
  },[compare,seq,index,path,retry]);
  if(failed)return <div className="inspect-note" role="alert">{zh?'无法读取本轮差异。':'Diff unavailable.'} <button onClick={()=>setRetry(n=>n+1)}>{zh?'重试':'Retry'}</button></div>;
  if(!data)return <p className="inspect-note" role="status"><i className="media-spinner"/> {zh?'正在读取差异…':'Loading changes…'}</p>;
  if(data.kind!=='text')return <p className="inspect-note">{zh?'此文件没有文本差异。':'No text diff for this file.'}</p>;
  let shown=0;
  const total=data.hunks?.reduce((n,h)=>n+h.lines.length,0)??0;
  return <>
    {(!data.before || !data.after || data.coarse) && <small className="diff-note">{!data.before?(zh?'新建文件':'Created'):!data.after?(zh?'已删除':'Deleted'):(zh?'按整个文件比较':'Whole file comparison')}</small>}
    <div className="inspect-diff" tabIndex={0} aria-label={zh?'逐行差异':'Line changes'}>
      {data.hunks?.map((h,i)=>{
        if(shown>=limit)return null;
        let old=h.oldStart,next=h.newStart;
        const rows=h.lines.slice(0,limit-shown);shown+=rows.length;
        return <div key={i}><div className="diff-hunk">@@ −{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@</div>
          {rows.map((line,j)=><div key={j} className="diff-line" data-sign={line[0]}>
            <span>{line[0]!=='+'?old++:''}</span><span>{line[0]!=='-'?next++:''}</span><code>{line}</code>
          </div>)}
        </div>;
      })}
      {!total && <p className="inspect-note">{zh?'没有文本行变化':'No text lines changed'}</p>}
    </div>
    {total>limit && <button className="inspect-more" onClick={()=>setLimit(n=>n+500)}>{zh?'显示更多行':'Show more lines'}</button>}
  </>;
}
function Counts({added,deleted}:{added:number;deleted:number}) {
  return <span className="change-count"><b>+{added}</b><b>−{deleted}</b></span>;
}
function FileChange({record,file,index,inspector,changes}:{record:ChangeRecord;file:ChangeFile;index:number;inspector:Inspector;changes:Changes}) {
  const zh=inspector.lang.startsWith('zh');
  const path=absolutePath(file.path,record.summary?.cwd);
  const selected=inspector.target?.path===path && (!inspector.target?.turn || inspector.target.turn===record.turn);
  const [expanded,setExpanded]=useState(selected);
  useEffect(()=>{if(selected)setExpanded(true);},[selected]);
  return <div className="inspect-file">
    <div className="file-change-head">
      <button type="button" title={path} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        <CaretRightIcon className="disclosure" size={12}/><span className="truncate">{filename(file.display||path)}</span>
        {file.binary||file.oversized?<small>{file.binary?(zh?'二进制':'Binary'):(zh?'大文件':'Large file')}</small>:<Counts added={file.added} deleted={file.deleted}/>}
      </button>
      <IconButton icon={PencilSimpleIcon} size={15} label={`${zh?'编辑文件':'Edit file'} ${filename(path)}`} onClick={()=>inspector.edit(path)}/>
    </div>
    {expanded && <div className="file-change-body"><FilePath path={path} inspector={inspector}/>
      {!file.binary && !file.oversized && <Difference changes={changes} seq={record.seq} index={index} path={file.path} zh={zh}/>}
    </div>}
  </div>;
}
function FilesView({runtime,inspector,active}:{runtime:Runtime;inspector:Inspector;active:boolean}) {
  const {changes,activity}=runtime;
  const zh=inspector.lang.startsWith('zh');
  const target=inspector.target;
  const [query,setQuery]=useState('');
  const [limit,setLimit]=useState(60);
  const match=(name:string)=>name.toLowerCase().includes(query.trim().toLowerCase());
  const known=useMemo(()=>new Set(changes.records.flatMap(r=>r.summary?.files.map(f=>absolutePath(f.path,r.summary?.cwd))??[])),[changes.records]);
  const historyPaths=useMemo(()=>{
    const paths=new Set<string>();
    for(let i=activity.actions.length-1;i>=0;i--)for(const path of activity.actions[i].paths)if(!known.has(path))paths.add(path);
    return Array.from(paths);
  },[activity.actions,known]);
  const paths=activity.live.length ? Array.from(new Set([...activity.live.flatMap(a=>a.paths).filter(p=>!known.has(p)),...historyPaths])) : historyPaths;
  const selectedTurn=target?.turn;
  const deferred=selectedTurn!==undefined && changes.records.some(r=>r.turn===selectedTurn && r.status==='deferred');
  useEffect(()=>{
    if(active && selectedTurn!==undefined && deferred)changes.loadTurn?.(selectedTurn);
  },[active,selectedTurn,deferred,changes.loadTurn]);
  const records=useMemo(()=>changes.records.filter(row=>row.status!=='deferred').sort((a,b)=>Number(b.turn===target?.turn)-Number(a.turn===target?.turn)),[changes.records,target?.turn]);
  const remaining=changes.records.length-records.length;
  const loading=records.some(row=>row.status==='loading');
  const related=paths.filter(match).sort((a,b)=>Number(b===target?.path)-Number(a===target?.path));
  const fileCount=known.size+paths.length;
  return <div className="inspect-files">
    <TestRunner runtime={runtime} zh={zh}/>
    {runtime.editor?.sessionId && <GitView key={JSON.stringify(['git',runtime.editor.sessionId,runtime.current?.cwd])}
      sessionId={runtime.editor.sessionId} zh={zh}/>}
    {runtime.editor?.sessionId && <LocalHistory key={JSON.stringify([runtime.editor.sessionId,runtime.current?.cwd])}
      sessionId={runtime.editor.sessionId} inspector={inspector} active={active}/>}
    {!!fileCount && <input type="search" aria-label={zh?'筛选文件':'Filter files'} placeholder={zh?'按文件名或路径筛选':'Filter by name or path'} value={query} onChange={e=>setQuery(e.target.value)}/>}
    {records.map(row=>{
      const value=row.summary;
      if(!value)return <p className="inspect-note" key={row.seq}>
        {row.status==='loading'?<><i className="media-spinner"/> {zh?'正在读取改动…':'Loading changes…'}</>:<>{zh?`第 ${row.turn} 轮的改动记录不可用。`:`Turn ${row.turn} change record unavailable.`} <button onClick={changes.retry}>{zh?'重试':'Retry'}</button></>}
      </p>;
      const files=value.files.map((file,index)=>({file,index})).filter(({file})=>match(absolutePath(file.path,value.cwd)));
      if(!files.length && query)return null;
      return <section key={row.seq} className="file-turn-group">
        <h3>{zh?`第 ${row.turn} 轮 · ${value.total} 个文件`:`Turn ${row.turn} · ${value.total} file${value.total===1?'':'s'}`}<Counts added={value.added} deleted={value.deleted}/></h3>
        {files.map(({file,index})=><FileChange key={index} {...{changes,inspector,file,index}} record={row}/>)}
        {value.total>value.files.length && <p className="inspect-note">{zh?`仅列出前 ${value.files.length} 个文件`:`Only ${value.files.length} files listed`}</p>}
      </section>;
    })}
    {!!remaining && <button type="button" className="inspect-more" onClick={changes.loadMore}>
      {zh?'加载更早的改动（剩余 '+remaining+' 轮）':'Load earlier changes ('+remaining+' remaining)'}
    </button>}
    {!changes.records.length && <p className="inspect-note">{zh?'本轮没有可用的文件改动记录。':'No file change record is available for this turn.'}</p>}
    {!!related.length && <section><h3>{zh?'操作涉及的其他文件':'Other files in activity'}<small>{related.length}</small></h3>{related.slice(0,limit).map(path=><FilePath path={path} inspector={inspector} key={path}/>)}
      {related.length>limit && <button className="inspect-more" onClick={()=>setLimit(n=>n+60)}>{zh?'显示更多文件':'Show more files'}</button>}
    </section>}
    {query && !loading && !related.length && ![...known].some(match) && <p className="inspect-note">{remaining
      ? (zh?'已加载的改动中没有匹配文件，可继续加载早期改动。':'No matches in loaded changes. Try loading earlier turns.')
      : (zh?'没有匹配的文件。':'No files match.')}</p>}
  </div>;
}
function ActivityView({runtime,inspector,t}:{runtime:Runtime;inspector:Inspector;t:Translate}) {
  const zh=inspector.lang.startsWith('zh');
  const {live,actions}=runtime.activity;
  const plan=useMemo(()=>{
    for(let i=actions.length-1;i>=0;i--)if(actions[i].todos.length && actions[i].state==='done')return actions[i];
  },[actions]);
  const [limit,setLimit]=useState(60);
  const [stage,setStage]=useState<number|'all'>('all');
  // A long task is reviewed stage by stage: each turn keeps its own activity.
  const turns=useMemo(()=>Array.from(new Set(actions.map(a=>a.turn).filter((turn):turn is number=>turn!=null))).sort((a,b)=>a-b),[actions]);
  const shown=useMemo(()=>stage==='all'?actions:actions.filter(a=>a.turn===stage),[actions,stage]);
  const done=plan?.todos.filter(item=>item.status==='completed').length??0;
  const remaining=plan?plan.todos.length-done:0;
  return <>
    <div className="inspect-current"><span className="inspect-dot" data-active={!!runtime.phase}/>
      {runtime.phase?t(runtime.phase):zh?'当前没有运行中的操作':'No active operation'}
    </div>
    {live.map(a=><ActionDetail key={a.key} action={a} inspector={inspector} expanded/>)}
    {plan && <section><h3>{zh?'任务计划':'Task list'}<small>{done}/{plan.todos.length}</small></h3>
      <p className="inspect-note">{zh?`已完成 ${done} 项 · 未完成 ${remaining} 项`:`${done} completed · ${remaining} remaining`}</p>
      <Tasks action={plan}/></section>}
    <section><h3>{zh?'最近操作':'Recent activity'}<small>{shown.length}</small></h3>
      {turns.length>1 && <div className="inspect-stages" role="group" aria-label={zh?'阶段':'Stages'}>
        <button type="button" aria-pressed={stage==='all'} onClick={()=>{setStage('all');setLimit(60);}}>{zh?'全部':'All'}</button>
        {turns.map(turn=><button key={turn} type="button" aria-pressed={stage===turn} onClick={()=>{setStage(turn);setLimit(60);}}>{zh?`第 ${turn} 轮`:`Turn ${turn}`}</button>)}
      </div>}
      {!shown.length && <p className="inspect-note">{zh?'运行命令、搜索或查看文件后会在这里显示。':'Commands, searches and file access appear here.'}</p>}
      {shown.slice(-limit).reverse().map(a=><ActionDetail key={a.key} action={a} inspector={inspector}/>)}
      {shown.length>limit && <button className="inspect-more" onClick={()=>setLimit(n=>n+60)}>{zh?'加载更早的操作':'Load earlier activity'}</button>}
    </section>
  </>;
}
const tabs=[['activity',PulseIcon,'活动','Activity'],['files',FilesIcon,'文件','Files'],['background',TerminalWindowIcon,'后台','Jobs'],['usage',ChartPieSliceIcon,'用量','Usage']] as const;
export function InspectorPanel({inspector,runtime,t,compact,active,onTerminal,onAgent}:{inspector:Inspector;runtime?:Runtime;t:Translate;compact:boolean;active:boolean;
  onTerminal?(id:string):void;onAgent?(id:string):void}) {
  const lang=inspector.lang,zh=lang.startsWith('zh'),target=inspector.target;
  if(!target)return null;
  const label=zh?'会话详情':'Conversation details';
  const select=(tab:PanelTab)=>inspector.open({tab});
  const inner=<>
    <header><h2>{label}</h2><IconButton icon={XIcon} label={zh?'关闭详情':'Close details'} onClick={inspector.close}/></header>
    <nav aria-label={label}>{tabs.map(([tab,Icon,cn,en])=><button type="button" aria-label={zh?cn:en} key={tab} aria-pressed={target.tab===tab} onClick={()=>select(tab)}>
      <Icon size={15}/><span>{zh?cn:en}</span>{tab==='background' && !!runtime?.background?.running && <small>{runtime.background.running}</small>}
    </button>)}</nav>
    <div className="inspect-body" key={`${runtime?.current?.id}-${target.tab}-${target.turn??''}`}>
      {!runtime ? <p className="inspect-note">{zh?'打开已有会话或发送第一条消息，即可查看详情。':'Open a conversation or send a message to see details.'}</p> :
        target.tab==='activity'?<ActivityView {...{runtime,inspector,t}}/>:target.tab==='files'?<FilesView {...{runtime,inspector,active}}/>:
        target.tab==='background'?<BackgroundJobs background={runtime.background} lang={lang} onTerminal={onTerminal} onAgent={onAgent}/>:<UsageDetails usage={runtime.usage} t={t} lang={lang}/>}
    </div>
  </>;
  return compact?<Dialog className="inspector inspector-drawer" label={label} dismiss={inspector.close} active={active}>{inner}</Dialog>:
    <aside className="inspector" aria-label={label}>{inner}</aside>;
}
