// The installed workspaceFiles Remote is read-only. Local saves use the DSH
// fileActions picker: never a shell, native filesystem import or write RPC.
type Reply<T> = {ok:true;value:T} | {ok:false;error:{message:string;code?:string}};
type Stat = {absolutePath:string;version:string;bytes?:number};
type Read = Stat & {data:Uint8Array;offset:number;eof:boolean};
type Files = {
  readBytes(sessionId:string,path:string,options:Record<string,never>,signal:AbortSignal):Promise<Reply<Read>>;
  stat(sessionId:string,path:string,signal:AbortSignal):Promise<Reply<Stat>>;
};
type FileActions = {
  canSaveAs:boolean;
  save(source:{name:string;url:string;read(signal:AbortSignal):Promise<Blob>},mode:'saveAs'|'download'):
    Promise<{status:'cancelled'|'requested'}|{status:'saved';path:string}>;
};
type Sidebar = {openResource(address:string):void};
export type EditorDocument = Readonly<Stat & {
  sessionId:string;
  path:string;
  text:string;
  bom:boolean;
  eol:'\n'|'\r'|'\r\n';
  mixed?:readonly string[];
}>;
export type EditorSave = {status:'cancelled'|'requested'} | {status:'copy';path:string} |
  {status:'saved';path:string;document:EditorDocument};
export type EditorService = {
  readonly sessionId:string;
  readonly canSaveAs:boolean;
  readonly canDownload:boolean;
  readonly canPreview:boolean;
  read(path:string,signal?:AbortSignal):Promise<EditorDocument>;
  save(document:EditorDocument,text:string,signal?:AbortSignal,copy?:boolean):Promise<EditorSave>;
  preview(path:string):void;
};
export type EditorIssue = 'unavailable'|'path'|'invalid'|'partial'|'conflict'|'readOnly'|'timeout'|'unverified'|'large'|'read'|'save';
export class EditorError extends Error {
  readonly issue:EditorIssue;
  constructor(issue:EditorIssue,message='') {super(message);this.name='EditorError';this.issue=issue;}
}

function validatePath(path:string) {
  if (!path.trim() || /[\u0000-\u001f]/.test(path) || (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path))) {
    throw new EditorError('path');
  }
}
function resource(sessionId:string,path:string) {
  validatePath(path);
  const encode=(s:string)=>encodeURIComponent(s).replace(/%3A/gi,':');
  const normalized=path.replace(/\\/g,'/').replace(/^(?:\.\/)+/,'');
  return `dsh-resource://file/session/${encode(sessionId)}/${normalized.split('/').map(encode).join('/')}`;
}
function samePath(a:string,b:string) {
  if(!/^(?:[a-z]:[\\/]|\\\\)/i.test(a)) return a===b;
  const windows=(s:string)=>s.replace(/\\/g,'/').toLowerCase();
  return windows(a)===windows(b);
}
function unwrap<T>(result:Reply<T>):T {
  if(result.ok) return result.value;
  const {message,code=''}=result.error;
  const issue = /too-large/.test(code) ? 'large' : /permission|denied|forbidden|unauthorized/.test(code) ? 'readOnly' : 'read';
  throw new EditorError(issue,message);
}

// Give up on a stalled read even when the transport ignores its AbortSignal.
// Never time out a system save dialog while the user is choosing a destination.
async function readOperation<T>(signal:AbortSignal|undefined,operation:(s:AbortSignal)=>Promise<T>) {
  const lifetime=new AbortController();
  const cancel=()=>lifetime.abort(signal?.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(()=>lifetime.abort(new EditorError('timeout')),30000);
  try {
    const stop=new Promise<never>((_,reject)=>lifetime.signal.addEventListener('abort',()=>reject(lifetime.signal.reason),{once:true}));
    return await Promise.race([operation(lifetime.signal),stop]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}

function decode(sessionId:string,path:string,raw:Read):EditorDocument {
  const {data,bytes,version,absolutePath}=raw;
  if(!raw.eof || raw.offset!==0 || !absolutePath || !version || !(data instanceof Uint8Array) ||
     (bytes!==undefined && data.byteLength!==bytes)) throw new EditorError('partial');
  const bom=data[0]===0xef && data[1]===0xbb && data[2]===0xbf;
  let decoded:string;
  try {decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.subarray(bom ? 3:0));}
  catch {throw new EditorError('invalid');}
  if (decoded.includes('\0')) throw new EditorError('invalid');
  // Textareas normalize all newlines to LF. Reapply original endings on save,
  // retaining per-line terminators even for files with mixed line endings.
  const first=decoded.match(/\r\n?|\n/)?.[0];
  const eol=first==='\r\n' || first==='\r' ? first : '\n';
  const text=decoded.replace(/\r\n?/g,'\n');
  const mixed=decoded===text || decoded===text.replace(/\n/g,eol) ? undefined : decoded.match(/\r\n?|\n/g) ?? undefined;
  return {sessionId,path,absolutePath,version,bytes:data.byteLength,text,bom,eol,mixed};
}
function encodeDocument(document:EditorDocument,text:string) {
  if(text.includes('\0') || /[\ud800-\udfff]/u.test(text)) throw new EditorError('invalid');
  let index=0;
  const rendered=text.replace(/\r\n?|\n/g,()=>document.mixed?.[index++] ?? document.eol);
  return new TextEncoder().encode((document.bom?'\ufeff':'')+rendered);
}
function assertFresh(file:Stat,stat:Stat) {
  if(!samePath(file.absolutePath,stat.absolutePath) || file.version!==stat.version ||
    (stat.bytes!==undefined && file.bytes!==undefined && file.bytes!==stat.bytes)) throw new EditorError('conflict');
}

/** A narrow client-only adapter. DSH authorizes each read in the named session.
 * Save As is an explicit user action, with OS-level confirmation for replacement.
 * DSH cannot atomically compare versions inside an already open native picker.
 */
export function createEditor(context:object,sessionId:string,closeDSHOverlay?:()=>void):EditorService {
  const ctx=context as {get?(key:string):unknown};
  const files=()=>ctx.get?.('remote.workspaceFiles') as Files|undefined;
  const actions=()=>ctx.get?.('fileActions') as FileActions|undefined;
  const sidebar=()=>ctx.get?.('sidebarRight') as Sidebar|undefined;
  function requireFiles() {
    const service=files();
    if(!sessionId || !service?.stat || !service.readBytes) throw new EditorError('unavailable');
    return service;
  }
  async function read(path:string,signal?:AbortSignal) {
    validatePath(path);
    const service=requireFiles();
    return readOperation(signal,async s=>{
      const raw=unwrap(await service.readBytes(sessionId,path,{},s));
      s.throwIfAborted();
      const doc=decode(sessionId,path,raw);
      // DSH derives read metadata before reading. Check it again afterwards.
      assertFresh(doc,unwrap(await service.stat(sessionId,path,s)));
      return doc;
    });
  }
  return {
    sessionId,read,
    get canSaveAs(){return !!actions()?.canSaveAs;},
    get canDownload(){return typeof actions()?.save==='function';},
    get canPreview(){return !!sessionId && typeof sidebar()?.openResource==='function';},
    preview(path) {
      const tabs=sidebar();
      if(!sessionId || !tabs?.openResource) throw new EditorError('unavailable');
      tabs.openResource(resource(sessionId,path));
      closeDSHOverlay?.();
    },
    async save(document,text,signal,copy=false) {
      if(document.sessionId!==sessionId || !sessionId) throw new EditorError('conflict');
      signal?.throwIfAborted();
      const saver=actions();
      if(!saver?.save || (!copy && !saver.canSaveAs)) throw new EditorError('readOnly');
      const body=encodeDocument(document,text);
      if(!copy) {
        const service=requireFiles();
        const current=await readOperation(signal,s=>service.stat(sessionId,document.path,s));
        assertFresh(document,unwrap(current));
      }
      const name=document.absolutePath.split(/[\\/]/).pop() || 'document.txt';
      const source={
        url:resource(sessionId,document.absolutePath),
        name:copy?`copy-${name}`:name,
        async read(lifetime:AbortSignal) {
          lifetime.throwIfAborted();signal?.throwIfAborted();
          return new Blob([body]);
        },
      };
      signal?.throwIfAborted();
      const result=await saver.save(source,copy?'download':'saveAs');
      if(result.status!=='saved') return result;
      if(!result.path) throw new EditorError('unverified');
      if(!samePath(document.absolutePath,result.path)) return {status:'copy',path:result.path};
      // A native destination may differ from the Session's execution world.
      // Report an in-place save only after verifying bytes from that Session.
      let verified:EditorDocument;
      try {verified=await read(document.path,signal);}
      catch {throw new EditorError('unverified');}
      const confirmed=encodeDocument(verified,verified.text);
      if(!samePath(document.absolutePath,verified.absolutePath) || confirmed.length!==body.length ||
         !confirmed.every((byte,i)=>body[i]===byte)) throw new EditorError('unverified');
      return {status:'saved',path:result.path,document:verified};
    },
  };
}
