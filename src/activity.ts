import type { Thought } from './thought';
import type { Message, Transcript } from './session';

export type RecordData = Record<string, unknown>;
export type ToolCall = {
  name:string; callId?:string; turn?:number; time?:number; callTime?:number|null; phase?:string;
  kind?:string; seq?:number; isError?:boolean; error?:{name?:string;code?:string;reason?:string};
  args?:unknown; argsRaw?:string; call?:{name?:string;argsRaw?:string}|null; meta?:unknown;
  subCalls?:readonly ToolCall[]; content?:readonly {type?:string;text?:string}[];
};
export type ActivityKind = 'read'|'write'|'edit'|'find'|'command'|'plan'|'web'|'fetch'|'present'|'agent'|'job'|'other';
export type SourceLink = {title:string;url:string;snippet?:string};
export type Activity = {
  key:string; turn?:number; kind:ActivityKind; tool:string; state:'preparing'|'running'|'done'|'error'|'stopped';
  time?:number; duration?:number; detail:string; paths:readonly string[]; dir?:string; command?:string;
  output?:string; sources:readonly SourceLink[]; todos:readonly {text:string;status:string}[]; line?:number; pattern?:string;
};
type ActionGroup = {kind:'actions';actions:Activity[];key:string;turn?:number};
export type TimelineEntry = {kind:'message';message:Message}|ActionGroup|Thought|{kind:'stopped';key:string};
export type EventRecord = {type:string;seq:number;time?:number;data?:{turn?:number}};
export type EventWindow = {
  entries:readonly {type:string;event:EventRecord}[];hasMore?:boolean;revision?:number;
  change?:{kind:string;entries?:readonly {type:string}[]};
};
export type PanelTab='activity'|'files'|'background'|'usage';
export type PanelTarget = {tab:PanelTab;turn?:number;path?:string;action?:string};
export type Inspector = {target?:PanelTarget;open(target:PanelTarget):void;close():void;edit(path:string,initialDraft?:string):void;lang:string};
const text=(v:unknown)=>typeof v==='string'?v.trim():'';
const record=(x:unknown):RecordData=>x && typeof x==='object' && !Array.isArray(x)?x as RecordData:{};
function parse(source:string) {try {return record(JSON.parse(source));}catch{return {};}}
export const short=(s:string,length=130)=>s.length>length?s.slice(0,length-1)+'…':s;
export const filename=(s:string)=>s.split(/[\\/]/).filter(Boolean).pop() || s;
export function absolutePath(path:string,dir?:string) {
  const value=path.trim();
  if(!dir || /^(?:[A-Za-z]:[\\/]|[\\/]|~)/.test(value)) return value;
  const win=/^(?:[a-z]:|\\\\)/i.test(dir);
  const split=(s:string)=>s.replace(/\\/g,'/').split('/');
  const parts=split(dir.replace(/[\\/]+$/,''));
  for(const part of split(value)) {
    if(!part || part==='.') continue;
    if(part==='..') {if(parts.length>1)parts.pop();} else parts.push(part);
  }
  return parts.join(win?'\\':'/') || dir;
}
// Keep credentials out of previews and the copy-command action, including URLs.
export function cleanDetail(value:string) {
  return value.replace(/(https?:\/\/)[^\s/]+@/gi,'$1***@')
    .replace(/(\b(?:bearer|basic)\s+)[^\s'";]+/gi,'$1••••')
    .replace(/((?:pass(?:word|wd)?|(?:access[_-]?)?token|api[_-]?key|authorization|secret)\b["']?\s*(?:[:=]|\s)\s*)(?:"[^"]*"|'[^']*'|[^\s;&,]+)/gi,'$1••••');
}
export function webUrl(value:string) {
  try {const url=new URL(value);return ['https:','http:'].includes(url.protocol) && !url.username && !url.password?url.href:'';}catch{return '';}
}
// A long session has thousands of tool calls, most without tasks or sources.
const emptyList: readonly never[] = Object.freeze([]);
const categories:Partial<Record<string,ActivityKind>>={
  read:'read',read_image:'read',read_file:'read',readfile:'read',view:'read',write:'write',write_file:'write',edit:'edit',edit_file:'edit',multiedit:'edit',apply_patch:'edit',str_replace_editor:'edit',glob:'find',grep:'find',
  pwsh:'command',bash:'command',exec_command:'command',run_code:'command',cua_run_code:'command',write_stdin:'command',
  web_search:'web',websearch:'web',web_fetch:'fetch',webfetch:'fetch',present:'present',todo_write:'plan',todowrite:'plan',create_goal:'plan',update_goal:'plan',get_goal:'plan',
  subagent:'agent',subagent_fork:'agent',send_message:'agent',list_agents:'agent',wait_agent:'agent',job_list:'job',job_output:'job',job_kill:'job',
};
function sourcesFrom(meta:unknown,output:string,requested:string) {
  const result:SourceLink[]=[];
  const add=(url:string,title='',snippet='')=>{
    if(!url || result.length>=30)return;
    const href=webUrl(url);
    if(!href || result.some(s=>s.url===href))return;
    result.push({url:href,title:short(title || new URL(href).hostname,180),snippet:short(snippet,400)});
  };
  const data=record(meta);
  if(Array.isArray(data.sources))for(const item of data.sources){
    const s=record(item);
    add(text(s.url),text(s.title),text(s.snippet));
    if(result.length>=30)break;
  }
  if(requested) add(requested,text(data.title));
  if(!result.length) for(const m of output.matchAll(/https?:\/\/[^\s<>"'`\])，。]+/gi)) add(m[0]);
  return result;
}
function readArguments(row:ToolCall) {
  const args=record(row.args),raw=row.call?.argsRaw ?? row.argsRaw;
  // The sealed view exposes individual fields. For older clients, parse the
  // completed call only on demand. Never display raw model or system prompts.
  let fallback:RecordData|undefined;
  return (key:string):unknown=>{
    if(typeof args.has==='function' && typeof args.value==='function'){
      try {
        if(!args.has(key)) return;
        if(typeof args.textPrefix==='function' && key!=='input') {
          const prefix=args.textPrefix(key,key==='command'?8000:2048);
          if(prefix!==undefined)return prefix;
        }
        return args.value(key);
      } catch{return;}
    }
    if(Object.prototype.hasOwnProperty.call(args,key))return args[key];
    if(!raw || raw.length>4000000)return;
    fallback ??= parse(raw);
    return fallback[key];
  };
}
export function describeCall(row:ToolCall,cwd?:string,turn?:number,body?:string):Activity {
  const tool=row.name || row.call?.name || '',id=tool.toLowerCase().replace(/^functions\./,'');
  const kind=(Object.prototype.hasOwnProperty.call(categories,id)?categories[id]:undefined) ?? (id.startsWith('terminal_')?'command':id.endsWith('_inspect')?'find':'other');
  const get=readArguments(row),field=(...keys:string[])=>{for(const key of keys){const v=text(get(key));if(v)return v;}return '';};
  const result=row.kind==='tool-result' || row.kind==='command';
  const output=body ?? row.content?.filter(p=>p.type==='text').map(p=>p.text).join('\n') ?? '';
  let paths:string[]|undefined;
  function append(path:string){
    if(!path || /[\r\n\0]/.test(path) || path.length>4096)return;
    const value=absolutePath(path,cwd);
    if (!paths) paths=[value];
    else if (!paths.includes(value)) paths.push(value);
  }
  if(['read','write','edit','present'].includes(kind))append(field('file_path','filePath','path','filename'));
  if(id==='apply_patch')for(const match of field('input','patch').matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\r?$/gm)) append(match[1]);
  if(kind==='present') {const files=get('files');if(Array.isArray(files))for(const file of files)append(text(record(file).path));}
  if(!paths && ['read','write','edit'].includes(kind)) append(output.match(/<path>([^\n<]+)<\/path>/i)?.[1]||'');
  const todos=get('todos');
  const tasks=Array.isArray(todos)?todos.map(v=>({text:text(record(v).content),status:text(record(v).status)})).filter(v=>v.text):emptyList;
  const command=kind==='command'?cleanDetail(field('command','cmd','code')).slice(0,8000):'';
  const queries=get('queries'), url=field('url');
  const pattern=field('pattern','glob','include');
  const dir=field('workdir','cwd','workDir',...(kind==='find'?['path']:[]));
  let detail=field('description','title');
  if(kind==='web') detail=Array.isArray(queries)?queries.map(text).filter(Boolean).join(' · '):field('query');
  if(kind==='fetch')detail=url;
  if(kind==='find')detail=pattern || text(record(get('query')).method) || field('query');
  if(kind==='plan')detail=tasks.find(task=>task.status==='in_progress')?.text || field('objective','action');
  if(kind==='job')detail=field('job_id','id','description');
  if(kind==='agent' && !detail)detail=field('name','agent');
  if(!detail && !paths)detail=command || field('action','name','target');
  const line=get('offset');
  const stopped=row.error?.name==='AbortError'||/^(?:TOOL_ABORTED(?:_BEFORE_DISPATCH)?|INTERRUPTED|CANCELLED|CANCELED|ABORTED)$/.test(row.error?.code??'');
  const message=row.isError && !output?row.error?.reason || row.error?.code:output;
  return {key:row.callId||`${tool}-${row.seq??row.time}`,tool,kind,turn:row.turn??turn,
    state:stopped?'stopped':row.isError?'error':result?'done':row.phase==='preparing'?'preparing':'running',
    time:row.time,duration:result && row.time!=null && row.callTime!=null?Math.max(0,row.time-row.callTime):undefined,
    detail:cleanDetail(short(detail.replace(/\s+/g,' '),280)),paths:paths??emptyList,dir:dir?absolutePath(dir,cwd):kind==='command'||kind==='find'?cwd:undefined,
    command,output:message?cleanDetail(short(message,24000)):undefined,pattern,todos:tasks,
    line:kind==='read'&&typeof line==='number'&&line>0?line:undefined,
    sources:kind==='web'||kind==='fetch'?sourcesFrom(row.meta,output.slice(0,65536),url):emptyList};
}

const verbs:Record<ActivityKind,[string,string,string,string]>={
  read:['已阅读','正在阅读','Read','Reading'],write:['写入了','正在写入','Wrote','Writing'],edit:['编辑了','正在编辑','Edited','Editing'],
  find:['查找了','正在查找','Searched for','Finding'],command:['运行了','正在运行','Ran','Running'],plan:['更新了任务计划','正在更新任务计划','Updated task list','Updating task list'],
  web:['联网搜索了','正在联网搜索','Searched the web for','Searching the web for'],fetch:['查阅了网页','正在查阅网页','Opened','Opening'],present:['提供了','正在整理','Shared','Preparing'],
  agent:['处理了子任务','正在处理子任务','Handled a subtask','Working on a subtask'],job:['查看了后台任务','正在查看后台任务','Checked background task','Checking background task'],
  other:['已使用','正在使用','Used','Using'],
};
const specials:Record<string,[string,string]>={get_goal:['查看目标','Review goal'],update_goal:['更新目标','Update goal'],create_goal:['设定目标','Set goal'],list_agents:['查看子任务','List agents'],send_message:['发送任务消息','Send task message'],wait_agent:['等待子任务','Wait for subtask'],job_kill:['停止后台任务','Stop background job'],job_output:['读取后台输出','Read background output'],cordis_inspect:['检查宿主接口','Inspect host API'],plugin_manager:['管理插件','Manage plugin'],skill:['加载技能','Load skill'],ask_user_question:['请求确认','Request confirmation'],load_workspace_dependencies:['检查工作区依赖','Check workspace dependencies']};
export function actionLabel(a:Activity,zh:boolean,compact=false) {
  const active=a.state==='running'||a.state==='preparing';
  const special=Object.prototype.hasOwnProperty.call(specials,a.tool)?specials[a.tool][zh?0:1]:undefined;
  const verb=verbs[a.kind][(zh?0:2)+(active?1:0)];
  const tool=a.tool.replace(/^functions\./,'') || (zh?'工具':'tool');
  if(a.state==='preparing')return zh?'正在准备工具':'Preparing tool';
  const path=a.paths[0];
  const label=path?`${compact?filename(path):path}${a.line?`:${a.line}`:''}${a.paths.length>1?` +${a.paths.length-1}`:''}`:a.detail;
  if(a.state==='stopped')return (zh?'已停止 · ':'Stopped · ')+(label || special || tool);
  if(a.state==='error')return (zh?'未完成 · ':'Failed · ')+(label || special || tool);
  if(special && !(active && a.kind==='other'))return special+(label?' '+label:'');
  if(a.kind==='other')return verb+' '+tool+(label && label!==tool?' · '+label:'');
  if(!label && ['read','write','edit','find','fetch','command'].includes(a.kind))
    return (zh?(active?'正在使用 ':'已使用 '):(active?'Using ':'Used '))+tool;
  if(a.kind==='command' && a.detail && a.detail!==a.command)return `${active?(zh?'正在执行':'Running'):(zh?'已执行':'Completed')} · ${a.detail}`;
  return `${verb}${label?' '+label:''}`;
}
export function summaryLabel(items:Activity[],zh:boolean) {
  if(items.length===1)return actionLabel(items[0],zh,true);
  let errors=0,stopped=0;
  const counts=new Map<ActivityKind,number>();
  for(const a of items){
    counts.set(a.kind,(counts.get(a.kind)??0)+1);
    if(a.state==='error')errors++;
    if(a.state==='stopped')stopped++;
  }
  const names:Record<ActivityKind,[string,string]>={read:['次读取','read'],edit:['次编辑','edit'],write:['次写入','write'],find:['次查找','search'],web:['次联网搜索','web search'],fetch:['个网页','page'],command:['条命令','command'],plan:['次计划更新','plan update'],present:['次文件交付','delivery'],job:['次后台操作','job action'],agent:['次子任务操作','agent action'],other:['次操作','action']};
  const parts=[...counts].slice(0,3).map(([kind,n])=>zh?`${n} ${names[kind][0]}`:`${n} ${names[kind][1]}${n===1?'':/search$/.test(names[kind][1])?'es':'s'}`);
  if(counts.size>3)parts.push(zh?`共 ${items.length} 项`:`${items.length} total`);
  if(stopped)parts.push(zh?`${stopped} 项停止`:`${stopped} stopped`);
  if(errors)parts.push(zh?`${errors} 项失败`:`${errors} failed`);
  return parts.join(zh?'，':', ');
}
export function activityOf(chat:Transcript|undefined,messages:Message[],cwd?:string,thoughts?:ReadonlyMap<number,Thought>) {
  const actions:Activity[]=[],live:Activity[]=[],entries:TimelineEntry[]=[];
  const byKey=new Map<string,Message>();
  for(const m of messages)byKey.set(m.key,m);
  const seen=new Set<string>();
  let turn:number|undefined;
  for(const row of chat?.nodes??[]){
    if(row.kind==='user'||row.kind==='steering')turn=undefined;
    if(row.turn!=null)turn=row.turn;
    const key=`${row.kind}:${row.seq}`,message=byKey.get(key);
    if(row.kind==='assistant'){
      const thought=thoughts?.get(row.seq);
      if(thought)entries.push(thought);
      if(message)entries.push({kind:'message',message});
      if(row.interrupted)entries.push({kind:'stopped',key:'stopped:'+row.seq});
    } else if(row.kind==='turn-error' && row.code==='INTERRUPTED'){
      if(entries[entries.length-1]?.kind!=='stopped')entries.push({kind:'stopped',key});
    } else if(row.kind==='tool-result'||row.kind==='command'){
      const group:Activity[]=[];
      if(row.kind==='command') {
        const action=describeCall({...row,name:row.name||'',isError:row.outcome?.kind==='error'},cwd,turn,message?.content);
        if(row.outcome===null)action.state='running';
        group.push(action);
      } else appendCall(row,group,seen,cwd,turn,message?.content);
      const previous=entries[entries.length-1];
      if(group.length) {
        actions.push(...group);
        if(previous?.kind==='actions' && previous.turn===turn)
          previous.actions.push(...group);
        else entries.push(actionGroup(group,previous,turn));
      }
      if(message?.media?.length)entries.push({kind:'message',message:{...message,name:undefined,content:''}});
    } else if(message)entries.push({kind:'message',message});
    byKey.delete(key);
  }
  for(const message of byKey.values()) entries.push({kind:'message',message});
  const history={entries,actions,live,seen,turn};
  return chat?.runningCalls.length ? withStream(history,[],chat.runningCalls,cwd) : history;
}
export type ActivityFeed = {entries:TimelineEntry[];actions:Activity[];live:Activity[];seen:ReadonlySet<string>;turn?:number};

function appendCall(row:ToolCall,group:Activity[],seen:Set<string>,cwd?:string,turn?:number,body?:string,settled?:ReadonlySet<string>) {
  const current=row.turn??turn;
  if(row.callId){
    const id=(current??'')+':'+row.callId;
    if(seen.has(id)||settled?.has(id))return;
    seen.add(id);
  }
  const action=describeCall(row,cwd,current,body);
  if(!row.callId && row.seq==null)action.key+='-'+group.length;
  group.push(action);
  for(const child of row.subCalls??[])appendCall(child,group,seen,cwd,current,undefined,settled);
}

// Anchor a group to its preceding message so parallel results can settle in
// any order without remounting a disclosure the reader just opened.
function actionGroup(actions:Activity[],previous?:TimelineEntry,turn?:number):ActionGroup {
  const anchor=previous?.kind==='message'?(previous.message.stepKey??previous.message.key):previous?.key;
  return {kind:'actions',key:'actions:'+(anchor??actions[0].key),turn,
    // Do not retain the spare capacity of a push-grown array for every single tool.
    actions:actions.length===1?[actions[0]]:actions};
}
export function withStream(history:ActivityFeed,tail:Message[],calls:readonly ToolCall[],cwd?:string,thought?:Thought):ActivityFeed {
  if(!tail.length && !calls.length && !thought)return history;
  const extra:TimelineEntry[]=[];
  if(thought)extra.push(thought);
  const stream=tail.find(m=>m.key==='stream');
  if(stream)extra.push({kind:'message',message:stream});
  const live:Activity[]=[];
  let merged:ActionGroup|undefined;
  if(calls.length){
    const seen=new Set<string>();
    for(const row of calls)appendCall(row,live,seen,cwd,history.turn,undefined,history.seen);
  }
  if(live.length){
    const previous=extra[extra.length-1]??history.entries[history.entries.length-1],turn=live[0].turn;
    if(previous?.kind==='actions' && previous.turn===turn)
      merged={...previous,actions:previous.actions.concat(live)};
    else extra.push(actionGroup(live,previous,turn));
  }
  for(const message of tail)if(message!==stream)extra.push({kind:'message',message});
  if(!merged && !extra.length)return history;
  // Concatenate once. Pushing onto a sliced 7,500-row history would force a
  // second allocation and copy whenever the next token arrives.
  const entries=history.entries.concat(extra);
  if(merged)entries[history.entries.length-1]=merged;
  return {...history,entries,live};
}
export const searchRequest=(value:string,zh:boolean)=>`${value.trim()}\n\n${zh?'请先调用 web_search 联网搜索，按需用 web_fetch 核查原文，并在回答中附上可点击的来源链接。如当前无法搜索，请明确说明。':'Search the web with web_search first. Check original pages using web_fetch as needed and cite clickable source links. Say if search is unavailable.'}`;
