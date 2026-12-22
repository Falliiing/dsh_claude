import type { ToolCall } from './activity';
import type { ChatView } from './thought';

// These are live DSH carriers. Keep the original instance and its method receiver.
type LocalText = Record<string, string>;
type Decision = {approve:string; reject:string};
export type ApprovalIntent = Decision & {
  kind:'approval'; remember?:Decision; subject?:{name:string};
  display?:{question:LocalText;detail?:LocalText;approve?:LocalText};
};
export type Question = {
  id:string; header?:string; question:string; detail?:string; multiSelect?:boolean;
  options?:readonly {label:string;description?:string}[];
  intent?:ApprovalIntent | {kind:'plan-review';approve:string};
};
type Answer = {id:string;selected:string[];custom?:string};
type Base = {key:string;sessionId:string;callId?:string};
type Approval = Base & {
  kind:'approval'; toolName:string; reason?:string; displayReason?:LocalText; answerable:boolean;
  answer(value:'allowed-once'|'rejected'):Promise<void>;
};
type Status = {
  channel:'none'|'waterfall'|'rpc'; closed:boolean; state:'open'|'continued';
  countdown?:{remainingMs:number;running:boolean}; waitState?:string;
  autoReject?:{remainingMs:number;hold():void};
};
type Batch = Base & {
  kind:'question'|'plan-review'; questions:readonly Question[]; review?:readonly Answer[];
  getSnapshot?():Status; snapshot?():Status; subscribe?(fn:()=>void):()=>void;
  dismiss?():Promise<void>; dismissal?:'cancel'|'hide';
  holdFocus?():void; releaseFocus?():void; engage?():void; takeTime?():void;
  answer(payload:{answers:Answer[]}):Promise<void>;
};
export type Request = Approval | Batch;
export type Interaction = {request:Request; current():boolean; command?:string};
export type DraftAnswer = {selected:string[]; custom:string; skipped:boolean};
const text = (v:unknown):v is string => typeof v==='string' && !!v.trim();
const optionalText = (v:unknown) => v===undefined || typeof v==='string';

function validQuestion(q:Question) {
  if(!q || !text(q.id) || !text(q.question) || !optionalText(q.detail) || !optionalText(q.header)) return false;
  if(q.multiSelect!==undefined && typeof q.multiSelect!=='boolean')return false;
  if(q.options!==undefined && (!Array.isArray(q.options) || !q.options.every(o=>o && text(o.label) && optionalText(o.description))))return false;
  const intent=q.intent;
  if(!intent)return true;
  const labels=new Set(q.options?.map(o=>o.label));
  if(q.multiSelect || !text(q.detail) || !labels.has(intent.approve))return false;
  if(intent.kind==='plan-review')return true;
  if(intent.kind!=='approval' || !labels.has(intent.reject) || !optionalText(intent.subject?.name))return false;
  const values=[intent.approve,intent.reject];
  if(intent.remember)values.push(intent.remember.approve,intent.remember.reject);
  return values.length===q.options?.length && values.every(label=>labels.has(label)) && new Set(values).size===values.length;
}

export function requestOf(value:unknown, sessionId:string): Request | undefined {
  const item=value as Request | undefined;
  if(!item || !sessionId || item.sessionId!==sessionId || !text(item.key) || typeof item.answer!=='function')return;
  if(item.kind==='approval')return text(item.toolName) && optionalText(item.reason) && typeof item.answerable==='boolean' ? item : undefined;
  if(item.kind!=='question' && item.kind!=='plan-review')return;
  const status=readCard(item);
  if(status && !['waterfall','rpc','none'].includes(status.channel))return;
  const all=item.questions;
  if(!Array.isArray(all) || !all.length || !all.every(validQuestion) || new Set(all.map(q=>q.id)).size!==all.length)return;
  if(all.length>1 && (item.kind==='plan-review' || all.some(q=>q.intent)))return;
  if(item.review!==undefined && (!Array.isArray(item.review) || !item.review.every(a=>a && text(a.id)
    && Array.isArray(a.selected) && a.selected.every(text) && optionalText(a.custom))))return;
  return item;
}

export function localized(source:LocalText|undefined,lang:string) {
  const value=source?.[lang] ?? source?.[lang.split('-')[0]] ?? source?.en;
  return text(value) ? value : undefined;
}

export function commandFor(view:ChatView|undefined,callId?:string) {
  if(!callId)return;
  let call=view?.legacy?.runningCalls?.find(c=>c.callId===callId && c.phase==='start');
  if(!call)for(const node of view?.nodes?.values?.() ?? []) {
    if(node.kind!=='tool-call')continue;
    const root=(node.data as {root?:ToolCall}|undefined)?.root;
    if(root?.callId===callId && root.phase==='start' && !root.kind){call=root;break;}
  }
  if(!call)return;
  try {
    const args=call.argsRaw ? JSON.parse(call.argsRaw) : call.args;
    const command=call.name==='terminal_send' ? args?.text : args?.command;
    return text(command) ? command : undefined;
  } catch { return; }
}

export function readCard(item:Request) {
  return item.kind==='approval' ? undefined : item.getSnapshot?.() ?? item.snapshot?.();
}

const recommended=/\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
export function answerFor(q:Question, draft:DraftAnswer):Answer {
  if(draft.skipped)return {id:q.id,selected:[]};
  const custom=draft.custom.trim();
  const selected=custom && !q.multiSelect ? [] : draft.selected.map(label=>{
    if(q.intent)return label;
    const clean=label.replace(recommended,'');
    return clean && !q.options?.some(option=>option.label!==label && option.label.replace(recommended,'')===clean) ? clean : label;
  });
  return {id:q.id,selected,...(custom ? {custom} : {})};
}

type Progress = {
  drafts:DraftAnswer[]; busy?:'sending'|'waterfall'|'done'; error?:string;
};
// Key by carrier rather than session. Navigation restores an unanswered form,
// but a replacement request can never inherit a decision or a submission lock.
function createProgress(request:Request) {
  let state:Progress={drafts:request.kind==='approval' ? [] : request.questions.map(q=>({
    selected:q.intent || request.kind==='plan-review' ? [] : (q.options??[])
      .filter((o,i)=>(q.multiSelect || i===0) && recommended.test(o.label)).map(o=>o.label),
    custom:'',skipped:false,
  }))};
  const listeners=new Set<()=>void>();
  return {
    getSnapshot:()=>state,
    subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};},
    set(change:Partial<Progress>){state={...state,...change};listeners.forEach(fn=>fn());},
  };
}
const saved=new WeakMap<Request,ReturnType<typeof createProgress>>();
export function progressFor(request:Request) {
  let progress=saved.get(request);
  if(!progress){progress=createProgress(request);saved.set(request,progress);}
  return progress;
}

export type ResponseAction = 'dismiss' | 'allowed-once' | 'rejected' | {answers:Answer[]};
export async function respond({request,current}:Interaction, action:ResponseAction, unavailable:string) {
  const progress=progressFor(request);
  if(progress.getSnapshot().busy)return;
  progress.set({busy:'sending',error:undefined});
  try {
    if(!current())throw Error(unavailable);
    if(request.kind==='approval'){
      if(!request.answerable || (action!=='allowed-once' && action!=='rejected'))throw Error(unavailable);
      await request.answer(action);
    }else{
      const status=readCard(request);
      if(status?.closed)throw Error(unavailable);
      if(action==='dismiss'){
        if(!request.dismiss)throw Error(unavailable);
        await request.dismiss();
        // A hidden question can be revealed again with the same carrier and draft.
        if(request.dismissal==='hide'){progress.set({busy:undefined});return;}
      }else{
        if(typeof action==='string' || request.review || (status && status.channel!=='waterfall' && status.channel!=='rpc'))throw Error(unavailable);
        await request.answer(action);
        if(status?.channel==='rpc'){
          // The host has accepted this answer. A failed hide must never resend it.
          progress.set({busy:'done'});
          if(current() && request.dismissal==='hide')await request.dismiss?.();
          return;
        }
        progress.set({busy:'waterfall'});
        return;
      }
    }
    progress.set({busy:'done'});
  }catch(reason){
    progress.set({busy:progress.getSnapshot().busy==='done' ? 'done' : undefined,
      error:reason instanceof Error ? reason.message : unavailable});
  }
}
