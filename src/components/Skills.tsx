import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowClockwiseIcon,ArrowRightIcon,CaretRightIcon,GithubLogoIcon,MagnifyingGlassIcon,PushPinIcon,XIcon} from '@phosphor-icons/react';
import {Dialog,IconButton,Picker} from './Controls';
import {canUse,filterSkills,repoURL,skillKey,type Catalog,type Preview,type Skill,type SkillsService} from '../skills';

const sourceLabels:Record<string,[string,string]>={
  bundled:['内置','Built-in'],runtime:['插件','Plugin'],'user-dsh':['用户 · DSH','User · DSH'],'user-agents':['用户 · Agents','User · Agents'],
  'project-dsh':['项目 · DSH','Project · DSH'],'project-agents':['项目 · Agents','Project · Agents'],custom:['自定义','Custom'],unknown:['会话','Session'],github:['GitHub','GitHub'],
};
const label=(source:string,zh:boolean)=>sourceLabels[source]?.[zh?0:1]||source;
const key='dsh.claude.skillPins.v1';
function pinsFromStorage():Set<string>{
  try{const raw=JSON.parse(localStorage.getItem(key)||'[]');return new Set(Array.isArray(raw)?raw.filter(s=>typeof s==='string'):[]);}catch{return new Set();}
}
function failure(err:unknown,zh:boolean){
  if(err instanceof Error && err.name==='TimeoutError')return zh?'请求超时，请刷新后重试。':'The request timed out. Refresh and retry.';
  return err instanceof Error?err.message:zh?'操作失败，请重试。':'Something went wrong. Try again.';
}
type Props={service?:SkillsService;lang?:string;onUse(name:string):void;active?:boolean};
type Shared={service:SkillsService;zh:boolean;active:boolean;close():void};

function Importer({service,zh,active,close,installed}:Shared & {installed(name:string):void}) {
  const [url,setUrl]=useState('');
  const [preview,setPreview]=useState<Preview>();
  const [index,setIndex]=useState(0);
  const [error,setError]=useState('');
  const [state,setState]=useState<'idle'|'preview'|'install'>('idle');
  const [trusted,setTrusted]=useState(false);
  const task=useRef<AbortController|null>(null);
  const current=preview?.skills[index];
  const title=zh?'从 GitHub 导入':'Import from GitHub';
  const busy=state!=='idle';
  const valid=!!repoURL(url);
  useEffect(()=>()=>task.current?.abort(),[]);
  async function submit(){
    if(!valid || task.current || (preview && (!current||current.conflict||!trusted)))return;
    const job=new AbortController();task.current=job;setError('');
    try{
      if(!preview){
        setState('preview');
        const result=await service.preview(url,job.signal);
        if(job.signal.aborted)return;
        setIndex(Math.max(0,result.skills.findIndex(s=>!s.conflict)));setPreview(result);
      }else if(current){
        setState('install');await service.install(preview,current,job.signal);
        if(!job.signal.aborted)installed(current.name);
      }
    }catch(err){if(!job.signal.aborted)setError(failure(err,zh));}
    finally{if(task.current===job){task.current=null;setState('idle');}}
  }
  function reset(){setPreview(undefined);setTrusted(false);setIndex(0);setError('');}
  const dismiss=()=>{if(state!=='install'){task.current?.abort();close();}};
  return <Dialog label={title} className="skills-modal skills-import" dismiss={dismiss} active={active}>
    <header className="dialog-header"><h2>{title}</h2><IconButton label={zh?'关闭':'Close'} icon={XIcon} disabled={state==='install'} onClick={dismiss}/></header>
    <form onSubmit={event=>{event.preventDefault();void submit();}}>
      <label className="skills-field">{zh?'公开仓库或技能目录网址':'Public repository or skill directory URL'}
        <input autoFocus type="url" autoComplete="off" spellCheck={false} placeholder="https://github.com/owner/repository" disabled={busy} value={url} onChange={e=>{reset();setUrl(e.target.value);}}/></label>
      {url && !valid && <p role="alert" className="error">{zh?'请填写完整的 GitHub HTTPS 地址，不要包含密钥、参数或锚点。':'Enter a GitHub HTTPS URL without credentials, query parameters or a fragment.'}</p>}
      {!preview && <p className="skills-note">{zh?'预览会读取公开仓库中的技能说明。确认导入前不会写入技能目录，也不会运行仓库脚本。':'Preview reads the public skill definitions. No skill is installed until you confirm. Repository scripts are never run during import.'}</p>}
      {preview && <div className="skills-preview">
        <div className="skills-sha">{zh?'提交':'Commit'} <code>{preview.commit}</code></div>
        {!preview.skills.length?<p>{zh?'没有找到可导入的 SKILL.md，请检查仓库地址。':'No SKILL.md was found. Check the repository URL.'}</p>:<>
          <fieldset disabled={busy}><legend>{zh?'选择要导入的技能':'Select a skill'}</legend>
            {preview.skills.map((s,i)=><label key={i} className="skill-candidate">
              <input type="radio" name="skill" checked={index===i} onChange={()=>{setIndex(i);setTrusted(false);setError('');}}/>
              <span><strong>{s.name||s.path}</strong><small>{s.path}</small>
                {s.conflict && <span className="error">{typeof s.conflict==='string'?s.conflict:zh?'同名技能已存在，无法覆盖。':'An existing skill has this name.'}</span>}
              </span></label>)}
          </fieldset>
          {current && <div key={current.path} className="skill-preview-body"><p>{current.description}</p>
            <small>{current.files!=null && (zh?`${current.files} 个文件`:`${current.files} files`)}{current.bytes!=null && ` · ${current.bytes.toLocaleString()} B`}</small>
            {current.content && <details><summary>{zh?'查看技能原文':'Review instructions'}</summary><pre>{current.content}</pre></details>}
            {!current.conflict && <label className="skill-trust"><input type="checkbox" checked={trusted} disabled={busy} onChange={e=>setTrusted(e.target.checked)}/><span>{zh?'我已核对来源和内容，同意将该技能导入本插件管理的技能目录，不会覆盖已有技能。技能指令会影响模型行为。':'I trust this source and agree to import the skill into the managed skill library of this plugin. Existing skills are never overwritten. Its instructions can affect model behavior.'}</span></label>}
          </div>}
        </>}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="modal-actions">
        <button type="button" disabled={state==='install'} onClick={dismiss}>{zh?'取消':'Cancel'}</button>
        {preview && <button type="button" disabled={busy} onClick={reset}>{zh?'重新选择':'Start over'}</button>}
        <button className="primary" type="submit" disabled={busy||!valid||!!preview&&(!current||!!current.conflict||!trusted)}>{busy && <i className="media-spinner"/>}
          {state==='preview'?(zh?'正在预览…':'Loading preview…'):state==='install'?(zh?'正在导入…':'Importing…'):preview?(zh?'确认导入':'Confirm import'):(zh?'预览':'Preview')}</button>
      </footer>
    </form>
  </Dialog>;
}

function SkillDetail({skill,service,zh,active,close,readOnly,onUse,updated}:Shared&{skill:Skill;readOnly:boolean;onUse(name:string):void;updated():void}) {
  const [content,setContent]=useState<string>();
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [saving,setSaving]=useState(false);
  const [saveError,setSaveError]=useState('');
  const mutation=useRef<AbortController|null>(null);
  useEffect(()=>()=>mutation.current?.abort(),[]);
  useEffect(()=>{
    if(readOnly)return;
    const task=new AbortController();setContent(undefined);setError('');
    void service.detail(skill,task.signal).then(data=>{if(!task.signal.aborted)setContent(data);},e=>{if(!task.signal.aborted)setError(failure(e,zh));});
    return ()=>task.abort();
  },[skill,service,retry,readOnly,zh]);
  const dismiss=()=>{if(!saving)close();};
  async function toggle(){
    if(mutation.current || !skill.canToggle)return;
    const job=new AbortController();mutation.current=job;setSaving(true);setSaveError('');
    try{await service.toggle(skill,!skill.enabled,job.signal);if(!job.signal.aborted)updated();}
    catch(e){if(!job.signal.aborted)setSaveError(failure(e,zh));}
    finally{mutation.current=null;setSaving(false);}
  }
  return <Dialog label={skill.name} className="skills-modal skill-detail" dismiss={dismiss} active={active}>
    <header className="dialog-header"><h2>{skill.name}</h2><IconButton label={zh?'关闭':'Close'} icon={XIcon} disabled={saving} onClick={dismiss}/></header>
    <p>{skill.description}</p>
    {skill.whenToUse && <p>{skill.whenToUse}</p>}
    <dl>
      <dt>{zh?'来源':'Source'}</dt><dd>{label(skill.source,zh)}{skill.provider && ` · ${skill.provider}`}</dd>
      {skill.path && <><dt>{zh?'路径':'Path'}</dt><dd><code>{skill.path}</code></dd></>}
      <dt>{zh?'调用方式':'Invocation'}</dt><dd>{[skill.userInvocable && (zh?'手动':'Manual'),skill.modelInvocable && (zh?'模型':'Model')].filter(Boolean).join(' / ')||'—'}</dd>
      <dt>{zh?'状态':'Status'}</dt><dd>{skill.enabled?(zh?'已启用':'Enabled'):(zh?'已停用':'Disabled')}{!skill.canToggle && (zh?' · 由来源管理':' · Managed by source')}</dd>
    </dl>
    {!readOnly && <div className="skill-instructions"><h3>{zh?'技能说明':'Instructions'}</h3>
      {error?<p className="error" role="alert">{error} <button type="button" onClick={()=>setRetry(n=>n+1)}>{zh?'重试':'Retry'}</button></p>:
       content===undefined?<p role="status"><i className="media-spinner"/> {zh?'正在读取…':'Loading…'}</p>:<pre>{content||'—'}</pre>}
    </div>}
    {saveError && <p role="alert" className="error">{saveError}</p>}
    <footer className="modal-actions">
      {skill.canToggle && <button type="button" disabled={saving} onClick={()=>void toggle()}>{saving && <i className="media-spinner"/>}{skill.enabled?(zh?'停用':'Disable'):(zh?'启用':'Enable')}</button>}
      <button type="button" className="primary" disabled={!canUse(skill)||saving} onClick={()=>onUse(skill.name)}>{zh?'在对话中使用':'Use in chat'}<ArrowRightIcon size={14}/></button>
    </footer>
  </Dialog>;
}

export function Skills({service,lang='en',onUse,active=true}:Props) {
  const zh=lang.startsWith('zh');
  const [catalog,setCatalog]=useState<Catalog>();
  const [query,setQuery]=useState('');
  const [source,setSource]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(false);
  const [pins,setPins]=useState(pinsFromStorage);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [selected,setSelected]=useState<Skill>();
  const [importing,setImporting]=useState(false);
  const [limit,setLimit]=useState(40);
  const rows=catalog?.skills;
  const matches=useMemo(()=>filterSkills(rows??[],query,source,pins),[rows,query,source,pins]);
  const sources=useMemo(()=>Array.from(new Set(rows?.map(s=>s.source))),[rows]);
  const identity=service?.sessionId;
  useEffect(()=>{setSelected(undefined);setImporting(false);setCatalog(undefined);setSource('');setQuery('');setNotice('');},[identity]);
  useEffect(()=>{
    if(!service||!active)return;
    const req=new AbortController();setLoading(true);setError('');
    void service.list(req.signal).then(data=>{if(!req.signal.aborted)setCatalog(data);},err=>{if(!req.signal.aborted)setError(failure(err,zh));}).finally(()=>{if(!req.signal.aborted)setLoading(false);});
    return ()=>req.abort();
  },[service,refresh,active,zh]);
  function togglePin(skill:Skill){
    const next=new Set(pins),id=skillKey(skill);if(next.has(id))next.delete(id);else next.add(id);setPins(next);
    try{localStorage.setItem(key,JSON.stringify([...next]));}catch{setNotice(zh?'置顶仅在本次浏览期间有效。':'Pins are temporary in this browser.');}
  }
  function reload(){setRefresh(v=>v+1);}
  function use(name:string){setSelected(undefined);onUse(name);}
  const importLabel=zh?'从 GitHub 导入':'Import from GitHub';
  return <main className="skills-page"><div className="skills-content">
    <header className="skills-heading"><h1>{zh?'技能':'Skills'}</h1><span className="spacer"/>
      <IconButton icon={ArrowClockwiseIcon} label={zh?'刷新技能':'Refresh skills'} disabled={!service||loading} onClick={()=>{setNotice('');reload();}}/>
      <button className="primary" disabled={!service||loading||catalog?.readOnly} onClick={()=>setImporting(true)}><GithubLogoIcon size={17}/>{importLabel}</button>
    </header>
    <p className="skills-note">{zh?'选择技能，在对话中插入 /技能名。发送前可以继续编辑。':'Choose a skill to insert its /name into your draft. You can edit before sending.'}</p>
    <div className="skills-toolbar"><label><MagnifyingGlassIcon size={16}/><input type="search" aria-label={zh?'搜索技能':'Search skills'} placeholder={zh?'搜索名称、描述或路径':'Search name, description or path'} value={query} onChange={e=>{setLimit(40);setQuery(e.target.value);}}/></label>
      <Picker value={source} aria-label={zh?'筛选来源':'Filter source'} onChange={e=>{setLimit(40);setSource(e.target.value);}}>
        <option value="">{zh?'全部来源':'All sources'}</option><option value=":pinned">{zh?'已置顶':'Pinned'}</option>
        {sources.map(s=><option key={s} value={s}>{label(s,zh)}</option>)}
      </Picker>
    </div>
    {notice && <p className="skills-note" role="status">{notice}</p>}
    {!service && <p className="skills-note">{zh?'请在 DSH 中打开技能目录。':'Open DSH to browse your skills.'}</p>}
    {catalog?.readOnly && <p className="skills-note">{zh?'已连接会话目录，仅显示当前可手动调用的技能。管理服务暂不可用。':'Only manually invocable session skills are available. The management service is offline.'}</p>}
    {catalog && !catalog.complete && <p className="skills-note">{zh?'部分来源未加载完成，请稍后刷新。':'Some sources could not be loaded. Refresh to retry.'}</p>}
    {error && <p role="alert" className="error">{error} <button onClick={reload}>{zh?'重试':'Retry'}</button></p>}
    {loading?<p className="skills-note" role="status"><i className="media-spinner"/> {zh?'正在读取技能…':'Loading skills…'}</p>:
      catalog && <div className="skills-list"><div className="skills-count">{zh?`${matches.length} 项技能`:`${matches.length} skill${matches.length===1?'':'s'}`}</div>
        {!matches.length && <p className="skills-note">{query||source?(zh?'未找到匹配的技能。':'No skills match these filters.'):(zh?'当前目录中没有技能。':'No skills in this catalog.')}</p>}
        {matches.slice(0,limit).map(skill=>{
          const id=skillKey(skill),pinned=pins.has(id);
          return <div key={id} className="skill-row" data-source={skill.source}>
            <IconButton className="skill-pin" size={16} label={`${pinned?(zh?'取消置顶':'Unpin'):(zh?'置顶':'Pin')} ${skill.name}`} icon={PushPinIcon} aria-pressed={pinned} onClick={()=>togglePin(skill)}/>
            <button className="skill-info" aria-label={skill.name} type="button" onClick={()=>setSelected(skill)}>
              <span className="skill-name"><strong>{skill.name}</strong><small>{label(skill.source,zh)}</small></span>
              <span className="skill-description">{skill.description}</span>
              {!canUse(skill) && <small>{skill.enabled?(zh?'仅供模型调用':'Model only'):(zh?'已停用':'Disabled')}</small>}
            </button>
            {canUse(skill) && <button type="button" className="skill-use" aria-label={`${zh?'使用':'Use'} ${skill.name}`} onClick={()=>use(skill.name)}>{zh?'使用':'Use'}<ArrowRightIcon size={13}/></button>}
            <IconButton icon={CaretRightIcon} label={`${zh?'查看详情':'View details'} ${skill.name}`} size={14} onClick={()=>setSelected(skill)}/>
          </div>;
        })}
        {limit<matches.length && <button className="skills-more" onClick={()=>setLimit(n=>n+40)}>{zh?'显示更多技能':'Show more skills'}</button>}
      </div>}
    {service && selected && <SkillDetail service={service} skill={selected} active={active} zh={zh} readOnly={!!catalog?.readOnly} onUse={use} close={()=>setSelected(undefined)} updated={()=>{setSelected(undefined);setNotice((zh?'已更新技能 ':'Updated ')+selected.name);reload();}}/>}
    {service && importing && <Importer {...{service,zh,active}} close={()=>setImporting(false)} installed={name=>{setImporting(false);setSource('');setQuery('');setNotice((zh?'已导入技能 ':'Imported ')+name);reload();}}/>}
  </div></main>;
}
