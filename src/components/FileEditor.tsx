import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowSquareOutIcon, FileTextIcon, XIcon} from '@phosphor-icons/react';
import {Dialog, IconButton} from './Controls';
import {EditorError, type EditorDocument, type EditorIssue, type EditorService} from '../editor';

const en = {
  title:'Text editor', close:'Close', input:'File contents', empty:'This file is empty.', loading:'Reading the file…', saving:'Waiting for save confirmation…',
  preview:'Preview in DSH', retry:'Try again', reload:'Reload from disk', revert:'Revert changes', save:'Save to computer', copy:'Download a copy',
  confirmClose:'Discard your unsaved changes and close?', confirmReload:'Reload from disk and discard unsaved changes?', confirmReset:'Revert to the last saved text?',
  keep:'Keep editing', discard:'Discard changes', dirty:'Unsaved changes', saved:'Saved', savedCopy:'Saved a copy', cancelled:'Cancelled. Your changes are still here.',
  requested:'Download requested. Check the file before closing.', picker:'Choose the original path to replace it, or a different path to save a copy.',
  noPicker:'This workspace is read only. You can download your edits as a copy.', unavailable:'File access is unavailable in this session.',
  invalid:'Only UTF-8 text can be edited here. Try the DSH preview for other formats.', partial:'The file was not read in full. Reload before editing.',
  path:'Choose a file path in this session.', timeout:'Reading the file timed out. Try again.', large:'This file exceeds the DSH full file limit. Try the DSH preview.',
  conflict:'The source changed. Download your edits as a copy or reload the file.', readOnly:'Access is restricted. Check file permissions.',
  unverified:'Could not verify the saved file. Check it on disk before trying again.', read:'Could not read this file.', failedSave:'Could not save your file. Your edits are still here.',
  changedSession:'The selected session or file changed. Your current draft is still here. Download a copy before closing.',
  mixed:'Mixed line endings',line:'Ln',column:'Col',
};
const zh:typeof en = {
  title:'文本编辑器',close:'关闭',input:'文件内容',empty:'这是一个空文件。',loading:'正在读取文件…',saving:'正在等待保存确认…',
  preview:'在 DSH 中预览',retry:'重试',reload:'从磁盘重新加载',revert:'撤销修改',save:'保存到本机',copy:'下载副本',
  confirmClose:'放弃未保存的更改并关闭？',confirmReload:'重新读取磁盘文件并放弃未保存的更改？',confirmReset:'恢复到上次保存的内容？',
  keep:'继续编辑',discard:'放弃更改',dirty:'尚未保存',saved:'已保存',savedCopy:'已另存副本',cancelled:'已取消保存，修改仍保留在编辑器中。',
  requested:'已请求下载，请确认保存成功后再关闭。',picker:'在系统窗口中选择原路径可替换原文件，选择其他路径可另存副本。',
  noPicker:'工作区只读，可将修改下载为副本。',unavailable:'当前会话无法访问文件。',
  invalid:'此处仅支持编辑 UTF-8 文本，其他格式可以在 DSH 中预览。',partial:'未读取到完整文件，请重新加载后再编辑。',
  path:'请选择当前会话中的文件路径。',timeout:'读取文件超时，请重试。',large:'文件超过 DSH 全文读取上限，可以在 DSH 中预览。',
  conflict:'原文件已更改。请先下载修改后的副本，或重新加载原文件。',readOnly:'文件访问受限，请检查读写权限。',
  unverified:'无法确认保存结果，请先检查磁盘上的文件。',read:'无法读取此文件。',failedSave:'保存失败，修改仍保留在编辑器中。',
  changedSession:'当前会话或文件已经切换。编辑内容仍保留在这里，关闭前可先下载副本。',
  mixed:'混合换行符',line:'行',column:'列',
};

type Position={line:number;character:number};
type CodeRange={start:Position;end:Position};
type Definition={path:string;range:CodeRange};
type Analysis={
  definitions:Definition[];
  diagnostics:{range:CodeRange;message:string;severity:number;code:number}[];
  truncated:boolean;
};
function selectRange(field:HTMLTextAreaElement,range:CodeRange) {
  function index(position:Position) {
    let begin=0;
    for(let line=0;line<position.line;line++){
      const newline=field.value.indexOf('\n',begin);
      if(newline<0)return field.value.length;
      begin=newline+1;
    }
    return begin+position.character;
  }
  field.focus({preventScroll:true});
  field.setSelectionRange(index(range.start),index(range.end));
  const lineHeight=parseFloat(getComputedStyle(field).lineHeight)||20;
  field.scrollTop=Math.max(0,range.start.line*lineHeight-field.clientHeight/3);
  field.scrollLeft=Math.max(0,range.start.character*lineHeight*.43-field.clientWidth/2);
}
type Props = {
  initialRange?:CodeRange; depth?:number;
  editor?:EditorService; path:string; lang?:string; active?:boolean; initialDraft?:string;
  onClose():void; onSaved?(path:string):void;
};
type Question = 'close'|'reload'|'revert';
type Feedback = {key:'cancelled'|'requested'|'saved'|'savedCopy';path?:string};
function errorText(error:unknown,labels:typeof en,issue:EditorIssue) {
  const kind=error instanceof EditorError ? error.issue : issue;
  const message=kind==='save' ? labels.failedSave : labels[kind];
  return error instanceof Error && error.message ? `${message} ${error.message}` : message;
}

/** Pin the displayed document and draft to the opening session. The editor
 * stays mounted while the overlay is hidden so toggling it does not lose work. */
export function FileEditor({editor,path,lang='en',active=true,onClose,onSaved,initialDraft,initialRange,depth=0}:Props) {
  const ui=lang.toLowerCase().startsWith('zh') ? zh : en;
  const [document,setDocument]=useState<EditorDocument>();
  const [text,setText]=useState('');
  const [baseline,setBaseline]=useState('');
  const [state,setState]=useState<'loading'|'ready'|'saving'>('loading');
  const [question,setQuestion]=useState<Question>();
  const [failure,setFailure]=useState<unknown>();
  const [feedback,setFeedback]=useState<Feedback>();
  const [refresh,setRefresh]=useState(0);
  const [caret,setCaret]=useState({line:1,column:1});
  const field=useRef<HTMLTextAreaElement>(null);
  const operation=useRef<AbortController|null>(null);
  const owner=useRef<EditorService|undefined>(undefined);
  const lastRefresh=useRef(0);
  const latest=useRef(editor);
  latest.current=editor;
  const sessionId=editor?.sessionId;
  const chinese=ui===zh;
  const analysisJob=useRef<AbortController|null>(null);
  const [analysis,setAnalysis]=useState<Analysis>();
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [target,setTarget]=useState<Definition>();
  const dirty=text!==baseline;
  const switched=!!document && (document.sessionId!==sessionId || document.path!==path);
  const locked=state==='saving';
  const conflict=failure instanceof EditorError && (failure.issue==='conflict' || failure.issue==='unverified');
  const copyOnly=!editor?.canSaveAs || switched || conflict;
  const service=switched ? owner.current : editor;
  const readOnly=!service?.canDownload;
  const displayPath=document?.absolutePath ?? path;
  const name=displayPath.split(/[\\/]/).pop() || ui.title;

  const canAnalyze=/\.[cm]?[jt]sx?$/i.test(displayPath) && !!document && !switched;
  const clearAnalysis=()=>{
    analysisJob.current?.abort();
    setBusy(false);setNote('');setAnalysis(undefined);
  };
  useEffect(()=>{
    clearAnalysis();
    return ()=>analysisJob.current?.abort();
  },[document,text,sessionId,active]);
  useEffect(()=>{
    if(initialRange && state==='ready' && field.current && !refresh)selectRange(field.current,initialRange);
  },[initialRange,state,refresh]);
  function follow(definition:Definition) {
    const key=(v:string)=>v.replace(/\\/g,'/').toLowerCase();
    if(key(definition.path)===key(displayPath) && field.current)selectRange(field.current,definition.range);
    else if(depth<4)setTarget(definition);
    else setNote(chinese?'请先关闭一个定义窗口。':'Close a definition window first.');
  }
  async function analyze(definition:boolean) {
    if(!canAnalyze || locked || question || !field.current || !sessionId || busy)return;
    const before=field.current.value.slice(0,field.current.selectionStart);
    const position=definition?{line:before.split('\n').length-1,character:before.length-1-before.lastIndexOf('\n')}:undefined;
    clearAnalysis();
    const job=analysisJob.current=new AbortController();
    setBusy(true);
    try {
      const response=await fetch('/api/claude.intelligence',{
        method:'POST',mode:'same-origin',redirect:'error',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json'},signal:AbortSignal.any([job.signal,AbortSignal.timeout(16000)]),
        body:JSON.stringify({sessionId,path:displayPath,text,position,method:definition?'textDocument/definition':'textDocument/diagnostic'}),
      });
      const payload=await response.json();
      if(job.signal.aborted)return;
      if(!response.ok || !payload.ok)throw Error(payload.error?.message);
      const result:Analysis=payload.value;
      if(definition && result.definitions.length===1){follow(result.definitions[0]);return;}
      setAnalysis(result);
      if(!result.diagnostics.length && !result.definitions.length && !result.truncated) {
        setNote(definition?(chinese?'未找到工作区内的定义。':'No definition in this workspace.'):(chinese?'当前文件未发现问题。':'No issues in this file.'));
      }
    } catch(error) {
      if(!job.signal.aborted)setNote(chinese && error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)?error.message:
        chinese?'无法分析当前文件，请检查工作区和文件大小。':'Analysis unavailable. Check the local workspace and 1 MiB file limit.');
    } finally {if(!job.signal.aborted)setBusy(false);}
  }

  // Only a new identity or explicit refresh starts another read. A fresh
  // service wrapper on a streaming frame must not replace a dirty buffer.
  useEffect(()=>{
    if((dirty || locked) && lastRefresh.current===refresh) return;
    lastRefresh.current=refresh;
    const service=latest.current;
    const job=new AbortController();
    setState('loading');setFailure(undefined);setFeedback(undefined);setQuestion(undefined);
    setDocument(undefined);setText('');setBaseline('');setCaret({line:1,column:1});
    if(!service) {setFailure(new EditorError('unavailable'));setState('ready');return;}
    void service.read(path,job.signal).then(value=>{
      if(job.signal.aborted) return;
      owner.current=service;
      // History can seed a draft once. Conflict checks and Revert always use the live disk version.
      const draft=initialDraft!==undefined && refresh===0 ? initialDraft.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n') : value.text;
      setDocument(value);setText(draft);setBaseline(value.text);
    }).catch(error=>{if(!job.signal.aborted)setFailure(error);})
      .finally(()=>{if(!job.signal.aborted)setState('ready');});
    return ()=>job.abort();
  },[path,sessionId,refresh]);
  useEffect(()=>()=>operation.current?.abort(),[]);
  useEffect(()=>{
    if(!dirty) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  useEffect(()=>{
    if(document && active && !question && !locked && !target) field.current?.focus({preventScroll:true});
  },[document,active,question,locked,target]);

  function perform(action:Question) {
    setQuestion(undefined);
    if(action==='close') {onClose();return;}
    if(action==='reload') {setRefresh(n=>n+1);return;}
    setText(baseline);setFeedback(undefined);
    if(!conflict)setFailure(undefined);
  }
  function ask(action:Question) {
    if(locked) return;
    if(dirty) setQuestion(action); else perform(action);
  }
  async function save(copy:boolean) {
    if(!service || !document || !dirty || readOnly || operation.current || question || (copyOnly && !copy)) return;
    const job=new AbortController();
    operation.current=job;
    setState('saving');setFeedback(undefined);
    if(!conflict)setFailure(undefined);
    try {
      const result=await service.save(document,text,job.signal,copy);
      if(job.signal.aborted) return;
      if(result.status==='saved' || result.status==='copy') {
        if(result.status==='saved') setDocument(result.document);
        setFeedback({key:result.status==='saved'?'saved':'savedCopy',path:result.path});
        setBaseline(text);
        onSaved?.(result.path);
      } else setFeedback({key:result.status});
    } catch(error) {
      if(!job.signal.aborted)setFailure(error instanceof Error ? error : new EditorError('save'));
    } finally {
      operation.current=null;
      if(!job.signal.aborted)setState('ready');
    }
  }
  function keyboard(event:KeyboardEvent) {
    if(event.nativeEvent.isComposing) return;
    if(event.key==='F12' && canAnalyze) {
      event.preventDefault();event.stopPropagation();
      if(!event.repeat)void analyze(true);
      return;
    }
    if(event.key==='Escape') return; // Dialog handles the active confirmation first.
    event.stopPropagation();
    if((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='s') {
      event.preventDefault();
      if(!event.repeat && !conflict && !switched) void save(copyOnly);
    }
  }
  function preview() {
    if(!editor?.canPreview || dirty || locked) return;
    try {editor.preview(displayPath);onClose();} catch(error) {setFailure(error);}
  }
  const eol=document?.mixed ? ui.mixed : document?.eol==='\r\n' ? 'CRLF' : document?.eol==='\r'?'CR':'LF';
  return <Dialog label={`${ui.title} · ${name}`} className="file-editor" active={active}
    dismiss={()=>question?setQuestion(undefined):ask('close')}>
    <div className="editor-layout" onKeyDown={keyboard}>
      <header className="editor-heading">
        <FileTextIcon size={20} aria-hidden/>
        <div className="editor-identity"><h2 className="truncate" title={name}>{name}</h2>
          <div className="editor-path truncate" title={displayPath}>{displayPath}</div></div>
        {dirty && <span className="editor-dirty">{ui.dirty}</span>}
        <IconButton icon={XIcon} label={ui.close} disabled={locked} onClick={()=>ask('close')}/>
      </header>
      {canAnalyze && <div className="editor-codebar">
        <button type="button" className="soft-button" disabled={busy||locked||!!question} onClick={()=>void analyze(true)}>{chinese?'转到定义':'Go to definition'} <kbd>F12</kbd></button>
        <button type="button" className="soft-button" disabled={busy||locked||!!question} onClick={()=>void analyze(false)}>{chinese?'检查代码':'Diagnostics'}</button>
        <span className="truncate" role="status">{busy?(chinese?'分析中…':'Analyzing…'):analysis?.diagnostics.length?(chinese?'问题数量 ':'Issues ')+analysis.diagnostics.length:'TS / JS'}</span>
        {(note||analysis||busy) && <IconButton icon={XIcon} size={14} label={ui.close} onClick={clearAnalysis}/>}
      </div>}
      {state==='loading' ? <div className="editor-loading" role="status"><span>{ui.loading}</span><i/><i/><i/><i/></div>
        : document ? <textarea ref={field} className="editor-source" aria-label={ui.input} value={text} wrap="off" autoCorrect="off" autoCapitalize="off"
          placeholder={ui.empty} spellCheck={false} readOnly={locked || readOnly || !!question} onChange={event=>{
            setText(event.currentTarget.value);setFeedback(undefined);
            if(!conflict)setFailure(undefined);
          }} onSelect={event=>{
            const input=event.currentTarget;
            const prefix=input.value.slice(0,input.selectionStart);
            const line=(prefix.match(/\n/g)?.length ?? 0)+1;
            setCaret({line,column:prefix.length-prefix.lastIndexOf('\n')});
          }}/> : <div className="editor-empty"><FileTextIcon size={32} aria-hidden/>
            <p role="alert">{errorText(failure,ui,'read')}</p>
            <button type="button" className="soft-button" onClick={()=>ask('reload')}><ArrowClockwiseIcon/>{ui.retry}</button></div>}
      {canAnalyze && (analysis||note) && <div className="editor-problems" aria-live="polite">
        {note && <p>{note}</p>}
        {analysis?.truncated && <p>{chinese?'已达到分析上限或项目配置不完整，仅显示部分结果。':'Partial results due to project settings or resource limits.'}</p>}
        {analysis?.diagnostics.map((item,i)=><button type="button" key={i} disabled={!!question} onClick={()=>field.current && selectRange(field.current,item.range)}>
          <b data-severity={item.severity}>TS{item.code} · {item.range.start.line+1},{item.range.start.character+1}</b><span>{item.message}</span>
        </button>)}
        {analysis?.definitions.map((item,i)=><button type="button" key={i} disabled={!!question || locked} onClick={()=>follow(item)}>
          <b>{item.range.start.line+1},{item.range.start.character+1}</b><span>{item.path}</span>
        </button>)}
      </div>}
      {target && <FileEditor editor={editor} path={target.path} lang={lang} initialRange={target.range} depth={depth+1} active={active} onSaved={onSaved}
        onClose={()=>{setTarget(undefined);field.current?.focus();}}/>}
      {document && <div className="editor-info"><span>{ui.line} {caret.line} · {ui.column} {caret.column}</span>
        <span>UTF-8{document.bom?' BOM':''} · {eol}</span></div>}
      {document && <div className="editor-status" aria-live="polite">
        {locked ? <span role="status">{ui.saving}</span> : <>
          {switched && <p role="alert">{ui.changedSession}</p>}
          {!!failure && <p role="alert">{errorText(failure,ui,'save')}</p>}
          {feedback && <p role="status">{ui[feedback.key]}{feedback.path && ` · ${feedback.path}`}</p>}
          {!feedback && !failure && !switched && <span>{readOnly?ui.readOnly:copyOnly?ui.noPicker:ui.picker}</span>}
        </>}
      </div>}
      {question ? <div className="editor-confirm" role="alertdialog" aria-label={ui.dirty}>
        <p>{ui[question==='close'?'confirmClose':question==='reload'?'confirmReload':'confirmReset']}</p>
        <button type="button" autoFocus className="soft-button" onClick={()=>setQuestion(undefined)}>{ui.keep}</button>
        <button type="button" className="soft-button error" onClick={()=>perform(question)}>{ui.discard}</button>
      </div> : <footer className="editor-actions">
        {editor?.canPreview && <button type="button" className="soft-button" disabled={dirty || locked || switched} onClick={preview}><ArrowSquareOutIcon size={16}/>{ui.preview}</button>}
        <span className="spacer"/>
        {document && <>
          <IconButton icon={ArrowClockwiseIcon} label={ui.reload} disabled={locked || switched} onClick={()=>ask('reload')}/>
          <IconButton icon={ArrowCounterClockwiseIcon} label={ui.revert} disabled={!dirty || locked} onClick={()=>ask('revert')}/>
          <button type="button" className="primary" disabled={readOnly || !dirty || locked} onClick={()=>void save(copyOnly)}>{copyOnly?ui.copy:ui.save}</button>
        </>}
      </footer>}
    </div>
  </Dialog>;
}
