import {useState, type ReactNode} from 'react';
import {ClockIcon, XIcon} from '@phosphor-icons/react';
import type {Selection} from '../session';
import type {Translate} from '../locale';
import {draftUsage, type TokenCounts, type TurnUsage, type UsageSnapshot} from '../usage';
import {Dialog, IconButton} from './Controls';

type LocaleProps={t:Translate; lang?:string};
type UsageProps=LocaleProps & {usage?:UsageSnapshot; blank?:boolean; loading?:boolean; selection?:Selection};
type TurnProps=LocaleProps & {turn?:TurnUsage; added?:number|null; removed?:number|null};
const dash='—';
const number=new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
const human=(n?:number|null)=>typeof n==='number' && Number.isFinite(n) ? number.format(n) : dash;
const short=(n?:number)=>n===undefined ? dash : n>=1e9 ? `${human(n/1e9)}B` : n>=1e6 ? `${human(n/1e6)}M` : n>=1e3 ? `${human(n/1e3)}K` : human(n);
const pct=(n?:number)=>n===undefined ? dash : n>0 && n<0.1 ? '<0.1%' :
  n>99.9 && n<100 ? '>99.9%' : n>100 && n<100.05 ? '>100%' : `${human(n)}%`;
const hit=(data:TokenCounts)=>pct(data.cacheHitRate===undefined ? undefined : data.cacheHitRate*100);
const zh=({lang,t}:LocaleProps)=>lang ? lang.startsWith('zh') : t('usage')==='用量';
const projected=(u:UsageSnapshot)=>u.projectedTokens!==undefined && u.pressureTokens!==u.projectedTokens;
const display=({blank,usage,selection}:UsageProps)=>blank || !usage ? draftUsage(usage,selection) : usage;

export function elapsed(ms:number|undefined,cn:boolean) {
  if(ms===undefined || ms<0 || !Number.isFinite(ms)) return dash;
  if(ms<1000) return `${human(ms)} ms`;
  if(ms<59950) return `${human(ms/1000)}${cn?' 秒':'s'}`;
  const seconds=Math.round(ms/1000);
  const hrs=Math.floor(seconds/3600),mins=Math.floor(seconds/60)%60,secs=seconds%60;
  return `${hrs ? hrs+(cn?' 小时 ':'h ') : ''}${mins}${cn?' 分':'m'}${secs?` ${secs}${cn?' 秒':'s'}`:''}`;
}
function Pair({name,children}:{name:string;children:ReactNode}) {
  return <div className="usage-row"><dt>{name}</dt><dd>{children}</dd></div>;
}
function ModelRows({value,cn}:{value:TurnUsage|UsageSnapshot;cn:boolean}) {
  return <>
    <Pair name={cn?'模型':'Model'}>{value.model ?? dash}</Pair>
    <Pair name={cn?'提供商':'Provider'}>{value.provider ?? dash}</Pair>
  </>;
}
function TokenRows({data,cn}:{data:TokenCounts;cn:boolean}) {
  return <dl className="usage-rows">
    <Pair name={cn?'总 Token':'Total tokens'}>{human(data.totalTokens)}</Pair>
    <Pair name={cn?'输入':'Input'}>{human(data.inputTokens)}</Pair>
    <Pair name={cn?'未缓存输入':'Uncached input'}>{human(data.uncachedInputTokens)}</Pair>
    <Pair name={cn?'缓存读取':'Cache reads'}>{human(data.cacheReadTokens)}</Pair>
    <Pair name={cn?'缓存写入':'Cache writes'}>{human(data.cacheWriteTokens)}</Pair>
    <Pair name={cn?'缓存命中率':'Cache hit rate'}>{hit(data)}</Pair>
    <Pair name={cn?'输出':'Output'}>{human(data.outputTokens)}</Pair>
  </dl>;
}
function Ring({percent}:{percent?:number}) {
  const used=Math.max(0,Math.min(100,percent ?? 0));
  return <svg className="usage-ring" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="8" stroke="var(--edge)" strokeWidth="3"/>
    {used>0 && <circle transform="rotate(-90 10 10)" cx="10" cy="10" r="8" pathLength="100" stroke={used>=90?'var(--danger)':'currentColor'} strokeWidth="3" strokeDasharray={`${used} ${100-used}`}/>}
  </svg>;
}
function ContextRows({usage:u,cn}:{usage:UsageSnapshot;cn:boolean}) {
  return <>
    <dl className="usage-rows"><ModelRows value={u} cn={cn}/>
      <Pair name={cn?'上下文窗口':'Context window'}>{human(u.contextWindow)}</Pair>
      <Pair name={cn?'上次请求输入':'Last request input'}>{human(u.pressureTokens)}</Pair>
      {projected(u) && <Pair name={cn?'下次请求预计输入':'Estimated next input'}>{human(u.projectedTokens)}</Pair>}
      <Pair name={cn?'上下文占用':'Context used'}>{u.contextPercent!==undefined && projected(u) ? '≈ ' : ''}{pct(u.contextPercent)}</Pair>
    </dl>
    {u.modelChanged && <p className="usage-note">{cn?'已切换模型。上下文数据来自最近一次请求。':'Model changed. Context figures reflect the last request.'}</p>}
    {u.contextPercent===undefined && <p className="usage-note">{cn?'收到模型用量和窗口上限后会显示占比。':'The percentage appears when usage and the window size are available.'}</p>}
  </>;
}
function ActivityRows({usage:u,cn}:{usage:UsageSnapshot;cn:boolean}) {
  const loaded=cn?'（已加载）':' (loaded)';
  const scope=u.partialHistory ? loaded : '';
  const suffix=(key:string)=>u.loadedOnly?.includes(key) ? loaded : '';
  return <><dl className="usage-rows">
    <Pair name={(cn?'轮次':'Turns')+suffix('turnCount')}>{human(u.turnCount)}</Pair>
    <Pair name={(cn?'已结束步骤':'Closed steps')+suffix('steps')}>{human(u.steps)}</Pair>
    <Pair name={(cn?'模型调用':'Model calls')+scope}>{human(u.modelCalls)}</Pair>
    <Pair name={(cn?'已用模型数':'Distinct models')+scope}>{u.usedModels?.length || dash}</Pair>
    {!!u.usedModels?.length && <Pair name={(cn?'已使用的模型':'Models used')+scope}>{u.usedModels.map((name,i)=><div key={i}>{name}</div>)}</Pair>}
    <Pair name={(cn?'工具调用':'Tool calls')+scope}>{human(u.toolCalls)}</Pair>
    <Pair name={(cn?'模型累计用时':'Total model time')+suffix('llmMs')}>{elapsed(u.llmMs,cn)}</Pair>
    <Pair name={(cn?'工具累计用时':'Total tool time')+suffix('toolMs')}>{elapsed(u.toolMs,cn)}</Pair>
    <Pair name={(cn?'平均首个 Token 延迟':'Average first token')+suffix('ttftMs')}>{elapsed(u.ttftMs,cn)}</Pair>
    <Pair name={(cn?'平均输出速度':'Average output speed')+suffix('tokensPerSecond')}>{u.tokensPerSecond===undefined ? dash : `${human(u.tokensPerSecond)} tokens/s`}</Pair>
  </dl>
  {u.tokensPerSecond!==undefined && <p className="usage-note">{cn
    ? `按 ${human(u.speedSamples)} 个有计时和输出记录的步骤计算，包含首个 Token 的等待时间，不含工具用时。`
    : `Based on ${human(u.speedSamples)} timed model ${u.speedSamples===1?'step':'steps'} with output counts. Includes first-token latency and excludes tool time.`}</p>}
  {!!u.toolMs && <p className="usage-note">{cn?'并行工具分别计时，累计用时可能超过实际经过的时间。':'Parallel tools are timed separately, so their total may exceed elapsed time.'}</p>}
  </>;
}
function SessionRows({usage:u,cn}:{usage:UsageSnapshot;cn:boolean}) {
  const tokens=u.totalTokens!==undefined || u.outputTokens!==undefined || u.uncachedInputTokens!==undefined
    || u.cacheReadTokens!==undefined || u.cacheWriteTokens!==undefined;
  const activity=u.turnCount!==undefined || u.steps!==undefined || u.modelCalls || u.toolCalls ||
    u.llmMs!==undefined || u.toolMs!==undefined || u.ttftMs!==undefined || u.tokensPerSecond!==undefined || u.usedModels?.length;
  return <>
    {tokens ? <TokenRows data={u} cn={cn}/> :
      <p className="usage-note">{cn?'暂无完整的会话 Token 用量。':'Session token totals are unavailable.'}</p>}
    {!!activity && <ActivityRows usage={u} cn={cn}/>}
  </>;
}
export function UsageDetails(props:UsageProps) {
  const u=display(props), cn=zh(props);
  return <div className="usage-details">
    <ContextRows usage={u} cn={cn}/>
    <SessionRows usage={u} cn={cn}/>
  </div>;
}

function Popup({label,title,className,children,body,t,align='left'}:LocaleProps & {
  label:string;title:string;className:string; children:ReactNode;body:ReactNode;align?:'right'|'left';
}) {
  const [anchor,setAnchor]=useState<HTMLButtonElement|null>(null);
  const close=()=>setAnchor(null);
  return <>
    <button className={className} type="button" aria-label={label} aria-description={title} title={title} aria-haspopup="dialog" aria-expanded={!!anchor}
      onKeyDown={event=>{if(event.key==='Escape' && anchor){event.preventDefault();event.stopPropagation();close();}}}
      onClick={event=>setAnchor(anchor ? null : event.currentTarget)}>{children}</button>
    {anchor && <Dialog className="usage-popover" label={label} anchor={anchor} align={align} modal={false} dismiss={close}>
      <header><h2>{label}</h2><IconButton label={t('closeWindow')} icon={XIcon} size={14} onClick={close}/></header>
      {body}
    </Dialog>}
  </>;
}
export function UsageTotals(props:UsageProps) {
  const u=display(props), cn=zh(props),label=cn?'会话用量':'Session usage';
  const cache=cn?'缓存命中率':'Cache hit rate';
  const note=props.loading ? (cn?'正在加载会话用量…':'Loading session usage…') :
    props.blank ? (cn?'发送第一条消息后，这里会显示本次会话的用量。':'Send your first message to see usage for this session.') : undefined;
  const title=u.totalTokens===undefined ? label : `${label} ${human(u.totalTokens)} tokens`+(u.cacheHitRate===undefined ? '' : ` · ${cache} ${hit(u)}`);
  return <Popup t={props.t} className="usage-totals" label={label} title={note ?? title}
    body={note ? <p className="usage-note">{note}</p> : <SessionRows usage={u} cn={cn}/>}>
    {note || u.totalTokens===undefined ? <span>{label}</span> : <>
      <span>{short(u.totalTokens)} <span className="usage-suffix">{cn?'Token':'tokens'}</span></span>
      {u.cacheHitRate!==undefined && <span className="usage-cache">{cn?'缓存':'Cache'} {hit(u)}</span>}
    </>}
  </Popup>;
}
export function ContextMeter(props:UsageProps) {
  const u=display(props),cn=zh(props),label=cn?'上下文用量':'Context usage';
  const percent=pct(u.contextPercent);
  const estimate=projected(u)?'≈ ':'';
  return <Popup t={props.t} className="context-meter" label={label} align="right"
    title={`${u.model ?? label} · ${estimate}${human(u.contextUsed)} / ${human(u.contextWindow)} tokens (${percent})`}
    body={<ContextRows usage={u} cn={cn}/>}>
    <Ring percent={u.contextPercent}/><span>{percent}</span>
  </Popup>;
}
export function TurnFooter(props:TurnProps) {
  const {turn,added,removed,t}=props;
  if(!turn) return null;
  const cn=zh(props), duration=elapsed(turn.elapsedMs,cn);
  const title=cn?`第 ${turn.turn} 轮用量`:`Turn ${turn.turn} usage`;
  const lines=cn?'代码行变更':'Line changes';
  const changes=<span className="turn-changes" aria-label={lines}><span>+{human(added)}</span><span>−{human(removed)}</span></span>;
  return <Popup t={t} className="turn-footer" label={title} title={`${turn.model ?? title} · ${duration} · ${human(turn.totalTokens)} tokens`}
    body={<><dl className="usage-rows">
      <ModelRows value={turn} cn={cn}/>
      <Pair name={cn?'本轮用时':'Elapsed'}>{duration}</Pair>
      <Pair name={cn?'模型调用':'Model calls'}>{human(turn.modelCalls)}</Pair>
      <Pair name={cn?'工具调用':'Tool calls'}>{human(turn.toolCalls)}</Pair>
      <Pair name={cn?'末次请求上下文':'Last request context'}>{human(turn.contextUsed)} / {human(turn.contextWindow)}</Pair>
      <Pair name={lines}>{changes}</Pair>
    </dl><TokenRows data={turn} cn={cn}/></>}>
    <ClockIcon size={14} aria-hidden="true"/><span>{duration}</span><span>{short(turn.totalTokens)} tokens</span>{changes}
  </Popup>;
}
