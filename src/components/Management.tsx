import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {ArrowClockwiseIcon,CalendarBlankIcon,CaretRightIcon,CheckIcon,ClockIcon,MagnifyingGlassIcon,PauseIcon,PencilSimpleIcon,PlayIcon,PlugsIcon,PlusIcon,TrashIcon,XIcon} from '@phosphor-icons/react';
import {Dialog,IconButton,Picker} from './Controls';
import {ManagementError,toTiming,type Delivery,type ManagementPage,type ManagementService,type PluginRow,type Task,type TaskPatch,type TimingForm,type Target} from '../manage';

type Props={page:ManagementPage;service?:ManagementService;lang?:string;sessionId?:string;openSession?(id:string):void};
type Confirm={title:string;detail:string;danger?:boolean;apply:()=>Promise<string>};
const en={
  plugins:'Plugins',schedules:'Scheduled tasks',refresh:'Refresh',searchPlugins:'Search plugins or modules',searchTasks:'Search tasks or instructions',
  all:'All',enabled:'Enabled',disabled:'Disabled',active:'Active',paused:'Paused',ended:'Ended',errors:'Issues',
  enable:'Enable',disable:'Disable',protected:'Protected',readonly:'Read only',running:'Running',loading:'Loading…',more:'Load more',
  empty:'No plugins are listed.',emptySchedule:'No scheduled tasks yet.',noResults:'No matches. Try another search or filter.',
  module:'Module',entry:'Entry',bundle:'Bundle',phase:'Runtime',version:'Version',status:'Status',
  pluginHint:'This change applies to every session in the current DSH profile. Some features may become unavailable.',
  applied:'The plugin change was applied.',restart:'Saved. Restart DSH for this change to take effect.',
  create:'New task',edit:'Edit',cancel:'Cancel',save:'Save changes',createTask:'Create task',confirm:'Confirm',close:'Close',
  title:'Task name',instructions:'Instructions',when:'Frequency',at:'Once',after:'Once',every:'Fixed interval',daily:'Daily',weekly:'Weekly',cron:'Cron',rrule:'RRULE',
  time:'Time',date:'Date and time',zone:'Time zone',minutes:'Interval in minutes',days:'Days of the week',
  delivery:'Deliver to',session:'Current session',new_once:'One dedicated session',new:'A new session each time',keep:'Keep current setting',
  pause:'Pause',resume:'Resume',run:'Run now',remove:'Delete',next:'Next delivery',last:'Last delivery',target:'Destination',
  history:'Delivery history',emptyHistory:'No recorded deliveries.',open:'Open conversation',earlier:'Earlier deliveries',
  queued:'The request was queued.',saved:'Task updated.',created:'Task created.',deleted:'Task deleted.',
  deleteHint:'Deleting a task also removes its delivery history. This cannot be undone.',runHint:'Send the instructions now. The regular schedule stays unchanged.',
  pauseHint:'Future deliveries stop until you resume this task.',resumeHint:'Deliveries resume at the next available occurrence.',
  editorHint:'At each scheduled time, DSH sends these instructions as a new message. This can use model credits.',
  unavailable:'The management service is unavailable in this window.',permission:'This account cannot perform the action.',
  failed:'Could not complete the action.',conflict:'This item changed elsewhere. Refresh the list before trying again.',
  invalidTime:'Enter a valid future time or recurrence.',invalidTask:'Provide both a task name and instructions.',invalidZone:'Enter a valid IANA time zone.',invalidDays:'Select at least one day.',
  timeout:'The request timed out. Refresh to try again.',unknown:'No confirmation received. Refresh the list before trying again.',
  pending:'A run is already queued or in progress.',expired:'This task is no longer available.',retry:'Retry',
  saving:'Saving…',endedHint:'To restart an ended task, edit it and set a new future time.',
  componentPackage:'DSH-claude component package',dshPackage:'DSH plugin package',externalPlugins:'External plugins',
  importPlugin:'Import plugin',importTitle:'Import an external plugin',
  spec:'Package name, Git address, tarball or local folder',
  specHint:'DSH installs it with its own plugin manager and adds it to the current profile.',
  chooseFolder:'Choose folder',enableAfterInstall:'Enable after installing',installing:'Installing…',
  installed:'The plugin was installed.',pendingBuilds:'These packages still need their build scripts approved',
  approveHint:'Approve only scripts you trust. The installation restarts with the approved names.',
  approveInstall:'Approve and install',invalidSpec:'Enter a package name, Git address, tarball or folder path.',
  cancelled:'The installation was cancelled and its files were restored.',
  noFolder:'Folder selection is unavailable here. Paste the path instead.',noSelection:'Select at least one script to approve.',
};
const zh:typeof en={
  plugins:'插件',schedules:'定时任务',refresh:'刷新',searchPlugins:'搜索插件名称或模块',searchTasks:'搜索任务名称或指令',
  all:'全部',enabled:'已启用',disabled:'已停用',active:'已启用',paused:'已暂停',ended:'已结束',errors:'异常',
  enable:'启用',disable:'停用',protected:'受保护',readonly:'只读',running:'运行中',loading:'加载中…',more:'加载更多',
  empty:'暂无已安装的插件。',emptySchedule:'还没有定时任务。',noResults:'没有匹配项，请更换搜索词或筛选条件。',
  module:'模块',entry:'入口',bundle:'插件包',phase:'运行状态',version:'版本',status:'状态',
  pluginHint:'此操作会影响当前 DSH 配置下的所有会话，部分功能可能变得不可用。',applied:'插件状态已更新。',restart:'已保存，请重启 DSH 后生效。',
  create:'新建任务',edit:'编辑',cancel:'取消',save:'保存更改',createTask:'创建任务',confirm:'确认',close:'关闭',
  title:'任务名称',instructions:'执行指令',when:'执行频率',at:'仅一次',after:'仅一次',every:'固定间隔',daily:'每天',weekly:'每周',cron:'Cron',rrule:'RRULE',
  time:'时间',date:'日期和时间',zone:'时区',minutes:'间隔分钟数',days:'星期',delivery:'发送到',session:'当前会话',new_once:'首次新建，后续复用',new:'每次新建会话',keep:'保留现有设置',
  pause:'暂停',resume:'恢复',run:'立即运行',remove:'删除',next:'下次投递',last:'最近投递',target:'目标',history:'投递记录',emptyHistory:'暂无投递记录。',open:'打开会话',earlier:'更早的记录',
  queued:'任务已加入队列。',saved:'任务已更新。',created:'任务已创建。',deleted:'任务已删除。',
  deleteHint:'删除任务也会清除它的投递记录，且无法恢复。',runHint:'现在发送一次指令，原有的定时时间保持不变。',pauseHint:'暂停后不再发送此任务，直到你恢复。',resumeHint:'从下一个可用时间开始继续投递。',
  editorHint:'每次到达设定时间，DSH 会把指令作为一条新消息发送，可能消耗模型额度。',
  unavailable:'当前窗口无法使用此管理服务。',permission:'当前账户没有此操作权限。',failed:'操作未完成。',conflict:'此项已在其他窗口更改，请刷新列表后再试。',
  invalidTime:'请设置有效的未来时间或重复规则。',invalidTask:'请填写任务名称和执行指令。',invalidZone:'请输入有效的 IANA 时区。',invalidDays:'至少选择一天。',
  timeout:'请求超时，请刷新重试。',unknown:'未收到操作确认，请刷新列表并核对结果后再试。',pending:'该任务已排队或正在运行。',expired:'任务已不存在。',retry:'重试',
  saving:'正在保存…',endedHint:'重新编辑并设置未来时间，即可再次启用已结束的任务。',
  componentPackage:'DSH-claude 组件包',dshPackage:'DSH 插件包',externalPlugins:'外部插件',
  importPlugin:'导入插件',importTitle:'导入外部插件',
  spec:'包名、Git 地址、压缩包或本地目录',
  specHint:'由 DSH 自带的插件管理器安装，并加入当前配置。',
  chooseFolder:'选择文件夹',enableAfterInstall:'安装后启用',installing:'正在安装…',
  installed:'插件已安装。',pendingBuilds:'以下包还需要批准构建脚本',
  approveHint:'只批准你信任的脚本，批准后会重新安装。',
  approveInstall:'批准并安装',invalidSpec:'请输入包名、Git 地址、压缩包或目录路径。',
  cancelled:'安装已取消，相关文件已恢复。',
  noFolder:'当前窗口无法选择文件夹，请直接粘贴路径。',noSelection:'请至少选择一个要批准的脚本。',
};
type Labels=typeof en;
function errorMessage(e:unknown,l:Labels){
  const code=e instanceof ManagementError?e.code:'';
  const known:Record<string,string>={changed:l.conflict,schedule_conflict:l.conflict,schedule_not_found:l.expired,schedule_execution_pending:l.pending,
    unavailable:l.unavailable,readonly:l.permission,'schedule/input-invalid':l.invalidTime,invalidTask:l.invalidTask,invalidTime:l.invalidTime,invalidDays:l.invalidDays,invalidZone:l.invalidZone,
    invalidSpec:l.invalidSpec,cancelled:l.cancelled,
    unknown:l.unknown,timeout:l.timeout};
  return known[code]|| (e instanceof Error && e.message?e.message:l.failed);
}
function dateText(iso:string|undefined,l:Labels){
  if(!iso || !Number.isFinite(Date.parse(iso)))return '—';
  return new Intl.DateTimeFormat(l===zh?'zh-CN':'en',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'}).format(new Date(iso));
}
const weekdays=(l:Labels)=>l===zh?['一','二','三','四','五','六','日']:['Mo','Tu','We','Th','Fr','Sa','Su'];
function ruleText(task:Task,l:Labels){
  if(task.kind==='every')return `${l.every} · ${task.everySeconds}s`;
  if(task.kind==='cron')return `${task.expression} · ${task.timeZone}`;
  if(task.kind==='rrule')return task.rrule;
  if(task.kind==='daily'||task.kind==='weekly')return [l[task.kind],task.weekdays?.map(i=>weekdays(l)[i-1]).join(', '),task.time?.replace(/\.000$/,''),task.timeZone].filter(Boolean).join(' · ');
  return `${l.at} · ${dateText(task.scheduledAt,l)}`;
}
const errorRow=(row:PluginRow)=>!!row.diagnostic||row.phase==='failed';
const keyOf=(r:PluginRow|Task)=>`${r.kind}-${r.id}`;
function TaskEditor({l,service,sessionId,task,close,saved}:{l:Labels;service:ManagementService;sessionId?:string;task?:Task;close():void;saved(message:string):void}){
  const [title,setTitle]=useState(task?.title??''),[prompt,setPrompt]=useState(task?.prompt??'');
  const [form,setForm]=useState<TimingForm>({kind:'daily',at:'',time:task?.time?.slice(0,5)||'09:00',zone:task?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',
    days:task?.weekdays??[1,2,3,4,5],interval:task?.everySeconds?String(task.everySeconds/60):'60',expression:task?.expression??'',rrule:task?.rrule??''});
  const [replace,setReplace]=useState(!task||task.status==='ended');
  const [destination,setDestination]=useState<Target['kind']|'keep'>(task?'keep':'new_once');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const locked=useRef(false);
  const change=(part:Partial<TimingForm>)=>setForm(old=>({...old,...part}));
  async function submit(event:FormEvent){
    event.preventDefault();if(locked.current)return;
    locked.current=true;setBusy(true);setError('');
    try {
      const target:Target|undefined=destination==='keep'?undefined:destination==='session'?{kind:'session',sessionId:sessionId||''}:{kind:destination};
      if(!title.trim() || !prompt.trim())throw new ManagementError('invalidTask');
      if(task){
        const patch:TaskPatch={title:title.trim(),prompt:prompt.trim()};
        if(replace)patch.timing=toTiming(form);
        if(target)patch.target=target;
        if(task.status==='ended' && replace)patch.active=true;
        await service.edit(task,patch);
      } else await service.create({title:title.trim(),prompt:prompt.trim(),timing:toTiming(form),target:target??{kind:'new_once'}});
      saved(task?l.saved:l.created);
    }catch(e){setError(errorMessage(e,l));}finally{locked.current=false;setBusy(false);}
  }
  const heading=task?l.edit:l.create;
  return <Dialog className="manage-editor" label={heading} dismiss={()=>{if(!locked.current)close();}}>
    <header className="dialog-header"><h2>{heading}</h2><IconButton icon={XIcon} label={l.close} disabled={busy} onClick={close}/></header>
    <form onSubmit={submit}><fieldset disabled={busy}>
      <label>{l.title}<input autoFocus required maxLength={120} value={title} onChange={e=>setTitle(e.currentTarget.value)}/></label>
      <label>{l.instructions}<textarea required rows={4} value={prompt} onChange={e=>setPrompt(e.currentTarget.value)}/></label>
      <label>{l.when}<Picker value={replace?form.kind:'keep'} onChange={e=>{const kind=e.currentTarget.value;setReplace(kind!=='keep');if(kind!=='keep')change({kind:kind as TimingForm['kind']});}}>
        {task && task.status!=='ended' && <option value="keep">{l.keep} · {ruleText(task,l)}</option>}
        {(['at','daily','weekly','every','cron','rrule'] as const).map(kind=><option key={kind} value={kind}>{l[kind]}</option>)}
      </Picker></label>
      {replace && <>
        {form.kind==='every'?<label>{l.minutes}<input type="number" value={form.interval} min="1" step="1" required onChange={e=>change({interval:e.currentTarget.value})}/></label>:
          form.kind==='rrule'?<label>RRULE<textarea rows={3} required value={form.rrule} onChange={e=>change({rrule:e.currentTarget.value})}/></label>:
          <div className="manage-when">{form.kind==='at'?<label>{l.date}<input type="datetime-local" required value={form.at} onChange={e=>change({at:e.currentTarget.value})}/></label>:
            form.kind==='cron'?<label>Cron<input required value={form.expression} placeholder="0 9 * * 1-5" onChange={e=>change({expression:e.currentTarget.value})}/></label>:
            <label>{l.time}<input type="time" required value={form.time} onChange={e=>change({time:e.currentTarget.value})}/></label>}
            <label>{l.zone}<input required value={form.zone} placeholder="Asia/Shanghai" onChange={e=>change({zone:e.currentTarget.value})}/></label>
          </div>}
        {form.kind==='weekly' && <div role="group" className="manage-days" aria-label={l.days}>{weekdays(l).map((day,index)=><button key={day} type="button" aria-pressed={form.days.includes(index+1)}
          onClick={()=>change({days:form.days.includes(index+1)?form.days.filter(n=>n!==index+1):[...form.days,index+1]})}>{day}</button>)}</div>}
      </>}
      <label>{l.delivery}<Picker value={destination} onChange={e=>setDestination(e.currentTarget.value as typeof destination)}>
        {task && <option value="keep">{l.keep}</option>}
        {sessionId && <option value="session">{l.session} · {sessionId}</option>}
        <option value="new_once">{l.new_once}</option><option value="new">{l.new}</option>
      </Picker></label>
      <p>{l.editorHint}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="modal-actions"><button type="button" onClick={close}>{l.cancel}</button><button type="submit" className="primary">{busy?l.saving:task?l.save:l.createTask}</button></div>
    </fieldset></form>
  </Dialog>;
}
function TaskHistory({service,task,l,openSession}:{service:ManagementService;task:Task;l:Labels;openSession?:Props['openSession']}) {
  const [entries,setEntries]=useState<Delivery[]>(),[cursor,setCursor]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function load(){
    if(busy)return;
    setBusy(true);setError('');
    try{const data=await service.history(task,cursor);setEntries(old=>[...old??[],...data.records]);setCursor(data.nextBefore);}
    catch(e){setError(errorMessage(e,l));}finally{setBusy(false);}
  }
  return <div className="manage-history">
    {entries?.map(item=><div key={item.messageId}><span>{dateText(item.deliveredAt,l)}</span>{openSession && <button type="button" onClick={()=>openSession(item.targetSessionId)}>{l.open}</button>}</div>)}
    {entries && !entries.length && <p>{l.emptyHistory}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {(!entries || cursor) && <button type="button" disabled={busy} onClick={load}><ClockIcon size={14}/>{busy?l.loading:entries?l.earlier:l.history}</button>}
  </div>;
}
export function Management(props:Props){return <Manager key={props.page} {...props}/>;}
function ImportDialog({l,service,close,saved}:{l:Labels;service:ManagementService;close():void;saved(message:string):void}){
  const [spec,setSpec]=useState(''),[enabled,setEnabled]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [pending,setPending]=useState<string[]>([]),[approved,setApproved]=useState<string[]>([]);
  const locked=useRef(false);
  async function run(){
    if(locked.current)return;
    if(pending.length && !approved.length){setError(l.noSelection);return;}
    locked.current=true;setBusy(true);setError('');
    try{
      const answer=await service.install({spec,enabled,...(pending.length?{approvedBuilds:approved}:{})});
      saved([answer.application==='restart-required'?l.restart:l.installed,...answer.warnings??[]].join(' '));
    }catch(e){
      const builds=e instanceof ManagementError?e.pendingBuilds:[];
      if(builds.length){setPending(builds);setApproved([]);setError(l.approveHint);}
      else setError(errorMessage(e,l));
    }finally{locked.current=false;setBusy(false);}
  }
  async function pick(){
    try{const path=await service.pickDirectory();if(path)setSpec(path);}
    catch(e){setError(e instanceof ManagementError&&e.code==='unavailable'?l.noFolder:errorMessage(e,l));}
  }
  const choose=(name:string)=>setApproved(list=>list.includes(name)?list.filter(n=>n!==name):[...list,name]);
  return <Dialog className="manage-editor" label={l.importTitle} dismiss={()=>{if(!locked.current)close();}}>
    <header className="dialog-header"><h2>{l.importTitle}</h2><IconButton icon={XIcon} label={l.close} disabled={busy} onClick={close}/></header>
    <form onSubmit={event=>{event.preventDefault();void run();}}><fieldset disabled={busy}>
      <label>{l.spec}<input autoFocus required value={spec} onChange={e=>setSpec(e.currentTarget.value)}/></label>
      <div className="manage-actions"><button type="button" onClick={pick}>{l.chooseFolder}</button></div>
      <label className="manage-check"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.currentTarget.checked)}/>{l.enableAfterInstall}</label>
      <p>{l.specHint}</p>
      {pending.length>0 && <div role="group" aria-label={l.pendingBuilds} className="manage-builds">
        <p>{l.pendingBuilds}</p>
        {pending.map(name=><label key={name} className="manage-check"><input type="checkbox" checked={approved.includes(name)} onChange={()=>choose(name)}/>{name}</label>)}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="modal-actions"><button type="button" onClick={close}>{l.cancel}</button>
        <button type="submit" className="primary">{busy?l.installing:pending.length?l.approveInstall:l.importPlugin}</button></div>
    </fieldset></form>
  </Dialog>;
}
function Manager({service,page,lang='en',sessionId,openSession}:Props){
  const l=lang.toLowerCase().startsWith('zh')?zh:en;
  const plugin=page==='plugins';
  const [rows,setRows]=useState<(PluginRow|Task)[]>([]),[fetching,setFetching]=useState(true),[problem,setProblem]=useState('');
  const [access,setAccess]=useState({edit:false,create:false,run:false,history:false});
  const [filter,setFilter]=useState<keyof Labels>('all'),[query,setQuery]=useState(''),[selected,setSelected]=useState('');
  const [limit,setLimit]=useState(40),[refresh,setRefresh]=useState(0),[notice,setNotice]=useState('');
  const [editing,setEditing]=useState<Task|'new'>(),[confirm,setConfirm]=useState<Confirm>(),[pending,setPending]=useState(false),[failure,setFailure]=useState('');
  const [importing,setImporting]=useState(false);
  // DSH built-ins, this plugin's components and user imports expand independently.
  const [openPacks,setOpenPacks]=useState<Record<string,boolean>>({dsh:true,component:true,external:true});
  const [packLimits,setPackLimits]=useState<Record<string,number>>({});
  const locked=useRef(false);
  const reload=()=>setRefresh(n=>n+1);
  useEffect(()=>{
    if(!service)return;
    let timer:ReturnType<typeof setTimeout>;
    const off=service.watch(page,()=>{clearTimeout(timer);timer=setTimeout(reload,120);});
    return ()=>{clearTimeout(timer);off();};
  },[service,page]);
  useEffect(()=>{
    if(!service){setRows([]);setProblem(l.unavailable);setFetching(false);return;}
    let live=true;setFetching(true);setProblem('');
    if(!plugin)setAccess({edit:service.can('edit'),create:service.can('create'),run:service.can('run'),history:service.can('history')});
    const work=plugin?service.plugins(lang):service.tasks();
    void work.then(data=>{if(live)setRows(data);},e=>{if(live){setRows([]);setProblem(errorMessage(e,l));}}).finally(()=>{if(live)setFetching(false);});
    return ()=>{live=false;};
  },[service,plugin,lang,l,refresh]);
  const matches=useMemo(()=>{
    const q=query.trim().toLowerCase();
    return rows.filter(row=>{
      if('moduleName' in row){
        if(filter==='errors'?!errorRow(row):filter!=='all' && row.enabled!==(filter==='enabled'))return false;
        return [row.name,row.moduleName,row.description,row.id,row.bundle].join(' ').toLowerCase().includes(q);
      }
      return (filter==='all'||filter===row.status) && [row.title,row.prompt,row.id].join(' ').toLowerCase().includes(q);
    });
  },[query,rows,filter]);
  const tabs:(keyof Labels)[]=plugin?['all','enabled','disabled','errors']:['all','active','paused','ended'];
  const saved=(message:string)=>{setEditing(undefined);setConfirm(undefined);setNotice(message);reload();};
  const ask=(action:Confirm)=>{setFailure('');setNotice('');setConfirm(action);};
  async function apply(){
    if(!confirm||locked.current)return;
    locked.current=true;setPending(true);setFailure('');
    try{saved(await confirm.apply());}
    catch(e){setFailure(errorMessage(e,l));reload();}
    finally{locked.current=false;setPending(false);}
  }
  function pluginAction(row:PluginRow){
    ask({title:l[row.enabled?'disable':'enable']+' · '+row.name,detail:`${row.moduleName}\n${l.pluginHint}`,apply:async()=>{
      const answer=await service!.toggle(row);
      return [answer.application==='restart-required'?l.restart:l.applied,...answer.warnings??[]].join(' ');
    }});
  }
  function taskAction(row:Task,action:'pause'|'resume'|'run'|'remove'){
    ask({title:`${l[action]} · ${row.title}`,detail:action==='remove'?l.deleteHint:action==='run'?`${l.runHint}\n${row.prompt}`:action==='pause'?l.pauseHint:l.resumeHint,danger:action==='remove',apply:async()=>{
      if(action==='run'){await service!.run(row);return l.queued;}
      await service!.edit(row,action==='remove'?'delete':{active:action==='resume'});return action==='remove'?l.deleted:l.saved;
    }});
  }
  const {edit:canEdit,run:canRun,create:canCreate}=access;
  const canImport=useMemo(()=>!!service && plugin && service.canInstall(),[service,plugin,refresh]);
  const hint=plugin?l.searchPlugins:l.searchTasks;
  // DSH built-ins, this plugin's components and user imports are three expandable packages.
  const packs=plugin
    ? ([['dsh',l.dshPackage],['component',l.componentPackage],['external',l.externalPlugins]] as const)
        .map(([origin,label])=>({origin,label,rows:matches.filter((row):row is PluginRow=>'moduleName' in row && row.origin===origin)}))
    : [];
  function renderRow(row:PluginRow|Task){
    const key=keyOf(row),expanded=selected===key;
    const entry='moduleName' in row;
    const label=entry?row.name:row.title;
    const status=entry?errorRow(row)?l.errors:row.enabled?l.enabled:l.disabled:row.executionActive?l.running:l[row.status];
    const enabled=entry?row.enabled:row.status==='active';
    const Icon=entry?PlugsIcon:CalendarBlankIcon;
    const description=entry?row.description || row.moduleName:row.status==='active'?`${l.next} · ${dateText(row.scheduledAt,l)}`:ruleText(row,l);
    return <section key={key} className="manage-row" data-expanded={expanded}>
      <button type="button" aria-expanded={expanded} aria-label={label} className="manage-row-head" onClick={()=>setSelected(expanded?'':key)}>
        <Icon size={19}/><span className="manage-label"><strong>{label}</strong><small>{description}</small></span>
        <span className="manage-status" data-state={entry&&errorRow(row)?'error':enabled?'active':'off'}>{status}</span><CaretRightIcon size={13}/>
      </button>
      {expanded && service && <div className="manage-details">
        {entry?<>
          <dl><dt>{l.module}</dt><dd>{row.moduleName}</dd><dt>{l.entry}</dt><dd>{row.id}</dd>
            {row.bundle && <><dt>{l.bundle}</dt><dd>{row.bundle}</dd></>}{row.version && <><dt>{l.version}</dt><dd>{row.version}</dd></>}
            {row.phase && <><dt>{l.phase}</dt><dd>{row.phase}</dd></>}
          </dl>
          {row.members?.map((m,i)=><p key={i}>{m}</p>)}
          {row.diagnostic && <p className="error">{row.diagnostic}</p>}
          {row.reason?<p>{row.reason==='protected'?l.protected:l.readonly}</p>:<button type="button" className="manage-action" disabled={fetching||pending} onClick={()=>pluginAction(row)}>{row.enabled?l.disable:l.enable}</button>}
        </>:<>
          <p className="manage-instructions">{row.prompt}</p>
          <dl><dt>{l.when}</dt><dd>{ruleText(row,l)}</dd><dt>{l.target}</dt><dd>{row.target.kind==='session'?row.target.sessionId:l[row.target.kind]}</dd>
            {row.lastDelivery && <><dt>{l.last}</dt><dd>{dateText(row.lastDelivery.deliveredAt,l)}</dd></>}
          </dl>
          {row.status==='ended' && <p>{l.endedHint}</p>}
          <div className="manage-actions">
            {canRun && <button type="button" disabled={!!row.executionActive||pending} onClick={()=>taskAction(row,'run')}><PlayIcon size={14}/>{l.run}</button>}
            {canEdit && row.status!=='ended' && <button type="button" disabled={pending} onClick={()=>taskAction(row,enabled?'pause':'resume')}>{enabled?<PauseIcon size={14}/>:<PlayIcon size={14}/>}{enabled?l.pause:l.resume}</button>}
            {canEdit && <button type="button" onClick={()=>setEditing(row)}><PencilSimpleIcon size={14}/>{l.edit}</button>}
            {openSession && row.target.kind==='session' && <button type="button" onClick={()=>{if(row.target.kind==='session')openSession(row.target.sessionId);}}>{l.open}</button>}
            {canEdit && <button type="button" className="manage-delete" disabled={pending} onClick={()=>taskAction(row,'remove')}><TrashIcon size={14}/>{l.remove}</button>}
          </div>
          {access.history && <TaskHistory key={row.updatedAt} service={service} task={row} l={l} openSession={openSession}/>}
        </>}
      </div>}
    </section>;
  }
  return <main className="management-page"><div className="manage-inner">
    <header><h1>{l[page]}</h1><span className="spacer"/><IconButton label={l.refresh} icon={ArrowClockwiseIcon} disabled={fetching||pending} onClick={reload}/>
      {plugin && <button className="primary" disabled={!canImport || !!problem || fetching} title={canImport?l.importPlugin:l.permission} onClick={()=>setImporting(true)}><PlusIcon size={16}/>{l.importPlugin}</button>}
      {!plugin && <button className="primary" disabled={!canCreate || !!problem || fetching} title={canCreate?l.create:l.permission} onClick={()=>setEditing('new')}><PlusIcon size={16}/>{l.create}</button>}
    </header>
    <div className="manage-toolbar"><div className="manage-tabs">{tabs.map(key=><button key={key} aria-pressed={filter===key} type="button" onClick={()=>{setFilter(key);setLimit(40);setPackLimits({});}}>{l[key]}{key==='all' && !problem && !fetching && <small>{rows.length}</small>}</button>)}</div>
      <label className="manage-search"><MagnifyingGlassIcon size={16}/><input type="search" aria-label={hint} placeholder={hint} value={query} onChange={e=>{setQuery(e.currentTarget.value);setLimit(40);setPackLimits({});}}/></label>
    </div>
    {notice && <div role="status" className="manage-notice"><CheckIcon size={16}/><span>{notice}</span><IconButton label={l.close} icon={XIcon} onClick={()=>setNotice('')}/></div>}
    {problem && <div role="alert" className="manage-error"><span>{problem}</span><button type="button" onClick={reload}>{l.retry}</button></div>}
    {fetching && <p className="manage-placeholder" role="status"><i className="media-spinner"/>{l.loading}</p>}
    {!problem && !fetching && !matches.length && <p className="manage-placeholder">{rows.length?l.noResults:plugin?l.empty:l.emptySchedule}</p>}
    {!plugin && !problem && !fetching && !canCreate && !canEdit && !canRun && <p className="manage-placeholder">{l.permission}</p>}
    <div aria-busy={fetching}>
      {plugin?packs.map(pack=>{
        const open=openPacks[pack.origin]!==false;
        const packLimit=packLimits[pack.origin] ?? 40;
        const enabledCount=pack.rows.filter(row=>row.enabled && !errorRow(row)).length;
        const errorCount=pack.rows.filter(errorRow).length;
        return <section key={pack.origin} className="manage-package" data-expanded={open}>
          <button type="button" aria-expanded={open} aria-label={pack.label} className="manage-row-head manage-package-head" onClick={()=>setOpenPacks(state=>({...state,[pack.origin]:!open}))}>
            <PlugsIcon size={19}/>
            <span className="manage-label"><strong>{pack.label}</strong><small>{pack.rows.length} · {enabledCount} {l.enabled}{errorCount?` · ${errorCount} ${l.errors}`:''}</small></span>
            <span className="manage-status" data-state={errorCount?'error':enabledCount?'active':'off'}>{pack.rows.length?`${enabledCount}/${pack.rows.length}`:'—'}</span><CaretRightIcon size={13}/>
          </button>
          {open && <div className="manage-package-rows">
            {pack.rows.slice(0,packLimit).map(renderRow)}
            {!pack.rows.length && <p className="manage-empty">{l.empty}</p>}
            {pack.rows.length>packLimit && <button type="button" className="manage-more" onClick={()=>setPackLimits(state=>({...state,[pack.origin]:packLimit+40}))}>{l.more} ({pack.rows.length-packLimit})</button>}
          </div>}
        </section>;
      }):matches.slice(0,limit).map(renderRow)}
    </div>
    {!plugin && matches.length>limit && <button type="button" className="manage-more" onClick={()=>setLimit(n=>n+40)}>{l.more} ({matches.length-limit})</button>}
    {importing && service && <ImportDialog l={l} service={service} close={()=>setImporting(false)} saved={saved}/>}
    {editing && service && <TaskEditor l={l} service={service} sessionId={sessionId} task={editing==='new'?undefined:editing} saved={saved} close={()=>setEditing(undefined)}/>}
    {confirm && <Dialog className="manage-confirm" label={confirm.title} dismiss={()=>{if(!locked.current)setConfirm(undefined);}}>
      <h2>{confirm.title}</h2><p>{confirm.detail}</p>{failure && <p role="alert" className="error">{failure}</p>}
      <div className="modal-actions"><button type="button" disabled={pending} onClick={()=>setConfirm(undefined)}>{failure?l.close:l.cancel}</button>
        {!failure && <button type="button" className={confirm.danger?'primary manage-danger':'primary'} disabled={pending} onClick={apply}>{pending?l.saving:l.confirm}</button>}
      </div>
    </Dialog>}
  </div></main>;
}
