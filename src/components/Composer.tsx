import { useRef, useState } from 'react';
import { ArrowUpIcon, FileTextIcon, FolderSimpleIcon, PaperclipIcon, PlusIcon, StopIcon, XIcon } from '@phosphor-icons/react';
import { unwrap, type Selection } from '../session';
import { promptText } from '../desktop';
import type { WorkspaceActions } from '../actions';
import { IconButton, Menu } from './Controls';
import { ModelPicker } from './ModelPicker';
import { PermissionPicker } from './PermissionPicker';
import { LiveStatus } from './ConversationContent';
import { ComputerMenu } from './ComputerMenu';
import { DraftMedia, UploadStatus } from './Media';
import { checkFiles, type Transfer } from '../media';
import { searchRequest } from '../activity';
import { UsageTotals, ContextMeter } from './Usage';
import { SearchOptions } from './SearchOptions';
import { GlobeIcon } from '@phosphor-icons/react';
import { RequestCard } from './RequestCard';

export type Draft = {
  text:string; instructions:string; files:File[]; sending:boolean; error?:string;
  selection?:Selection; permission?:string; preset?:string; transfer?:Transfer;
  controller?:AbortController; reuseId?:string; retry?:boolean; web?:boolean;
};
export const emptyDraft: Draft = {
  text:'', instructions:'', files:[], sending:false, error:undefined, selection:undefined, permission:undefined, preset:undefined,
  transfer:undefined,controller:undefined,reuseId:undefined,retry:false,web:false,
};
export type DraftChange = Partial<Draft> | ((previous:Draft)=>Partial<Draft>);
export type DraftStore = { draft: Draft; update(change: DraftChange): void };

export function Composer({ route, project, runtime, t, draft, update, editInstructions, prefs, submitted, go, addFiles, transfers, inspector, embeddedTarget }: WorkspaceActions & DraftStore) {
  const lang=inspector.lang,zh=lang.startsWith('zh');
  const [webDialog,setWebDialog]=useState(false);
  const searchTitle=zh?'联网搜索':'Web search';
  const code = route.mode === 'code';
  const thread = route.page === 'thread';
  const [stopping, setStopping] = useState(false);
  const lock = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const [selecting, setSelecting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const live = thread && runtime?.current?.id === route.id;
  const state = live ? runtime?.lifecycle : undefined;
  const running = state?.running || state?.awaitingFirstTurn;
  const blocked = !runtime ? '' : thread ? (!live || !runtime.session ? t('missing') : runtime.pending ? t('pending') :
    runtime.blocked || (!runtime.canSend ? t('readonly') : state?.openState !== 'open' ? state?.openError?.message || t('loading') : '')) : !runtime.canCreate ? t('readonly') : '';
  const disabled = !!blocked || !!running || draft.sending || selecting || switching || (!draft.text.trim() && !draft.files.length);
  const showError = (reason: unknown) => update({error:reason instanceof Error ? reason.message : t('failed')});
  async function submit() {
    if (lock.current || disabled) return;
    if (!runtime) { update({error:t('offline')}); return; }
    if (draft.files.length && thread && !runtime.canUpload) {update({error:t('uploadFailed')});return;}
    const problem=checkFiles(draft.files,runtime.limits,t);
    if (problem) {update({error:problem});return;}
    const controller=new AbortController();
    lock.current = true;
    transfers.add(controller);
    update({sending:true,controller,error:undefined,retry:false,transfer:{stage:'preparing'}});
    let awaitingReceipt=false;
    try {
      const model = runtime.directory?.store.getSnapshot();
      const id = await runtime.submit({
        text:promptText(route.mode,prefs,draft.instructions,draft.web?searchRequest(draft.text,zh):draft.text), files:draft.files,
        workflow:code && prefs.workflows, workflowPrompt:prefs.workflowPrompt,
        signal:controller.signal,t,reuseId:draft.reuseId,onCreated:reuseId=>update({reuseId}),
        progress:transfer=>{awaitingReceipt=transfer.stage==='sending';update({transfer});},
        ...(thread ? {id:route.id} : {workspaceId:project?.workspaceId,
          selection:draft.selection ?? (model?.groups.some(g => g.id === model.current?.provider && g.models.some(m => m.id === model.current?.model)) ? model.current ?? undefined : undefined),
          permission:draft.permission,
          preset:code ? (draft.preset ?? prefs.preset) || undefined : runtime.presets.find(p => p.id === 'chat')?.id}),
      });
      update(emptyDraft);
      submitted(id);
    } catch (error) {
      showError(error);
      update({retry:!!draft.files.length && !awaitingReceipt});
    } finally {
      transfers.delete(controller);
      update({sending:false,controller:undefined,transfer:undefined});
      lock.current=false;
    }
  }
  async function stop() {
    if (!live || !runtime?.session || !runtime.canStop || stopping) return;
    setStopping(true);
    try { unwrap(await runtime.session.cancel()); } catch (error) { showError(error); }
    finally { setStopping(false); }
  }
  const action = running
    ? <IconButton icon={StopIcon} label={t('stop')} disabled={stopping || !runtime?.canStop} onClick={stop}/>
    : <IconButton icon={ArrowUpIcon} label={t('send')} className="send" size={18} disabled={disabled} onClick={submit}/>;
  const extras = <Menu className="icon-button add-content" disabled={draft.sending} label={t('add')} items={[
    {label:searchTitle,icon:GlobeIcon,action:()=>setWebDialog(true)},
    {label:t('attach'), icon:PaperclipIcon, action:() => {
      if (thread && !runtime?.canUpload) update({error:t('uploadFailed')});
      else picker.current?.click();
    }},
    {label:t(draft.instructions ? 'edit' : 'instructions'), icon:FileTextIcon, action:editInstructions},
    {label:t('projects'), icon:FolderSimpleIcon, action:() => go({mode:route.mode, page:'projects'})},
  ]}><PlusIcon size={19}/></Menu>;
  const controls = <>
    {runtime && <ContextMeter usage={runtime.usage} t={t} lang={lang} blank={!live} selection={draft.selection}/>}
    {runtime?.directory ? <ModelPicker directory={runtime.directory} t={t} setSelecting={setSelecting} onError={showError}
      showEffort={prefs.modelHints} staged={draft.selection} stage={thread ? undefined : selection => update({selection})}/>
      : <button type="button" className="model-button" onClick={() => update({error:t(runtime ? 'noSession' : 'offline')})}>{t('model')}</button>}
    {runtime && runtime.permissions.length>0 && <PermissionPicker runtime={runtime} t={t} onError={showError} staged={draft.permission}
      disabled={draft.sending || switching || (thread && !live)} setBusy={setSwitching}
      stage={thread ? undefined : permission => update({permission,error:undefined})}/>}
  </>;
  return <div className={`composer ${code ? 'task' : 'message'} ${thread ? 'reply' : 'initial'}`}>
    {webDialog && <SearchOptions runtime={runtime} enabled={!!draft.web} zh={zh} choose={web=>update({web})} close={()=>setWebDialog(false)}/>}
    {draft.web && <button className="web-active" disabled={draft.sending} onClick={()=>update({web:false})} title={zh?'取消联网搜索':'Remove web search'}><GlobeIcon size={14}/>{searchTitle}<XIcon size={12}/></button>}
    {draft.error && <div className="feedback error" role="alert"><span>{draft.error}</span>
      {draft.retry && <button type="button" className="soft-button" disabled={disabled} onClick={submit}>{t('retry')}</button>}
      <IconButton label={t('closeWindow')} icon={XIcon} onClick={() => update({error:undefined})}/></div>}
    {draft.sending && draft.files.length>0 && draft.transfer
      ? <UploadStatus progress={draft.transfer} t={t} cancel={()=>draft.controller?.abort()}/>
      : !blocked && draft.sending && !runtime?.phase && <LiveStatus phase="progressSending" label={t('progressSending')}/>}
    {live && runtime?.interaction ? <RequestCard key={runtime.interaction.request.key} interaction={runtime.interaction} lang={lang} t={t}/> :
      blocked && <div className="feedback" role="status">
      {blocked}
      {live && runtime?.pending && <button className="primary" onClick={runtime.close}>{t('close')}</button>}
    </div>}
    {live && !!runtime?.reopenQuestions?.length && <div className="request-reopen">{runtime.reopenQuestions.map(item=>
      <button className="soft-button" key={item.callId} title={item.title} onClick={()=>{
        try{if(!item.reveal())update({error:t('unavailable')});}catch(e){showError(e);}
      }}>{zh?'回答问题':'Answer question'}<span className="truncate">{item.title}</span></button>)}</div>}
    <input hidden type="file" multiple ref={picker} disabled={draft.sending} onChange={event => {
      const files=Array.from(event.currentTarget.files ?? []);
      if (files.length) addFiles(files);
      event.currentTarget.value = '';
    }}/>
    {draft.instructions && <div className="attachments"><button disabled={draft.sending} onClick={editInstructions}><FileTextIcon size={15}/>{t('edit')}</button></div>}
    <div className="input-box">
      {draft.files.length>0 && <DraftMedia files={draft.files} disabled={draft.sending} t={t}
        remove={index=>update(previous=>({files:previous.files.filter((_,i)=>i!==index),error:undefined,retry:false}))}/>}
      {code && extras}
      <textarea rows={1} aria-label={code ? t('task') : t('chat')} readOnly={draft.sending} value={draft.text}
        placeholder={code ? t('task') : thread ? t('reply') : t('message')}
        onChange={event => update({text:event.target.value, error:undefined})}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter' && !event.shiftKey && (prefs.enter || event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            if (!event.repeat) void submit();
          }
        }}/>
      {code ? action : <div className="chat-toolbar">{extras}<span className="spacer"/>{controls}{action}</div>}
    </div>
    {(code || runtime) && <div className="code-toolbar">
      <div className="composer-status">
        {code && <ComputerMenu t={t} path={thread ? runtime?.current?.cwd ?? project?.path : project?.path} disabled={draft.sending}
          onTerminal={() => embeddedTarget({kind:'terminal'})} onConnect={target => embeddedTarget({kind:'terminal', destination:target})}/>}
        {runtime && <UsageTotals usage={runtime.usage} t={t} lang={lang} blank={!live} loading={thread && !live} selection={draft.selection}/>}
        <IconButton className="web-toggle" label={searchTitle} icon={GlobeIcon} size={15} disabled={draft.sending} aria-pressed={!!draft.web} onClick={()=>setWebDialog(true)}/>
      </div>
      {code && <div className="code-toolbar__controls">{controls}</div>}
    </div>}
    {live && prefs.showUsage && runtime?.usage.turnCount!==undefined && runtime.usage.steps!==undefined &&
      <small className="usage-info">{t('turns')} {runtime.usage.turnCount} · {t('steps')} {runtime.usage.steps}
        {runtime.usage.loadedOnly?.some(key=>key==='turnCount'||key==='steps') && (zh?'（已加载）':' (loaded)')}</small>}
  </div>;
}
