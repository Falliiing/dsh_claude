import type {TextPart, Transcript} from './session';

// Only the Chat renderer's visible assistant steps are presentation data.
// A legacy transcript, context injection or service event alone isn't consent to render a block.
type ChatNode = { kind:string; visibility?:string; data?:unknown };
export type ChatView = {
  legacy:Transcript;
  order?:readonly string[];
  nodes?:{values():Iterable<ChatNode>; get?(key:string):ChatNode|undefined};
  locations?:{getStep(turn:number,step:number):readonly string[]};
};
type Step = {status?:string; turn?:number; step?:number; blocks?:TextPart[]; finalNode?:{seq:number}};
export type Thought = {kind:'thought';key:string;body:string;running:boolean};

function visibleStep(node?:ChatNode):Step|undefined {
  if(node?.kind==='assistant-step' && node.visibility==='visible')return node.data as Step;
}
function displayText(part:TextPart) {
  if(part.kind!=='reasoning' || typeof part.text!=='string')return '';
  // DSH can send a split signature before the display text. Never paint it,
  // even for a single frame while the closing tag is still arriving.
  let text=part.text.trimStart();
  while(text && text.startsWith('<signature>')){
    const end=text.indexOf('</signature>');
    if(end<0)return '';
    text=text.slice(end+'</signature>'.length).trimStart();
  }
  if('<signature>'.startsWith(text) || /<\/?signature\b/i.test(text))return '';
  return text.trim();
}
function thoughtOf(step:Step, key:string, running:boolean):Thought|undefined {
  const body=step.blocks?.map(displayText).filter(Boolean).join('\n\n');
  if(!body)return;
  const id=step.turn!=null && step.step!=null ? step.turn+'-'+step.step : key;
  return {kind:'thought',key:'thought:'+id,body,running};
}

export function settledThoughts(view?:ChatView) {
  const result=new Map<number,Thought>();
  for(const node of view?.nodes?.values?.() ?? []){
    const step=visibleStep(node);
    if(!step?.finalNode || step.status==='running')continue;
    const seq=step.finalNode.seq;
    const thought=thoughtOf(step,'seq-'+seq,false);
    if(thought)result.set(seq,thought);
  }
  return result;
}

// DSH may publish a fresh projection for each live token. Recheck visibility
// every time, but preserve history identity when only a running step changed.
// The selector belongs to one active session and keeps only its latest map.
export function createSettledThoughtsSelector() {
  let previous=new Map<number,Thought>();
  return (view?:ChatView)=>{
    const next=settledThoughts(view);
    let changed=next.size!==previous.size;
    for(const [seq,thought] of next) {
      const prior=previous.get(seq);
      if(prior?.key===thought.key && prior.body===thought.body) next.set(seq,prior);
      else changed=true;
    }
    if(changed)previous=next;
    return previous;
  };
}

export function partialThought(view:ChatView|undefined, running:boolean) {
  const part=view?.legacy.partial, nodes=view?.nodes;
  if(!part || !nodes || !part.blocks.some(b=>b.kind==='reasoning'))return;
  const {turn,step}=part;
  if(turn==null || step==null)return;
  const candidates=view.locations && nodes.get
    ? view.locations.getStep(turn,step).map(id=>nodes.get!(id)) : nodes.values?.() ?? [];
  for(const node of candidates){
    const data=visibleStep(node);
    if(data?.status==='running' && data.turn===turn && data.step===step)
      return thoughtOf(data,'stream',running);
  }
}
