import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwiseIcon, CheckIcon, MagnifyingGlassIcon, PlusIcon, XIcon } from '@phosphor-icons/react';
import type { Runtime, Selection } from '../session';
import type { Route } from '../desktop';
import type { Translate } from '../locale';
import { ModelIssue, type ModelFields, type ModelPage, type ModelSettingsService, type PendingKey, type ProviderDraft } from '../modelSettings';
import { Dialog, IconButton, Picker } from './Controls';

type Props = {runtime?:Runtime;route:Route;zh:boolean;t:Translate;selection?:Selection;sending:boolean;stage(value:Selection):void};
const blank=():ModelFields=>({id:'',name:'',context:'',output:'',vision:false,reasoning:false});
const protocolNames:Record<string,string>={
  'openai-completions':'OpenAI Chat Completions','openai-responses':'OpenAI Responses',
  'anthropic-messages':'Anthropic Messages','google-generative-ai':'Google Gemini',
};
const errors:Record<ModelIssue['code'],[string,string]>={
  catalog:['暂时无法读取 DSH 模型目录，请刷新重试。','Could not load the DSH catalog. Refresh to try again.'],
  readOnly:['此 DSH 配置只允许查看。','These settings are read-only.'],
  route:['服务商 ID 须以小写字母开头，可包含小写字母、数字和单个连字符。','Start the provider ID with a lowercase letter. Use lowercase letters, digits and single hyphens.'],
  taken:['此服务商 ID 已被 DSH 使用。请选择已有服务商，或更换 ID。','This ID is taken. Choose the existing provider or use another ID.'],
  endpoint:['请填写 HTTP 或 HTTPS 接口根地址，不要包含账号、密钥、查询参数或片段。','Use an HTTP(S) base URL without embedded credentials, query parameters or fragments.'],
  protocol:['请重新选择受支持的协议。','Select a supported API protocol.'],
  key:['请只粘贴密钥值，去掉引号、变量名和空格。','Paste the key only, without quotes, variable names or spaces.'],
  noKey:['请填写 API 密钥。','Enter the API key.'],
  keyUnavailable:['DSH 凭据服务不可写。请检查当前权限。','The DSH credential service is not writable. Check your access.'],
  keyExists:['这个 ID 对应的密钥已存在，未覆盖。请换一个服务商 ID 或在 DSH 中管理已有凭据。','The key reference already exists. Choose another provider ID or manage the existing key in DSH.'],
  keyWrite:['模型已保存，但密钥未确认写入。可单独重试密钥，或到 DSH 检查。','Model saved. Key storage is unconfirmed. Retry only the key or check DSH.'],
  modelId:['请填写每个模型的 ID。','Enter each model ID.'],
  duplicate:['此服务商已有同名模型，或列表中有重复的模型 ID。','This model ID is already listed for this provider.'],
  capacity:['请输入正整数或 128K、1M 等容量。最大输出不能大于上下文。','Use positive token counts such as 128K or 1M. Output cannot exceed context.'],
  stale:['DSH 中的配置已变化。请重新读取并核对后再保存。','Settings changed in DSH. Reload and review before saving.'],
  refused:['DSH 未接受配置。请检查服务商、模型参数和写入权限。','DSH declined these settings. Check the provider, model fields and write access.'],
  unknown:['未收到保存回执。请先刷新 DSH 配置确认结果，避免重复写入。','No save receipt. Refresh and check DSH before retrying.'],
  discovery:['未能获取模型。请检查地址、协议和密钥，或直接填写模型 ID。','Discovery failed. Check the endpoint, protocol and key, or type the model ID.'],
  busy:['已有操作正在进行，请稍候。','Another operation is in progress.'],
  selection:['当前会话无法切换到这个模型。请确认会话状态并刷新目录。','This session could not switch models. Check its state and refresh the catalog.'],
};
function problem(e:unknown,zh:boolean,fallback:ModelIssue['code']='refused'){
  return errors[e instanceof ModelIssue?e.code:fallback][zh?0:1];
}
function same(selection:Selection|null|undefined,provider:string,model:string){
  return selection?.provider===provider && selection.model===model;
}

export function ModelSettings({runtime:r,route,t,zh,selection,sending,stage}:Props){
  const api=r?.modelSettings;
  const [page,setPage]=useState<ModelPage>();
  const [query,setQuery]=useState('');
  const [editor,setEditor]=useState<ModelPage>();
  const [repair,setRepair]=useState<PendingKey>();
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const [switching,setSwitching]=useState(false);
  const [override,setOverride]=useState<Selection>();
  const [limit,setLimit]=useState(36);
  const sequence=useRef(0);
  const selecting=useRef(false);
  const currentThread=route.page==='thread';
  // The composer already has a DSH directory. Show it while reading the full
  // provider list instead of blocking browsing on optional settings services.
  const directory=r?.directory?.store.getSnapshot();
  const directorySelection=directory?.current;
  const groupsToShow=page?.groups ?? directory?.groups;
  const ready=!!page || !!groupsToShow?.length;
  const current=currentThread ? (r?.current?.id===route.id ? directorySelection : null)
    : selection ?? directorySelection ?? page?.default;
  const active=override??current;
  const refresh=useCallback(async()=>{
    if(!api)return;
    const request=++sequence.current;
    setReading(true);
    try{
      const next=await api.load();
      if(sequence.current!==request)return;
      setPage(next);
      setError('');
    }catch(e){
      if(sequence.current===request)setError(problem(e,zh,'catalog'));
    }finally{if(sequence.current===request)setReading(false);}
  },[api,zh]);
  useEffect(()=>{
    if(!api)return;
    void refresh();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const off=api.watch(()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>void refresh(),180);
    });
    return ()=>{sequence.current++;clearTimeout(timer);off();};
  },[api,refresh]);
  useEffect(()=>{setOverride(undefined);},[current?.provider,current?.model,route.id,route.page]);
  const list=useMemo(()=>{
    const needle=query.trim().toLowerCase();
    const groups=new Map((groupsToShow??[]).map(g=>[g.id,{id:g.id,name:g.name,
      models:new Map(g.models.map(m=>[m.id,{id:m.id,name:m.name,available:true}])),missingKey:undefined as PendingKey|undefined}]));
    for(const profile of page?.targets??[]){
      const group=groups.get(profile.id) ?? {id:profile.id,name:profile.name,models:new Map(),missingKey:undefined};
      group.missingKey=profile.missingKey;
      for(const m of profile.models)if(!group.models.has(m.id))group.models.set(m.id,{id:m.id,name:m.name||m.id,available:false});
      groups.set(profile.id,group);
    }
    return [...groups.values()].flatMap(group=>[...group.models.values()]
      .filter(m=>!needle || [group.name,group.id,m.name,m.id].some(s=>s?.toLowerCase().includes(needle)))
      .map(model=>({group,model})));
  },[page,groupsToShow,query]);
  const life=r?.lifecycle;
  const blocked=sending || switching || (currentThread && (!r?.directory || r.current?.id!==route.id || !life ||
    life.openState!=='open' || life.removed || life.running || life.awaitingFirstTurn || life.pendingSubmissions.length>0 || r.pending));
  const useText=currentThread?(zh?'切换到此模型':'Use in session'):(zh?'用于新会话':'Use for new chat');
  async function choose(next:Selection){
    if(blocked || selecting.current)return;
    selecting.current=true;
    setSwitching(true);setNotice('');setError('');
    try{
      if(currentThread){
        const state=r?.session?.getSnapshot();
        if(!r?.directory || r.current?.id!==route.id || !state || state.openState!=='open' || state.running || state.removed || state.awaitingFirstTurn
          || state.pendingSubmissions.length || !(await r.directory.select(next)).ok)throw new ModelIssue('selection');
        setNotice(zh?'已切换当前会话的模型。':'Model switched for this session.');
      }else{
        stage(next);
        setNotice(zh?'已为新会话选好模型，发送第一条消息时生效。':'Selected for the new chat. It takes effect on the first message.');
      }
      setOverride(next);
    }catch(e){setError(problem(e,zh,'selection'));}
    finally{selecting.current=false;setSwitching(false);}
  }
  if(!api)return <p className="pref-note">{zh?'连接 DSH 后即可读取和添加模型。':'Connect to DSH to view and add models.'}</p>;
  return <section className="model-config">
    <div className="models-intro">
      <p>{zh?'从 DSH 读取已配置的模型，新增配置会同步到 DSH。':'View models configured in DSH. New providers and models are saved in DSH.'}</p>
      <div>
        <IconButton icon={ArrowClockwiseIcon} label={zh?'刷新模型':'Refresh models'} disabled={reading || switching}
          onClick={()=>{setNotice('');void refresh();void r.directory?.load().catch(()=>{});}}/>
        <button type="button" className="primary" disabled={!page?.writable || reading || switching} onClick={()=>{setNotice('');setEditor(page);}}>
          <PlusIcon size={15}/>{t('addModel')}</button>
      </div>
    </div>
    {page && !page.writable && <p className="model-note">{page.configUnavailable ?
      zh?'当前 DSH 未提供可写的自定义模型配置，仍可使用目录中的模型。':'DSH does not expose custom provider settings. Catalog models are still available.'
      :errors.readOnly[zh?0:1]}</p>}
    {page && page.failed.length>0 && <p className="model-note">{zh?'暂时无法读取以下服务商的模型。':'Some providers could not be read.'} {page.failed.join('、')}</p>}
    {currentThread && <p className="model-note">{blocked && !switching
      ? zh?'会话正在运行或暂不可用，稍后再切换。':'Wait until this session is idle before switching.'
      : zh?'切换将应用到当前会话。DSH 也会尝试将它保存为默认模型。':'Switching updates this chat. DSH also tries to save the selection as its default.'}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p className="model-success" role="status"><CheckIcon size={15}/>{notice}</p>}
    {reading && !ready && <p role="status" className="pref-note">{t('loading')}</p>}
    {ready && <>
      <label className="model-filter"><MagnifyingGlassIcon size={15}/>
        <input type="search" aria-label={zh?'搜索模型':'Search models'} placeholder={zh?'搜索服务商、模型名称或 ID':'Search providers, model names or IDs'}
          value={query} onChange={event=>{setQuery(event.target.value);setLimit(36);}}/><small>{list.length}</small>
      </label>
      <div className="model-catalog" aria-busy={reading}>
        {list.slice(0,limit).map(({group,model},i)=>{
          const checked=same(active,group.id,model.id),standard=same(page?.default,group.id,model.id);
          return <div key={JSON.stringify([group.id,model.id])}>
            {list[i-1]?.group!==group && <h3>{group.name || group.id}{group.name && group.name!==group.id && <small>{group.id}</small>}
              {group.missingKey && <button type="button" className="soft-button" disabled={reading || switching}
                onClick={()=>setRepair(group.missingKey)}>{zh?'补填密钥':'Add missing key'}</button>}
            </h3>}
            <div className="model-row" data-chosen={checked}>
              <div><strong>{model.name||model.id}</strong>{model.name && model.name!==model.id && <small>{model.id}</small>}</div>
              {standard && <small className="model-default">{zh?'DSH 默认':'DSH default'}</small>}
              {!model.available ? <small>{zh?'暂不可用':'Unavailable'}</small> : <button type="button" className="soft-button" disabled={!!blocked || checked} aria-pressed={checked}
                aria-label={(checked?(zh?'已选':'Selected'):useText)+' · '+group.id+' / '+model.id}
                onClick={()=>void choose({provider:group.id,model:model.id})}>
                {checked?<><CheckIcon size={14}/>{zh?'已选':'Selected'}</>:useText}</button>}
            </div>
          </div>;
        })}
        {list.length>limit && <button type="button" className="soft-button" onClick={()=>setLimit(n=>n+36)}>{zh?'显示更多':'Show more'} ({list.length-limit})</button>}
        {!list.length && <p className="pref-note">{query?(zh?'没有匹配的模型。':'No matching models.'):t('emptyModels')}</p>}
      </div>
    </>}
    {repair && <KeyEditor api={api} pending={repair} zh={zh} t={t} close={()=>setRepair(undefined)} saved={()=>{
      setRepair(undefined);setNotice(zh?'已补填密钥，正在刷新模型。':'Key saved. Refreshing models.');
      void refresh();void r.directory?.load().catch(()=>{});
    }}/>}
    {editor && <ProviderEditor api={api} initial={editor} zh={zh} t={t} close={()=>setEditor(undefined)}
      saved={(provider,id)=>{
        setEditor(undefined);setQuery(id);setLimit(36);setNotice((zh?'已保存到 DSH。':'Saved to DSH. ')+provider+' / '+id);
        void refresh();void r.directory?.load().catch(()=>{});
      }}/>}
  </section>;
}

function KeyEditor({api,pending,zh,t,close,saved}:{
  api:ModelSettingsService;pending:PendingKey;zh:boolean;t:Translate;close():void;saved():void;
}){
  const label=zh?'补填密钥':'Add missing key';
  const key=useRef<HTMLInputElement>(null);
  const lock=useRef(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const hide=()=>{if(!lock.current)close();};
  async function save(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await api.retryKey(pending,key.current?.value??'');saved();}
    catch(e){setError(problem(e,zh,'keyWrite'));}
    finally{lock.current=false;setBusy(false);}
  }
  return <Dialog label={label} className="provider-editor" dismiss={hide}>
    <header><h2>{label}</h2><IconButton label={t('closeWindow')} icon={XIcon} onClick={hide} disabled={busy}/></header>
    <div className="provider-scroll">
      <p className="model-note">{zh?'仅为此服务商的空凭据补填密钥。':'Fill the empty DSH credential for this provider.'} {pending.route} · {pending.ref}</p>
      {pending.origin && <p className="model-note">{zh?'请确认服务地址可信。':'Verify you trust this endpoint.'} {pending.origin}</p>}
      <label>{zh?'API 密钥':'API key'}<input ref={key} type="password" autoComplete="new-password" spellCheck={false} disabled={busy}/></label>
    </div>
    <footer>{error && <p role="alert" className="error">{error}</p>}
      <div><button type="button" className="soft-button" disabled={busy} onClick={hide}>{t('cancel')}</button>
      <button type="button" className="primary" disabled={busy} onClick={()=>void save()}>{busy?t('loading'):zh?'保存到 DSH':'Save to DSH'}</button></div>
    </footer>
  </Dialog>;
}

function ProviderEditor({api,initial,zh,t,close,saved}:{
  api:ModelSettingsService;initial:ModelPage;zh:boolean;t:Translate;close():void;saved(route:string,model:string):void;
}){
  const [page,setPage]=useState(initial);
  const [draft,setDraft]=useState<ProviderDraft>(()=>({existing:'',route:'',displayName:'',api:initial.protocols[0]??'',baseURL:'',models:[blank()]}));
  const [pending,setPending]=useState<PendingKey>();
  const [error,setError]=useState('');
  const [stale,setStale]=useState(false);
  const [busy,setBusy]=useState(false);
  const [results,setResults]=useState<ModelFields[]>();
  const [filter,setFilter]=useState('');
  const [resultLimit,setResultLimit]=useState(60);
  const [reveal,setReveal]=useState(false);
  const key=useRef<HTMLInputElement>(null);
  const lock=useRef(false);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const patch=(changes:Partial<ProviderDraft>)=>{
    setDraft(d=>({...d,...changes}));setError('');
    if('api' in changes || 'baseURL' in changes || 'existing' in changes){setResults(undefined);setFilter('');}
  };
  const update=(index:number,change:Partial<ModelFields>)=>patch({models:draft.models.map((m,i)=>i===index?{...m,...change}:m)});
  const target=page.targets.find(profile=>profile.id===draft.existing);
  const candidates=useMemo(()=>{
    const needle=filter.trim().toLowerCase();
    return needle ? results?.filter(m=>m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle)) : results;
  },[results,filter]);
  const selectedIds=useMemo(()=>new Set(draft.models.map(m=>m.id.trim())),[draft.models]);
  const addressHint=draft.api==='anthropic-messages'?'https://api.example.com':draft.api==='google-generative-ai'?'https://api.example.com/v1beta':'https://api.example.com/v1';
  const secure=/^https:\/\//i.test(draft.baseURL.trim());
  const frozen=busy || !!pending;
  function hide(){if(!lock.current)close();}
  async function run(action:'save'|'discover'|'reload'){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const secret=key.current?.value??'';
      if(action==='reload'){
        const next=await api.load();
        if(!alive.current)return;
        if(draft.existing && !next.targets.some(v=>v.id===draft.existing))throw new ModelIssue('stale');
        setPage(next);setStale(false);
      }else if(action==='discover'){
        const entries=await api.discover(page,draft,secret);
        if(alive.current){setResults(entries);setFilter('');setResultLimit(60);}
      }else if(pending){
        await api.retryKey(pending,secret);
        if(alive.current)saved(pending.route,draft.models[0].id.trim());
      }else{
        const result=await api.save(page,draft,secret);
        if(!alive.current)return;
        if(result.pending){setPending(result.pending);setError(errors.keyWrite[zh?0:1]);}
        else saved(result.route,result.model);
      }
    }catch(e){
      if(!alive.current)return;
      setError(problem(e,zh,action==='discover'?'discovery':'refused'));
      if(e instanceof ModelIssue && ['stale','unknown'].includes(e.code))setStale(true);
    }finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  return <Dialog label={t('addModel')} className="provider-editor" dismiss={hide}>
    <header><h2>{t('addModel')}</h2><IconButton label={t('closeWindow')} icon={XIcon} onClick={hide} disabled={busy}/></header>
    <div className="provider-scroll">
      <label>{zh?'添加到':'Add to'}
        <Picker aria-label={zh?'添加到':'Add to'} disabled={frozen} value={draft.existing} onChange={event=>{setReveal(false);patch({existing:event.target.value});}}>
          <option value="">{zh?'新建服务商':'New provider'}</option>
          {page.targets.map(p=><option key={p.id} value={p.id}>{p.name===p.id?p.id:p.name+' · '+p.id}</option>)}
        </Picker>
      </label>
      {draft.existing ? <p className="model-note">{zh?'保留已有模型、接口和密钥，只追加下面的模型。':'Keep existing models, endpoint and key. Only append the models below.'} ({target?.models.length??0})</p> :
      <>
        <div className="provider-pair">
          <label>{zh?'服务商 ID':'Provider ID'}<input value={draft.route} spellCheck={false} autoCapitalize="none" disabled={frozen} placeholder="my-provider"
            onChange={e=>patch({route:e.target.value})}/></label>
          <label>{zh?'显示名称（可选）':'Display name (optional)'}<input disabled={frozen} value={draft.displayName} placeholder={zh?'例如，本地推理服务':'Local inference'}
            onChange={e=>patch({displayName:e.target.value})}/></label>
        </div>
        <div className="provider-pair">
          <label>{zh?'接口协议':'API protocol'}<Picker aria-label={zh?'接口协议':'API protocol'} disabled={frozen} value={draft.api}
            onChange={e=>patch({api:e.target.value})}>{page.protocols.map(v=><option value={v} key={v}>{protocolNames[v]||v}</option>)}</Picker>
          </label>
          <label>{zh?'接口地址':'Base URL'}<input type="url" autoComplete="off" spellCheck={false} disabled={frozen} placeholder={addressHint} value={draft.baseURL}
            onChange={e=>patch({baseURL:e.target.value})}/></label>
        </div>
        <label>{zh?'API 密钥':'API key'}
          <span className="provider-key"><input ref={key} disabled={busy || !page.canStoreKey} type={reveal?'text':'password'}
            autoComplete="new-password" autoCorrect="off" spellCheck={false} autoCapitalize="none" aria-label={zh?'API 密钥':'API key'}
            onChange={()=>{setResults(undefined);setError('');}} placeholder={!page.canStoreKey?(zh?'凭据服务不可用':'Credentials unavailable'):draft.api==='google-generative-ai'?(zh?'必填':'Required'):(zh?'无需密钥的接口可留空':'Optional for keyless endpoints')}/>
            <button type="button" disabled={busy || !page.canStoreKey} onClick={()=>setReveal(v=>!v)}>{reveal?(zh?'隐藏':'Hide'):(zh?'显示':'Show')}</button></span>
        </label>
        <p className="model-note">{zh?'密钥仅由 DSH 凭据服务保存。点击「获取模型」时，DSH 会向填写的地址请求模型列表。':'DSH stores keys in its credential service. Fetch models asks DSH to query the entered endpoint.'}</p>
        {!secure && /^http:/i.test(draft.baseURL.trim()) && <p className="model-warn">{zh?'HTTP 不加密传输，请确认这是可信的本地服务。':'HTTP is unencrypted. Check that this is a trusted local service.'}</p>}
      </>}
      <div className="model-edit-head"><strong>{zh?'模型列表':'Models'}</strong>
        {!draft.existing && page.canDiscover && <button type="button" className="soft-button" disabled={frozen} onClick={()=>void run('discover')}>
          <ArrowClockwiseIcon size={14}/>{zh?'获取模型':'Fetch models'}</button>}
      </div>
      {candidates && <section className="model-results">
        {!!results && results.length>6 && <input type="search" aria-label={zh?'筛选返回的模型':'Filter discovered models'} placeholder={zh?'筛选模型':'Filter models'} value={filter} onChange={e=>{setFilter(e.target.value);setResultLimit(60);}}/>}
        {candidates.length===0 && <p className="model-note">{zh?'没有返回匹配的模型，可手动填写。':'No matching models. You can enter an ID below.'}</p>}
        {candidates.slice(0,resultLimit).map(row=>{
          const included=selectedIds.has(row.id);
          return <button key={row.id} type="button" disabled={frozen || included} onClick={()=>{
            const index=draft.models.findIndex(m=>!m.id && !m.name && !m.context && !m.output && !m.vision && !m.reasoning);
            if(index!==-1)update(index,row);else patch({models:[...draft.models,row]});
          }}>{included?<CheckIcon size={14}/>:<PlusIcon size={14}/>}<span className="truncate">{row.id}</span></button>;
        })}
        {candidates.length>resultLimit && <button type="button" className="soft-button" disabled={frozen}
          onClick={()=>setResultLimit(n=>n+60)}>{zh?'显示更多':'Show more'} ({candidates.length-resultLimit})</button>}
      </section>}
      {draft.models.map((model,index)=><div className="model-edit" key={index}>
        <div className="provider-pair">
          <label>{zh?'模型 ID':'Model ID'}<input value={model.id} spellCheck={false} disabled={frozen} placeholder="model-id" onChange={e=>update(index,{id:e.target.value})}/></label>
          <label>{zh?'模型名称（可选）':'Model name (optional)'}<input disabled={frozen} value={model.name} placeholder={model.id|| (zh?'默认使用模型 ID':'Defaults to ID')} onChange={e=>update(index,{name:e.target.value})}/></label>
        </div>
        <div className="model-extra">
          <details open={model.context || model.output || model.vision || model.reasoning?true:undefined}>
            <summary>{zh?'上下文、输出和能力':'Capacity and features'}</summary>
            <div className="provider-pair">
              <label>{zh?'上下文长度':'Context window'}<input disabled={frozen} value={model.context} placeholder="128K" onChange={e=>update(index,{context:e.target.value})}/></label>
              <label>{zh?'最大输出':'Max output'}<input disabled={frozen} value={model.output} placeholder="8K" onChange={e=>update(index,{output:e.target.value})}/></label>
            </div>
            <div className="provider-checks">
              <label><input type="checkbox" disabled={frozen} checked={model.vision} onChange={e=>update(index,{vision:e.target.checked})}/>{zh?'支持图片':'Image input'}</label>
              <label><input type="checkbox" disabled={frozen} checked={model.reasoning} onChange={e=>update(index,{reasoning:e.target.checked})}/>{zh?'推理强度（低、中、高）':'Reasoning (low, medium, high)'}</label>
            </div>
          </details>
          {draft.models.length>1 && <IconButton label={zh?'移除模型':'Remove model'} icon={XIcon} disabled={frozen}
            onClick={()=>patch({models:draft.models.filter((_,i)=>i!==index)})}/>}
        </div>
      </div>)}
      <button type="button" className="soft-button" disabled={frozen} onClick={()=>patch({models:[...draft.models,blank()]})}>
        <PlusIcon size={14}/>{zh?'再添加一个模型':'Add another model'}</button>
    </div>
    <footer>
      {error && <p role="alert" className="error">{error}</p>}
      <div><button type="button" className="soft-button" onClick={hide} disabled={busy}>{pending?t('closeWindow'):t('cancel')}</button>
        {stale && !pending?<button type="button" className="primary" disabled={busy} onClick={()=>void run('reload')}>{zh?'重新读取':'Reload'}</button>:
          <button type="button" className="primary" disabled={busy || stale || !page.writable} onClick={()=>void run('save')}>{busy?t('loading'):pending?
            zh?'重试保存密钥':'Retry saving key':zh?'保存到 DSH':'Save to DSH'}</button>}
      </div>
    </footer>
  </Dialog>;
}
