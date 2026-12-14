import { useEffect, useId, useRef, useState } from 'react';
import { ArrowSquareOutIcon, CaretDownIcon, CheckCircleIcon, CircleDashedIcon, CirclesThreeIcon,
  ClockIcon, MinusCircleIcon, TerminalWindowIcon, WarningCircleIcon, XCircleIcon } from '@phosphor-icons/react';
import { elapsedMs, inProgress, progressPercent, useJobOutput, type BackgroundRow, type BackgroundState } from '../background';

const en = {
  running:'Running', stopping:'Stopping', completed:'Completed', failed:'Failed', killed:'Canceled', inactive:'Idle', external:'External', unknown:'Status unavailable',
  job:'Background job', agent:'Subagent', terminal:'Terminal', terminals:'Terminals', active:'In progress', settled:'Other tasks',
  opened:'Open', closed:'Exited', elapsed:'Elapsed', activeTime:'Active time', exit:'Exit code', model:'Last model', next:'Next model',
  tokens:'Tokens', folder:'Directory', control:'Controlled by', person:'You', assistant:'Agent', name:'Name', id:'ID',
  empty:'No background tasks in this conversation.', noSession:'Open a conversation to see its background tasks.',
  missing:'Background activity is unavailable in this session.', incomplete:'Some activity could not be loaded.',
  openTerminal:'Open terminal', openAgent:'Open subagent chat', openFailed:'Unable to open this item.',
  loading:'Loading tasks…', waiting:'Waiting for output…', unavailable:'Output unavailable.', stopped:'Output stream interrupted.',
  output:'Output', noOutput:'No retained output.', gap:'Earlier output is no longer available.', retry:'Retry',
  externalNote:'DSH does not report the status of this external task.',
};
const zh:typeof en = {
  running:'运行中', stopping:'正在停止', completed:'已完成', failed:'失败', killed:'已取消', inactive:'空闲', external:'外部任务', unknown:'状态未知',
  job:'后台任务', agent:'子代理', terminal:'终端', terminals:'终端', active:'进行中', settled:'其他任务',
  opened:'已打开', closed:'已退出', elapsed:'已用时间', activeTime:'运行时长', exit:'退出码', model:'最近使用模型', next:'下次使用模型',
  tokens:'令牌数', folder:'工作目录', control:'控制方', person:'你', assistant:'智能体', name:'名称', id:'编号',
  empty:'当前会话暂无后台任务。', noSession:'打开会话后可查看后台任务。',
  missing:'当前会话无法提供后台任务信息。', incomplete:'部分任务状态暂时无法加载。',
  openTerminal:'打开终端', openAgent:'打开子代理会话', openFailed:'无法打开此项。',
  loading:'正在加载任务…', waiting:'等待输出…', unavailable:'暂时无法读取输出。', stopped:'输出流已中断。',
  output:'输出', noOutput:'没有保留的输出。', gap:'早期输出已不再保留。', retry:'重试',
  externalNote:'DSH 未提供该外部任务的运行状态。',
};

type Props = { background?: BackgroundState; lang?: string; onTerminal?(id:string):void; onAgent?(id:string):void };
type Item = { row:BackgroundRow; state:BackgroundState; text:typeof en };

function Duration({row}:{row:BackgroundRow}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(row.since===undefined) return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[row.since]);
  const ms=elapsedMs(row,now);
  if(ms==null || !Number.isFinite(ms)) return null;
  const seconds=Math.floor(ms/1000), hours=Math.floor(seconds/3600);
  const padded=(n:number)=>String(n).padStart(2,'0');
  return <time dateTime={`PT${seconds}S`}>{hours ? `${hours}:` : ''}{padded(Math.floor(seconds/60)%60)}:{padded(seconds%60)}</time>;
}

function JobOutput({row,state,text}:Item) {
  const {output,failed,retry}=useJobOutput(state,row.id);
  const box=useRef<HTMLPreElement>(null);
  const follow=useRef(true);
  useEffect(()=>{
    if (box.current && follow.current) box.current.scrollTop=box.current.scrollHeight;
  },[output?.text]);
  const error=failed || !!output?.error;
  return <div className="background-output">
    {output?.gapBefore && <p className="background-note">{text.gap}</p>}
    {output?.text && <pre ref={box} tabIndex={0} aria-label={text.output} onScroll={event=>{
      const el=event.currentTarget;
      follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<24;
    }}>{output.text}</pre>}
    {error ? <div className="background-error" role="alert">{failed ? text.unavailable : text.stopped}
      <button type="button" onClick={retry}>{text.retry}</button></div>
      : !output?.text && <p className="background-note" role="status">{output?.streaming===false ? text.noOutput : text.waiting}</p>}
  </div>;
}

function Task({row,state,text,expanded,toggle,onTerminal,onAgent}:Item & {expanded:boolean;toggle():void;onTerminal?(id:string):void;onAgent?(id:string):void}) {
  const contentId=useId();
  const [error,setError]=useState(false);
  const terminal=row.kind==='terminal', agent=row.kind==='agent';
  const live=inProgress(row);
  const status=terminal && row.status==='running' ? text.opened : terminal && row.status==='completed' ? text.closed : text[row.status];
  const Icon=terminal ? TerminalWindowIcon : row.status==='failed' ? WarningCircleIcon : row.status==='killed' ? XCircleIcon :
    live ? (agent ? CirclesThreeIcon : CircleDashedIcon) : row.status==='completed' ? CheckCircleIcon : MinusCircleIcon;
  // The workspace's own routes win; DSH's native panels stay a fallback.
  const action=terminal ? (onTerminal ?? state.openTerminal) : agent && row.mode!=='external' ? (onAgent ?? state.openAgent) : undefined;
  const percent=progressPercent(row.progress);
  return <li className="background-row" data-kind={row.kind} data-status={row.status}>
    <button type="button" className="background-toggle" aria-expanded={expanded} aria-controls={expanded ? contentId : undefined}
      onClick={()=>{setError(false);toggle();}} title={row.label}>
      <Icon className="background-symbol" size={16} aria-hidden/>
      <span className="background-title"><span className="truncate">{row.label}</span>
        <span className="background-subtitle"><span className="truncate">{row.kind==='job' ? row.source || text.job : agent ? text.agent : row.source || text.terminal}</span>
          <span>{status}</span>{!terminal && <Duration row={row}/>}</span>
      </span>
      <CaretDownIcon aria-hidden className="background-chevron" size={13}/>
    </button>
    {live && !terminal && <div className="background-progress">
      {row.progress && <div className="background-progress-text" title={row.progress}>{row.progress}</div>}
      <div role="progressbar" aria-label={row.label} aria-valuenow={percent} aria-valuetext={row.progress || status}>
        <i style={percent==null ? undefined : {width:`${percent}%`}}/>
      </div>
    </div>}
    {expanded && <div className="background-detail" id={contentId}>
      <div className="background-label">{row.label}</div>
      <dl>
        {agent && row.source && row.source!==row.label && <><dt>{text.name}</dt><dd>{row.source}</dd></>}
        {row.model?.model && <><dt>{row.nextModel ? text.next : text.model}</dt><dd>{row.model.model}{row.model.reasoningEffort && ` · ${row.model.reasoningEffort}`}</dd></>}
        {row.tokens!==undefined && <><dt>{text.tokens}</dt><dd>{row.tokens.toLocaleString()}</dd></>}
        {row.control && <><dt>{text.control}</dt><dd>{row.control==='agent' ? text.assistant : text.person}</dd></>}
        {row.cwd && <><dt>{text.folder}</dt><dd>{row.cwd}</dd></>}
        {row.exitCode!==undefined && <><dt>{text.exit}</dt><dd>{row.exitCode}</dd></>}
        <dt>{text.id}</dt><dd>{row.id}</dd>
      </dl>
      {row.detail && <p className="background-note">{row.detail}</p>}
      {row.mode==='external' && <p className="background-note">{text.externalNote}</p>}
      {row.kind==='job' && (row.output ? <JobOutput row={row} state={state} text={text}/> : <p className="background-note">{text.noOutput}</p>)}
      {action && <button type="button" className="background-open" onClick={()=>{
        try { action(row.id); } catch { setError(true); }
      }}><ArrowSquareOutIcon size={14}/>{terminal ? text.openTerminal : text.openAgent}</button>}
      {error && <div role="alert" className="background-error">{text.openFailed}</div>}
    </div>}
  </li>;
}

function Entries({state,text,onTerminal,onAgent}:{state:BackgroundState;text:typeof en;onTerminal?(id:string):void;onAgent?(id:string):void}) {
  const [selected,select]=useState<string>();
  const active=state.rows.filter(row=>row.kind!=='terminal' && inProgress(row));
  const other=state.rows.filter(row=>row.kind!=='terminal' && !inProgress(row));
  const terminals=state.rows.filter(row=>row.kind==='terminal');
  function group(label:string, rows:BackgroundRow[]) {
    if (!rows.length) return null;
    return <section className="background-group" aria-label={label}>
      <h3>{label}<span>{rows.length}</span></h3>
      <ul>{rows.map(row=><Task key={row.key} row={row} state={state} text={text} expanded={selected===row.key} onTerminal={onTerminal} onAgent={onAgent}
        toggle={()=>select(selected===row.key ? undefined : row.key)}/>)}</ul>
    </section>;
  }
  return <>
    {state.incomplete && <p className="background-error" role="status">{text.incomplete}</p>}
    {group(text.active,active)}
    {group(text.settled,other)}
    {group(text.terminals,terminals)}
  </>;
}

export function BackgroundJobs({background,lang='en',onTerminal,onAgent}:Props) {
  const text=lang.toLowerCase().startsWith('zh') ? zh : en;
  const notice=!background?.sessionId ? text.noSession : background.loading ? text.loading : background.unavailable ? text.missing :
    background.incomplete ? text.incomplete : text.empty;
  return <div className="background-jobs">
    {background?.rows.length ? <Entries key={background.sessionId} state={background} text={text} onTerminal={onTerminal} onAgent={onAgent}/>
      : <div className="background-empty" role="status"><ClockIcon size={22} aria-hidden/><span>{notice}</span>
        {background?.loading && <div role="progressbar" aria-label={notice}><i/></div>}
      </div>}
  </div>;
}
