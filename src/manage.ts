// Structural contracts of DSH 0.3.0-rc.1's pluginManager, pluginInventory and schedule Remotes.
// No direct profile reads, shell commands or independent scheduler.
function service<T>(ctx:unknown,key:string):T|undefined {
  const host=ctx as {get?(name:string):unknown};
  try { const value=host.get?.(key); if(value!==undefined && value!==null) return value as T; } catch { /* optional */ }
  try { return (ctx as Record<string,unknown>)[key] as T|undefined; } catch { return undefined; }
}
export type ManagementPage = 'plugins'|'schedules';
type Result<T>={ok:true;value:T}|{ok:false;error:{message:string;code?:string;pendingBuilds?:string[]}};
type LanguageText=string|Record<string,string>;
type Meta={title?:LanguageText;description?:LanguageText};
type Entry={entryId:string;moduleName:string;enabled:boolean;patchId?:string;readOnlyReason?:string;diagnostic?:string;fiberPhase?:string|null;meta?:Meta};
type Bundle={name:string;version?:string;description?:string;availability?:string;enabled:boolean;installed:boolean;official?:boolean;meta?:Meta;readOnlyReason?:string;error?:{diagnostic?:string;code:string};rows:{rowId:string;moduleName:string;entryId?:string}[]};
type Change={application:'applied'|'restart-required'|'failed'|'overridden'|'cancelled';enabled?:boolean;target:string;error?:{diagnostic?:string;code:string};warnings?:string[]};
type Install=Change & {bundle?:string;version?:string;pendingBuilds?:string[]};
type Manager={
  listPlugins():Promise<Result<Entry[]>>;
  listBundles?(options:Record<string,never>):Promise<Result<Bundle[]>>;
  setPluginEnabled?(id:string,enabled:boolean):Promise<Result<Change>>;
  setBundleEnabled?(name:string,enabled:boolean):Promise<Result<Change>>;
  // DSH 0.3.0-rc.1 installs a registry name, local path, git address or tarball.
  installBundle?(spec:string,options?:{enabled?:boolean;approvedBuilds?:string[]}):Promise<Result<Install>>;
};
type Inventory={list():Promise<Result<{entries:Entry[]}>>};
export type PluginOrigin='dsh'|'component'|'external';
export type PluginRow={id:string;kind:'entry'|'bundle';moduleName:string;name:string;description?:string;version?:string;phase?:string|null;enabled:boolean;
  bundle?:string;members?:string[];diagnostic?:string;reason?:string;patchId?:string;origin:PluginOrigin};
export type Delivery={deliveredAt:string;targetSessionId:string;messageId:string;scheduledAt:string;prompt?:string};
export type Target={kind:'session';sessionId:string}|{kind:'new_once'|'new';create?:{cwd?:string;agentPreset?:string}};
export type Task={id:string;title:string;prompt:string;kind:'at'|'after'|'every'|'daily'|'weekly'|'cron'|'rrule';time?:string;timeZone?:string;
  expression?:string;rrule?:string;weekdays?:number[];everySeconds?:number;scheduledAt:string;updatedAt?:string;lastDelivery?:Delivery;target:Target;
  status:'active'|'paused'|'ended';executionActive?:boolean};
type LocalTime={time:string;time_zone:string};
export type Timing={kind:'at';at:LocalTime & {date:string}}|{kind:'every';every_seconds:number}|{kind:'daily';daily:LocalTime}|{kind:'weekly';weekly:LocalTime & {weekdays:number[]}}|{kind:'cron';cron:{expression:string;time_zone:string}}|{kind:'rrule';rrule:string};
export type NewTask={title:string;prompt:string;timing:Timing;target:Target};
export type TaskPatch=Partial<NewTask>&{active?:boolean};
type Edit={id:string;expectedUpdatedAt:string|null} & ({action:'delete'}|{action:'update';patch:TaskPatch});
type Miss={code:string;id:string};
type History={id:string;records:Delivery[];nextBefore?:string;earlierRecordsPruned?:boolean;earlierRecordsUnavailable?:boolean};
type Scheduler={
  catalog():Promise<Result<Task[]>>;
  create?(request:NewTask):Promise<Result<Task>>;
  edit?(request:Edit):Promise<Result<Task|Miss|{id:string;deleted:true}>>;
  run?(request:{id:string}):Promise<Result<Task|Miss>>;
  history?(request:{id:string;limit:number;before?:string}):Promise<Result<History|Miss>>;
};
type Off=()=>void;
type Access={whenAccess(action:string,install:()=>Off):Off};
type Remote={pluginManager?:Manager;pluginInventory?:Inventory;schedule?:Scheduler;$on?(name:string,refresh:()=>void):Off};
type Workspace={pickDirectory?():Promise<string|null>};
type Host={remote?:Remote;remoteAccess?:Access;get?(name:string):unknown;on?(event:string,listener:()=>void):Off;uiWorkspace?:Workspace};
export type ManagementService={
  plugins(lang:string):Promise<PluginRow[]>;toggle(row:PluginRow):Promise<Change>;
  canInstall():boolean;pickDirectory():Promise<string|null>;
  install(input:{spec:string;enabled?:boolean;approvedBuilds?:string[]}):Promise<Install>;
  tasks():Promise<Task[]>;create(input:NewTask):Promise<Task>;edit(task:Task,patch:TaskPatch|'delete'):Promise<void>;
  run(task:Task):Promise<void>;history(task:Task,before?:string):Promise<History>;
  can(method:'create'|'edit'|'run'|'history'):boolean;
  watch(page:ManagementPage,refresh:()=>void):Off;
};
export class ManagementError extends Error {
  readonly code:string;
  readonly pendingBuilds:string[];
  constructor(code:string,detail?:string,pendingBuilds?:string[]){
    super(detail||code);this.code=code;this.name='ManagementError';
    this.pendingBuilds=Array.isArray(pendingBuilds)?pendingBuilds.filter((name):name is string=>typeof name==='string'&&!!name):[];
  }
}
function assert(value:unknown,code='unavailable'):asserts value{if(!value)throw new ManagementError(code);}
function unwrap<T>(result:Result<T>):T {
  if(!result.ok)throw new ManagementError(result.error.code||'remote',result.error.message);
  return result.value;
}
// Expiry changes the view to an unknown outcome. It never retries a write.
async function request<T>(result:Promise<Result<T>>,write=false,timeoutMs?:number):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return unwrap(await Promise.race([result,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new ManagementError(write?'unknown':'timeout')),timeoutMs??(write?60000:20000));
  })]));}finally{clearTimeout(timer);}
}
function local(value:LanguageText|undefined,lang:string) {
  if(typeof value==='string')return value.trim();
  const code=lang.toLowerCase();
  return [value?.[code],value?.[code.split('-')[0]],value?.en].find(v=>typeof v==='string'&&v.trim())?.trim();
}
function protectedModule(name:string,id:string) {
  return /^@dsh-external\/claude-code(?:\/|$)/i.test(name) || /^(?:include:)?claude-code-core$/i.test(id) ||
    /^@deepseek-ai\/dsh-(?:plugin-manager|client-ui-plugin-manager|api-remote-access|api-remotes|client-ui-renderer)(?:\/|$)/.test(name);
}
// Everything this plugin ships is one component package; anything else was imported from outside.
function componentModule(name:string|undefined) {return !!name && /^@dsh-external\//i.test(name);}
// DSH's own distribution uses the @deepseek-ai scope.
function dshModule(name:string|undefined) {return !!name && /^@deepseek-ai\//i.test(name);}
/** DSH built-ins, this plugin's components and user-installed imports form three packages. */
function pluginOrigin(moduleName:string|undefined,bundle?:Bundle):PluginOrigin{
  if(componentModule(moduleName)||componentModule(bundle?.name))return 'component';
  if(dshModule(moduleName)||dshModule(bundle?.name))return 'dsh';
  // Only a bundle the user installed from outside DSH's own distribution is external.
  if(bundle && bundle.installed && bundle.official!==true)return 'external';
  return 'dsh';
}
/** Local notes keep every DSH-claude member annotated even without host metadata. */
const componentNotes:ReadonlyArray<{match:RegExp;zh:string;en:string}>=[
  {match:/^(?:include:)?claude-code-core$/i,
    zh:'宿主核心：注册 Read / Edit / Grep / Glob / Bash / Subagent 工具、权限引擎，以及技能与命令台路由。',
    en:'Host core: registers the Read, Edit, Grep, Glob, Bash and Subagent tools, the permission engine, and the skill and console routes.'},
  {match:/^@dsh-external\/cc-shared$/i,
    zh:'共享类型契约：宿主与工具之间的基础数据结构。',
    en:'Shared contracts: the base data structures shared by the host and its tools.'},
  {match:/^@dsh-external\/dsh-cc-core$/i,
    zh:'原生内核（Rust）：高速检索、检查点快照与差异计算。',
    en:'Native core (Rust): fast search, checkpoint snapshots and diff computation.'},
  {match:/^@dsh-external\/claude-code$/i,
    zh:'桌面客户端：Chat / Code 双模式工作区，含检查面板、内嵌终端与浏览器。',
    en:'Desktop client: the Chat and Code workspace with the inspector panel, and the embedded terminal and browser.'},
];
function componentNote(moduleName:string,id:string,patchId:string|undefined,lang:string):string{
  const zh=lang.toLowerCase().startsWith('zh');
  for(const key of [patchId,id,moduleName]){
    if(!key)continue;
    const note=componentNotes.find(item=>item.match.test(key));
    if(note)return zh?note.zh:note.en;
  }
  return zh?'DSH-claude 桌面客户端组件。':'DSH-claude desktop client component.';
}
function pluginList(rows:Entry[],bundles:Bundle[],lang:string,allowEntry:boolean,allowBundle:boolean):PluginRow[]{
  const packages=new Map<string,Bundle>();
  const visible=bundles.filter(b=>b && typeof b.name==='string' && Array.isArray(b.rows) && (b.installed||b.enabled));
  for(const b of visible)for(const item of b.rows)if(item.entryId)packages.set(item.entryId,b);
  const valid=rows.filter(r=>r && typeof r.entryId==='string' && typeof r.moduleName==='string' && typeof r.enabled==='boolean');
  const listed=new Set(valid.map(r=>r.entryId));
  const result=valid.map<PluginRow>(r=>{
    const bundle=packages.get(r.entryId);
    const locked=protectedModule(r.moduleName,r.entryId)||protectedModule(r.moduleName,r.patchId||'') || !!bundle && protectedModule(bundle.name,'');
    const origin=pluginOrigin(r.moduleName,bundle);
    return {kind:'entry',id:r.entryId,moduleName:r.moduleName,name:local(r.meta?.title,lang)||local(bundle?.meta?.title,lang)||r.moduleName,
      version:bundle?.version,bundle:bundle?.name,phase:r.fiberPhase,enabled:r.enabled,patchId:r.patchId,
      description:local(r.meta?.description,lang)||local(bundle?.meta?.description,lang)||bundle?.description||(origin==='component'?componentNote(r.moduleName,r.entryId,r.patchId,lang):undefined),
      diagnostic:r.diagnostic,origin,
      reason:locked?'protected':r.readOnlyReason || (!allowEntry || !r.patchId?'readonly':undefined)};
  });
  // A disabled bundle may contribute no runtime rows at all. Keep it reachable.
  for(const b of visible){
    const live=b.rows.some(r=>r.entryId && listed.has(r.entryId));
    if(live && b.enabled && !b.error)continue;
    const locked=protectedModule(b.name,'') || b.rows.some(r=>protectedModule(r.moduleName,r.rowId));
    const origin=pluginOrigin(b.name,b);
    result.push({id:b.name,kind:'bundle',name:local(b.meta?.title,lang)||b.name,moduleName:b.name,version:b.version,
      description:local(b.meta?.description,lang)||b.description||(origin==='component'?componentNote(b.name,b.name,undefined,lang):undefined),
      enabled:b.enabled,members:b.rows.map(r=>r.moduleName),origin,
      reason:locked?'protected':b.readOnlyReason || (!allowBundle || b.availability==='missing'?'readonly':undefined),
      diagnostic:b.error?.diagnostic || b.error?.code});
  }
  return result.sort((a,b)=>Number(!!b.diagnostic)-Number(!!a.diagnostic) || Number(a.moduleName.startsWith('@deepseek-ai/'))-Number(b.moduleName.startsWith('@deepseek-ai/')) || a.name.localeCompare(b.name));
}
export type TimingForm={kind:Timing['kind'];at:string;time:string;zone:string;days:number[];interval:string;expression:string;rrule:string};
export function toTiming(form:TimingForm):Timing {
  if(form.kind==='every'){
    const n=Number(form.interval);
    assert(Number.isSafeInteger(n) && n>=1 && Number.isSafeInteger(n*60),'invalidTime');
    return {kind:'every',every_seconds:n*60};
  }
  if(form.kind==='rrule'){
    const rule=form.rrule.trim().replace(/\r\n/g,'\n');
    assert(/^DTSTART[^\n]+\nRRULE:[^\n]+$/.test(rule),'invalidTime');
    return {kind:'rrule',rrule:rule};
  }
  const zone=form.zone.trim();
  try {new Intl.DateTimeFormat('en',{timeZone:zone});}catch{throw new ManagementError('invalidZone');}
  if(form.kind==='cron'){
    const expression=form.expression.trim();
    assert(expression.split(/\s+/).length===5,'invalidTime');
    return {kind:'cron',cron:{expression,time_zone:zone}};
  }
  const [date,clock]=form.at.split('T');
  const wall=form.kind==='at'?clock:form.time;
  assert(wall && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(wall),'invalidTime');
  const localTime={time:wall.length===5?wall+':00':wall,time_zone:zone};
  if(form.kind==='at'){
    assert(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date),'invalidTime');
    return {kind:'at',at:{date,...localTime}};
  }
  if(form.kind==='weekly'){
    const weekdays=[...new Set(form.days)].sort((a,b)=>a-b);
    assert(weekdays.length && weekdays.every(d=>Number.isInteger(d)&&d>=1&&d<=7),'invalidDays');
    return {kind:'weekly',weekly:{...localTime,weekdays}};
  }
  assert(form.kind==='daily','invalidTime');
  return {kind:'daily',daily:localTime};
}
function verifyTask(input:TaskPatch) {
  assert(Object.keys(input).length,'invalidTask');
  if(input.title!==undefined)assert(input.title.trim() && input.title.length<=120,'invalidTask');
  if(input.prompt!==undefined)assert(input.prompt.trim(),'invalidTask');
  if(input.target?.kind==='session')assert(input.target.sessionId.trim(),'invalidTask');
}
function accepted<T extends {id:string}>(value:T|Miss,id:string):T {
  if('code' in value)throw new ManagementError(value.code);
  assert(value.id===id,'unknown');return value;
}
export function createManagement(context:unknown):ManagementService {
  const ctx=context as Host;
  const get=<T,>(key:string):T|undefined=>{try{return ctx.get?.(key) as T|undefined;}catch{return;}};
  const remote=()=>get<Remote>('remote')??service<Remote>(ctx,'remote');
  const manager=()=>get<Manager>('remote.pluginManager')??remote()?.pluginManager;
  const inventory=()=>get<Inventory>('remote.pluginInventory')??remote()?.pluginInventory;
  const schedule=()=>get<Scheduler>('remote.schedule')??remote()?.schedule;
  const access=()=>get<Access>('remoteAccess')??service<Access>(ctx,'remoteAccess');
  // whenAccess runs synchronously on an already allowed endpoint. Check again on
  // commit so losing a grant with an open confirmation cannot issue the call.
  function allowed(endpoint:string){
    const checker=access();
    if(!checker?.whenAccess)return true; // The Host still checks every Remote.
    let granted=false;
    try{const off=checker.whenAccess(endpoint,()=>{granted=true;return ()=>{};});off();}catch{return false;}
    return granted;
  }
  function can(method:'create'|'edit'|'run'|'history') {return typeof schedule()?.[method]==='function' && allowed('schedule/'+method);}
  function canInstall() {return typeof manager()?.installBundle==='function' && allowed('pluginManager/installBundle');}
  async function pickDirectory(){
    const picker=get<Workspace>('uiWorkspace')??service<Workspace>(ctx,'uiWorkspace');
    if(!picker?.pickDirectory)throw new ManagementError('unavailable');
    const path=await picker.pickDirectory();
    return typeof path==='string' && path.trim() ? path : null;
  }
  async function install(input:{spec:string;enabled?:boolean;approvedBuilds?:string[]}){
    const m=manager();
    if(!m?.installBundle || !canInstall())throw new ManagementError('readonly');
    const spec=typeof input.spec==='string'?input.spec.trim():'';
    // pnpm receives the spec as one argument, so a flag shaped spec would change what it installs.
    if(!spec || spec.length>2000 || /[\u0000-\u001f]/.test(spec) || spec.startsWith('-'))throw new ManagementError('invalidSpec');
    const approvedBuilds=[...new Set(input.approvedBuilds??[])].filter(name=>typeof name==='string' && !!name.trim() && name.length<=200);
    const answer=await request(m.installBundle(spec,{enabled:input.enabled!==false,...(approvedBuilds.length?{approvedBuilds}:{})}),true,600000);
    if(answer.application!=='applied' && answer.application!=='restart-required'){
      throw new ManagementError(answer.application,answer.error?.diagnostic||answer.error?.code,answer.pendingBuilds);
    }
    return answer;
  }
  async function plugins(lang:string){
    const m=manager(),fallback=inventory();
    if(m?.listPlugins && allowed('pluginManager/listPlugins')){
      const [rows,bundles]=await Promise.all([request(m.listPlugins()),
        m.listBundles && allowed('pluginManager/listBundles')?request(m.listBundles({})).catch(()=>[]):[]]);
      assert(Array.isArray(rows) && Array.isArray(bundles));
      return pluginList(rows,bundles,lang,!!m.setPluginEnabled && allowed('pluginManager/setPluginEnabled'),!!m.setBundleEnabled && allowed('pluginManager/setBundleEnabled'));
    }
    if(fallback?.list && allowed('pluginInventory/list')){
      const rows=await request(fallback.list());assert(Array.isArray(rows.entries));
      return pluginList(rows.entries,[],lang,false,false);
    }
    throw new ManagementError(m||fallback?'readonly':'unavailable');
  }
  return {
    plugins,can,canInstall,pickDirectory,install,
    async toggle(original){
      assert(!original.reason && !protectedModule(original.moduleName,original.id),'readonly');
      const current=(await plugins('en')).find(r=>r.id===original.id && r.kind===original.kind);
      assert(current && !current.reason && current.moduleName===original.moduleName && current.enabled===original.enabled,'changed');
      const m=manager(),enabled=!current.enabled;
      assert(m);
      const answer=current.kind==='entry'?m.setPluginEnabled?.(current.id,enabled):m.setBundleEnabled?.(current.id,enabled);
      assert(answer,'readonly');const result=await request(answer,true);
      if(result.application!=='applied' && result.application!=='restart-required')throw new ManagementError(result.application,result.error?.diagnostic||result.error?.code);
      assert(result.enabled===undefined || result.enabled===enabled,'unknown');
      return result;
    },
    async tasks(){
      const s=schedule();assert(s?.catalog);assert(allowed('schedule/catalog'),'readonly');
      const rows=await request(s.catalog());assert(Array.isArray(rows));
      return rows.slice().sort((a,b)=>Number(b.status==='active')-Number(a.status==='active') || Date.parse(a.scheduledAt)-Date.parse(b.scheduledAt));
    },
    async create(input){
      const s=schedule();assert(s?.create && can('create'),'readonly');verifyTask(input);
      const value=await request(s.create(input),true);assert(value?.id,'unknown');return value;
    },
    async edit(task,patch){
      const s=schedule();assert(s?.edit && can('edit'),'readonly');
      const base={id:task.id,expectedUpdatedAt:task.updatedAt??null};
      if(patch!=='delete')verifyTask(patch);
      const outcome=accepted<Task|{id:string;deleted:true}>(await request(s.edit(patch==='delete'?{...base,action:'delete'}:{...base,action:'update',patch}),true),task.id);
      assert(patch==='delete'?'deleted' in outcome && outcome.deleted:'status' in outcome,'unknown');
    },
    async run(task){
      const s=schedule();assert(s?.run && can('run'),'readonly');assert(!task.executionActive,'schedule_execution_pending');
      accepted<Task>(await request(s.run({id:task.id}),true),task.id);
    },
    async history(task,before){
      const s=schedule();assert(s?.history && can('history'),'readonly');
      return accepted<History>(await request(s.history({id:task.id,limit:10,...before?{before}:{}})),task.id);
    },
    watch(page,refresh){
      const cleanup:Off[]=[];
      const source=remote();
      if(source?.$on){try{cleanup.push(source.$on(page==='plugins'?'plugin-manager/changed':'schedule/changed',refresh));}catch{/* optional */}}
      if(ctx.on){try{cleanup.push(ctx.on('connection/reset',refresh));}catch{/* optional */}}
      const checker=access();let mounted=false;
      const endpoints=page==='plugins'?['pluginManager/listPlugins','pluginManager/setPluginEnabled','pluginManager/listBundles','pluginManager/setBundleEnabled','pluginManager/installBundle','pluginInventory/list']:['schedule/catalog','schedule/edit','schedule/create','schedule/run','schedule/history'];
      if(checker?.whenAccess)for(const endpoint of endpoints){
        try{cleanup.push(checker.whenAccess(endpoint,()=>{if(mounted)refresh();return ()=>{if(mounted)refresh();};}));}catch{/* Host admission is authoritative. */}
      }
      mounted=true;
      return ()=>{mounted=false;for(const release of cleanup)release?.();};
    },
  };
}
