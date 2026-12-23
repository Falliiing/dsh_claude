// Structural subset of the installed DSH Session and Chat contracts.
import type {DurableMedia, PendingMedia, Progress} from './media';
import type {Translate} from './locale';
import type {ActivityFeed, ToolCall} from './activity';
import type {Changes} from './changes';
import type {UsageSnapshot} from './usage';
import type {EditorService} from './editor';
import type {BackgroundState} from './background';
import type {EmbeddedService} from './embedded';
import type {ManagementService} from './manage';
import type {ModelSettingsService} from './modelSettings';
import type {SkillsService} from './skills';
import type {ConsoleService} from './console';
import type {Interaction} from './requests';
export type Mode = 'chat' | 'code';
export type Snapshot<T> = { getSnapshot(): T; subscribe(fn: () => void): () => void };
export type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } };
export type Session = { id: string; displayTitle: string; cwd?: string; blank: boolean; origin?: string; running: boolean; updatedAt: number; retainedBy?: {mainView?: number}; projectionValues?: {agentPreset?: string}; pinned?: boolean; unread?: boolean };
export type Workspace = { workspaceId: string; path: string; title: string; sessionIds: readonly string[] };
export type Model = { id: string; name: string; reasoning?: { efforts: { id: string; name: string }[]; defaultEffort?: string } };
export type Selection = { provider: string; model: string; reasoningEffort?: string };
export type Catalog = {
  current: Selection | null; groups: { id: string; name: string; models: Model[] }[];
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'; error: string | null;
};
export interface Directory {
  store: Snapshot<Catalog>;
  load(): Promise<Catalog>;
  select(selection: Selection): Promise<Result<void>>;
}
export type Permission = { value: string; name: string; description?: string };
type PromptPart = {type: 'text'; text: string} | {type: 'file'; receiptId: string};
export type ImageRef = {attachmentId:string; mediaType:string; bytes:number; name?:string; width:number; height:number};
export type ImageLimits = {maxImagesPerMessage:number;maxImageBytes:number;maxMessageImageBytes:number;maxImageDimension:number;maxImagePixels:number;mediaTypes:readonly string[]};
export interface Uploaded { receiptId: string; file?: {name: string; attachmentId: string; bytes: number}; image?:ImageRef; source?:File }
export interface SessionFace extends Snapshot<Lifecycle> {
  projections: {faceOf(name: string): Snapshot<unknown>};
  beginSubmission(input: { mode:'queue'; text:string; attachments:PendingMedia[]; onAccept?():void; onRetire?():void }): { requestId:string; abandon():void };
  readAttachment(ref:ImageRef):Promise<Result<{attachment:ImageRef;data:Uint8Array}>>;
  prompt(content: PromptPart[], mode: 'queue', signal: AbortSignal | undefined, requestId: string): Promise<Result<{ accepted: boolean }>>;
  cancel(): Promise<Result<{ accepted: boolean }>>;
  command(line: string): Promise<Result<{ matched: boolean }>>;
  loadOlder(): Promise<void>;
  rename(title: string): Promise<Result<unknown>>;
}
export type TextPart = { type?:string; kind?:string; text?:string; attachment?:ImageRef|NonNullable<Uploaded['file']> };
type Node = { seq: number; turn?:number; step?:number; time?:number } & (
  | { kind: 'user' | 'steering'; content: TextPart[] }
  | { kind: 'assistant'; blocks: TextPart[]; interrupted?:boolean }
  | (ToolCall & { kind: 'tool-result'; name: string; content: TextPart[]; isError: boolean })
  | { kind: 'turn-error'; message: string; code?: string }
  | { kind: 'command'; name: string | null; outcome: { kind: string; text?: string } | null }
);
export type Transcript = {
  turnEnds?:ReadonlyMap<number,number>;
  nodes: readonly Node[]; partial: { turn?:number; step?:number; blocks: TextPart[] } | null;
  runningCalls: readonly ToolCall[];
};
export type Phase = 'progressThinking'|'progressTool'|'progressWriting'|'progressWaiting'|'progressPreparing'|'progressSending';
export function phaseOf(chat?: Transcript, lifecycle?: Lifecycle): Phase | undefined {
  if (!lifecycle || !(lifecycle.running || lifecycle.awaitingFirstTurn || lifecycle.pendingSubmissions.length)) return;
  if (chat?.runningCalls.length) return chat.runningCalls.some(call => call.phase !== 'preparing') ? 'progressTool' : 'progressPreparing';
  const blocks = chat?.partial?.blocks;
  const block = blocks?.[blocks.length-1];
  const kind=block?.kind ?? block?.type;
  if (kind === 'reasoning') return 'progressThinking';
  if (kind === 'tool-call') return 'progressPreparing';
  if (kind === 'text' && block?.text) return 'progressWriting';
  return 'progressWaiting';
}
export type Message = { key:string; stepKey?:string; role:'user'|'assistant'|'tool'|'error'; content:string; name?:string; media?:(DurableMedia|PendingMedia)[] };
export type Lifecycle = {
  running: boolean; openState: string; openError?: {message: string} | null; lastAgentError?: string | null; blank?:boolean;
  removed: boolean; hasMore: boolean; loadingOlder: boolean; awaitingFirstTurn: boolean;
  pendingSubmissions: readonly {requestId:string; text:string; attachments?:PendingMedia[]}[];
};
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

export async function send(session:SessionFace, input:string, uploads:Uploaded[] = [], signal?:AbortSignal,
  prepare?:(requestId:string)=>Promise<void>) {
  const text=input.trim();
  if (!text && !uploads.length) return;
  signal?.throwIfAborted();
  // Both image and file uploads are cited by file receipt, never by raw paths.
  const content:PromptPart[] = uploads.map(file=>({type:'file',receiptId:file.receiptId}));
  if (text) content.unshift({type:'text',text});
  const previews:string[]=[];
  const release=()=>{for(const url of previews.splice(0)) URL.revokeObjectURL(url);};
  let accepted!:()=>void;
  const early = new Promise<void>(resolve=>{accepted=resolve;});
  let handle:ReturnType<SessionFace['beginSubmission']>|undefined;
  let abort:()=>void=()=>{};
  try {
    const attachments:PendingMedia[]=[];
    for(const item of uploads) {
      if(item.image && item.source) {
        const previewUrl=URL.createObjectURL(item.source);
        previews.push(previewUrl);
        const {name,width,height}=item.image;
        attachments.push({type:'image',value:{previewUrl,name,width,height}});
      } else if(item.file) attachments.push({type:'file',value:item.file});
    }
    handle=session.beginSubmission({mode:'queue',text,attachments,...(uploads.length||signal?{onAccept:accepted,onRetire:release}:{})});
    if (prepare) {
      await prepare(handle.requestId);
      signal?.throwIfAborted();
    }
    const interrupted=new Promise<never>((_,reject)=>{abort=()=>reject(signal?.reason);});
    signal?.addEventListener('abort',abort,{once:true});
    // Inbox acceptance can precede a delayed RPC receipt.
    const receipt=await Promise.race([session.prompt(content,'queue',signal,handle.requestId),early,interrupted]);
    if (receipt && !unwrap(receipt).accepted) throw new Error('DSH did not accept this message.');
  } catch (error) {
    handle?.abandon();release();
    throw error;
  } finally { signal?.removeEventListener('abort',abort); }
}

function bodyOf(parts:TextPart[]) {
  const media:DurableMedia[]=[];
  const text:string[]=[];
  for(const part of parts) {
    const ref=part.attachment, kind=part.kind ?? part.type;
    if(kind==='text' && part.text) text.push(part.text);
    if(kind!=='image' && kind!=='file') continue;
    if(!ref?.attachmentId) {text.push(`[${ref?.name || kind}]`);continue;}
    if(kind==='image' && 'mediaType' in ref) media.push({type:'image',value:ref});
    else if(kind==='file' && !('mediaType' in ref)) media.push({type:'file',value:ref});
    else text.push(`[${ref.name || kind}]`);
  }
  return {content:text.join(''),...(media.length?{media}:{})};
}
function assistantMessage(key:string,row:{turn?:number;step?:number;blocks:TextPart[]}):Message {
  const stepKey=row.turn!=null && row.step!=null ? 'step:'+row.turn+'-'+row.step : undefined;
  return {key,stepKey,role:'assistant',...bodyOf(row.blocks)};
}
// Recognize only the complete pair generated by the old Code composer. Leave
// ordinary quotations, individual sentences, and all non-user rows intact.
export const legacyWorkflow = [
  'For independent parts of this task, use parallel work when useful and combine the results.',
  'Work in stages: requirements, plan, execution, verification. Track the plan and every verifiable step, name the exact files you touch, and end with what is completed and what is still open. Treat a skill description as context only; never create or write files from it unless the user confirms.',
].join('\n\n');
const legacyStyles = [
  'Keep the answer concise and summarize the checks run.',
  'Explain the relevant design choices and what changed.',
  'Teach the key concepts with a small example as you work.',
];
function userBody(parts:TextPart[], personal:string) {
  const body=bodyOf(parts);
  if (!body.content.includes('For independent parts of this task,')) return body;
  const text=body.content.replace(/\r\n/g,'\n');
  const index=text.indexOf(legacyWorkflow);
  if (index<0) return body;
  const prefix=text.slice(0,index);
  const before=personal.trim().replace(/\r\n/g,'\n');
  const style=before && prefix.startsWith(before+'\n\n') ? prefix.slice(before.length+2) : prefix;
  if (style && !legacyStyles.some(value=>style===value+'\n\n')) return body;
  const rest=text.slice(index+legacyWorkflow.length);
  if (!rest.startsWith('\n\n') && (rest || !body.media?.length)) return body;
  return {...body,content:(prefix+rest.slice(2)).trimEnd()};
}

export function messagesOf(chat: Transcript, pending: Lifecycle['pendingSubmissions'], personal=''): Message[] {
  const items: Message[] = [];
  for (const row of chat.nodes) {
    const key = `${row.kind}:${row.seq}`;
    switch (row.kind) {
      case 'user': case 'steering': items.push({key,role:'user',...userBody(row.content,personal)}); break;
      case 'assistant': items.push(assistantMessage(key,row)); break;
      case 'tool-result': items.push({key,role:row.isError?'error':'tool',name:row.name,...bodyOf(row.content)}); break;
      case 'turn-error': items.push({ key, role: 'error', content: row.message || row.code || 'DSH' }); break;
      case 'command': if (row.outcome?.text) items.push({ key, role: row.outcome.kind === 'error' ? 'error' : 'tool', name: row.name ?? '', content: row.outcome.text });
    }
  }
  if (chat.partial) items.push(assistantMessage('stream',chat.partial));
  for (const item of pending) items.push({key:item.requestId,role:'user',content:item.text,media:item.attachments});
  return items.filter(item => item.content || item.name || item.media?.length);
}

export type Preset = {id: string; name?: string; broken?: unknown};
export type Account = { signedIn: boolean; name?: string; signIn?(): void; signOut?(): Promise<void> };
export type Submission = { text:string; workflow?:boolean; workflowPrompt?:string; files:File[]; id?:string; workspaceId?:string; preset?:string; selection?:Selection; permission?:string;
  signal?:AbortSignal;progress?:Progress;t?:Translate;reuseId?:string;onCreated?(id:string):void };
export interface Runtime {
  activity:ActivityFeed;
  changes:Changes;
  usage:UsageSnapshot;
  editor?:EditorService;
  background?:BackgroundState;
  searchProviders?():Promise<string[]>;
  current?: Session;
  sessions: Session[];
  archived: Session[];
  phase?: Phase;
  pin(id: string, value: boolean): Promise<void>;
  mark(id: string, unread: boolean): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  fork(id: string): Promise<string>;
  forkAt?(id:string,atSeq:number):Promise<string>;
  archive(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  workspaces: readonly Workspace[];
  lifecycle?: Lifecycle;
  hasMessages: boolean;
  /** Export and artifacts need the loaded conversation only on demand. */
  readConversation(): Message[];
  permission?: string;
  defaultPermission?: string;
  setPermission(value:string):Promise<void>;
  permissions: Permission[];
  directory?: Directory;
  modelSettings?: ModelSettingsService;
  canSend: boolean;
  canStop: boolean;
  blocked?: string;
  pending: boolean;
  interaction?: Interaction;
  reopenQuestions?: {callId:string; title:string; reveal():boolean}[];
  session?: SessionFace;
  account: Account;
  presets: Preset[];
  canCreate: boolean;
  canUpload: boolean;
  limits?:ImageLimits;
  readDrag?(transfer:DataTransfer):File|undefined;
  imageUrl?(ref:ImageRef):Promise<string>;
  peekImageUrl?(ref:ImageRef):string|undefined;
  submit(input: Submission): Promise<string>;
  embedded?: EmbeddedService;
  management?: ManagementService;
  skills?: SkillsService;
  console?: ConsoleService;
  open(id: string): void;
  addProject(): Promise<Workspace | undefined>;
  close(): void;
}
