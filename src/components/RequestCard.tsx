import { memo, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChatTeardropTextIcon, ShieldCheckIcon } from '@phosphor-icons/react';
import type { Translate } from '../locale';
import { answerFor, localized, progressFor, readCard, respond, type DraftAnswer, type Interaction, type Question, type ResponseAction } from '../requests';
import { Markdown } from './ConversationContent';

type Props = {interaction:Interaction;lang:string;t:Translate};
const Field=memo(function Field({q,index,answer,locked,zh,change}:{
  q:Question; index:number; answer:DraftAnswer; locked:boolean; zh:boolean;
  change(index:number,answer:DraftAnswer):void;
}) {
  const id=useId();
  const {selected,custom,skipped}=answer;
  const multi=!!q.multiSelect;
  const hasOptions=!!q.options?.length;
  function choose(label:string) {
    const next=multi ? selected.includes(label) ? selected.filter(s=>s!==label) : [...selected,label] : [label];
    change(index,{selected:next,custom:multi ? custom : '',skipped:false});
  }
  const placeholder=hasOptions ? multi ? (zh?'补充其他内容':'Add another answer') : (zh?'或输入其他答案':'Or enter another answer')
    : zh?'输入你的回答':'Enter your answer';
  return <div className="request-field" role="group" aria-labelledby={id}>
    <div className="request-prompt">
      <div><small>{q.header || (zh?'问题 ':'Question ')+(index+1)}{hasOptions && (multi ? zh?' · 多选':' · Select all that apply' : zh?' · 单选':' · Choose one')}</small>
        <p id={id}>{q.question}</p></div>
      <button type="button" disabled={locked} aria-pressed={skipped} onClick={()=>change(index,{...answer,skipped:!skipped})}>
        {skipped ? zh?'撤销跳过':'Undo skip' : zh?'跳过':'Skip'}</button>
    </div>
    {q.detail && <p className="request-detail">{q.detail}</p>}
    {!skipped && <>
      {q.options?.map(({label,description},i)=><label className="request-option" key={i}>
        <input name={id} type={multi?'checkbox':'radio'} value={label} checked={selected.includes(label)}
          disabled={locked} onChange={()=>choose(label)}/>
        <span>{label}{description && <small>{description}</small>}</span>
      </label>)}
      <textarea rows={1} aria-label={q.question} value={custom} placeholder={placeholder} disabled={locked}
        onChange={e=>{const value=e.currentTarget.value;change(index,{custom:value,skipped:false,selected:!multi && value.trim()?[]:selected});}}/>
    </>}
  </div>;
});

export const RequestCard=memo(function RequestCard({interaction,lang,t}:Props) {
  const {request}=interaction;
  const batch=request.kind==='approval' ? undefined : request;
  const progress=progressFor(request);
  const {drafts,busy,error}=useSyncExternalStore(progress.subscribe,progress.getSnapshot);
  const subscribe=useCallback((notify:()=>void)=>batch?.subscribe?.(notify) ?? (()=>{}),[batch]);
  const status=useSyncExternalStore(subscribe,()=>readCard(request));
  const zh=lang.startsWith('zh');
  const [rememberFor,setRememberFor]=useState<typeof request>();
  const remember=rememberFor===request;
  const [retry,setRetry]=useState(false);
  const surface=useRef<HTMLElement>(null);
  const heading=useId();
  const first=batch?.questions[0];
  const intent=first?.intent;
  const permission=request.kind==='approval' || intent?.kind==='approval';
  const plan=request.kind==='plan-review' || intent?.kind==='plan-review';
  const review=batch?.review;
  const locked=!!busy || !!status?.closed;
  const disabled=locked || (request.kind==='approval' ? !request.answerable : status?.channel==='none');
  const timer=status?.autoReject ?? status?.countdown;
  const hold=status?.autoReject?.hold;
  const canWait=!!status?.countdown && !!batch?.takeTime && (status.waitState==='counting' || status.waitState==='focused');
  const change=useCallback((index:number,draft:DraftAnswer)=>{
    const {drafts,busy}=progress.getSnapshot();
    if(busy)return;
    batch?.engage?.();
    progress.set({drafts:drafts.map((old,i)=>i===index?draft:old),error:undefined});
  },[progress,batch]);
  useEffect(()=>{
    if(!batch?.releaseFocus)return;
    const release=()=>batch.releaseFocus?.();
    const focus=()=>{if(surface.current?.contains(document.activeElement))batch.holdFocus?.();};
    window.addEventListener('blur',release);
    window.addEventListener('focus',focus);
    return ()=>{window.removeEventListener('blur',release);window.removeEventListener('focus',focus);release();};
  },[batch]);
  useEffect(()=>{
    if(busy==='waterfall' && status?.state==='continued' && status.channel==='rpc'){
      progress.set({busy:undefined});
      setRetry(true);
    }
  },[busy,status,progress]);

  const send=(action:ResponseAction)=>{
    setRetry(false);
    void respond(interaction,action,t('unavailable'));
  };
  const dismiss=<button type="button" className="request-secondary" disabled={locked} onClick={()=>send('dismiss')}>
    {review || batch?.dismissal==='hide' ? t('closeWindow') : t('cancel')}</button>;
  const decide=(allow:ResponseAction,reject:ResponseAction,approveLabel?:string)=><>
    <button type="button" className="request-secondary" disabled={disabled} onClick={()=>send(reject)}>{zh?'拒绝':'Reject'}</button>
    <button type="button" className="primary" disabled={disabled} onClick={()=>send(allow)}>
      {approveLabel || (zh?'仅允许一次':'Allow once')}</button>
  </>;
  let body:ReactNode,actions:ReactNode;
  if(request.kind==='approval'){
    const reason=localized(request.displayReason,lang) ?? request.reason;
    body=<><p className="request-title">{request.toolName}</p>
      <p className="request-detail">{reason || (zh?'此工具请求额外权限，是否允许本次操作？':'This tool needs extra permission. Allow this operation?')}</p>
      {interaction.command && <pre dir="ltr">{interaction.command}</pre>}</>;
    actions=decide('allowed-once','rejected');
  }else if(review){
    body=request.questions.map(q=>{
      const record=review.find(a=>a.id===q.id);
      return <div className="request-field" key={q.id}><p className="request-title">{q.question}</p>
        <p className="request-detail">{[...record?.selected??[],record?.custom].filter(Boolean).join('\n') || (zh?'已跳过':'Skipped')}</p></div>;
    });
    actions=request.dismiss && dismiss;
  }else if(first && intent?.kind==='approval'){
    const choice=remember && intent.remember ? intent.remember : intent;
    const answer=(value:string)=>({answers:[{id:first.id,selected:[value]}]});
    const detail=localized(intent.display?.detail,lang) ?? first.detail;
    body=<>
      {intent.subject?.name && <small>{intent.subject.name}</small>}
      <p className="request-title">{localized(intent.display?.question,lang) ?? first.question}</p>
      {detail && <p className="request-detail">{detail}</p>}
      {first.id==='cua-app-access' && <p className="request-warning">{zh?'允许后，助手可能看到窗口中的敏感信息并代你操作。请先核对应用和权限范围。':'Access may expose sensitive window content and allow actions on your behalf. Check the app and requested scope.'}</p>}
      {intent.remember && <label className="request-remember"><input type="checkbox" checked={remember} disabled={locked}
        onChange={e=>setRememberFor(e.currentTarget.checked ? request : undefined)}/>{zh?'记住我的决定':'Remember my decision'}</label>}
    </>;
    actions=decide(answer(choice.approve),answer(choice.reject),remember ? (zh?'允许':'Allow') : localized(intent.display?.approve,lang));
  }else if(first && plan && first.options?.length){
    body=<><p className="request-title">{first.question}</p>{first.detail && <Markdown text={first.detail} t={t} streaming={false}/>}</>;
    actions=<>{request.dismiss && <button type="button" className="request-secondary" disabled={locked} onClick={()=>send('dismiss')}>{zh?'继续讨论':'Discuss'}</button>}
      {first.options.map(o=><button type="button" disabled={disabled} key={o.label} title={o.description}
        className={o.label===intent?.approve?'primary':'request-secondary'}
        onClick={()=>send({answers:[{id:first.id,selected:[o.label]}]})}>{o.label}</button>)}</>;
  }else{
    const complete=drafts.every(d=>d.skipped || d.selected.length || d.custom.trim());
    body=request.questions.map((q,i)=><Field key={q.id} q={q} index={i} answer={drafts[i]} locked={locked} zh={zh} change={change}/>);
    actions=<>{request.dismiss && dismiss}
      <button type="button" className="primary" disabled={disabled || !complete}
        onClick={()=>send({answers:request.questions.map((q,i)=>answerFor(q,drafts[i]))})}>{zh?'提交回答':'Submit answers'}</button></>;
  }
  const title=review ? (zh?'已提交的回答':'Submitted answers') : permission ? (zh?'权限请求':'Permission request') :
    plan ? (zh?'确认计划':'Review plan') : (zh?'需要你的回答':'Your input is needed');
  const Icon=permission ? ShieldCheckIcon : ChatTeardropTextIcon;
  return <section ref={surface} className="request-card" aria-labelledby={heading} aria-busy={!!busy}
    onMouseMove={hold} onKeyDownCapture={hold} onFocusCapture={hold}
    onFocus={event=>{if(!event.currentTarget.contains(event.relatedTarget))batch?.holdFocus?.();}}
    onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))batch?.releaseFocus?.();}}>
    <header><Icon size={17} aria-hidden/><strong id={heading} role="status">{title}</strong>
      {drafts.length>1 && <small>{drafts.filter(d=>d.skipped || d.selected.length || d.custom.trim()).length} / {drafts.length}</small>}
      <span className="spacer"/>
      {timer && (status?.autoReject || canWait) && <small>{Math.max(0,Math.ceil(timer.remainingMs/1000))}{status?.autoReject ?
        zh?' 秒后自动拒绝':'s until rejection' : zh?' 秒后继续':'s until continuation'}</small>}
      {canWait && <button type="button" onClick={()=>batch.takeTime?.()}>{zh?'暂停计时':'Take more time'}</button>}
    </header>
    <div className="request-body">{body}</div>
    <footer>
      {error ? <span className="error" role="alert">{error}</span> :
        !review && <small role="status">{busy ? (busy==='sending'?t('loading'):zh?'已提交':'Submitted')
          : retry ? (zh?'等待已结束，请重新提交。':'The wait ended. Submit again to continue.')
          : status?.channel==='none' ? (zh?'正在等待连接…':'Waiting for connection…')
          : status?.channel==='rpc' ? (zh?'提交后会继续当前会话':'Your reply will continue this session')
          : remember ? (zh?'此决定也将用于后续请求':'Applies to future requests') : ''}</small>}
      <div className="request-actions">{actions}</div>
    </footer>
  </section>;
});
