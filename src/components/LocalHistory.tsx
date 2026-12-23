import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowClockwiseIcon,CaretRightIcon,ClockCounterClockwiseIcon,CopyIcon,TrashIcon,XIcon} from '@phosphor-icons/react';
import {filename,type Inspector} from '../activity';
import {formatBytes} from '../media';
import {Dialog,IconButton} from './Controls';

type Entry={id:string;path:string;at:number;bytes:number;source?:'tool'|'external'};
type Operation={action:'list'}|{action:'scan'}|{action:'read';id:string}|{action:'clear';confirm:true;head:string};
type Props={sessionId:string;inspector:Inspector;active:boolean};

async function request(sessionId:string,op:Operation,signal:AbortSignal) {
  const response=await fetch('/api/claude.history',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId,...op}),
    signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
  });
  if(!response.ok)throw Error(String(response.status));
  return (await response.json()).value;
}

function Versions({sessionId,inspector,active}:Props) {
  const zh=inspector.lang.startsWith('zh');
  const [entries,setEntries]=useState<Entry[]>([]);
  const [confirm,setConfirm]=useState(false);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [preview,setPreview]=useState<{entry:Entry;text:string}>();
  const [copied,setCopied]=useState<'ok'|'failed'>();
  const pending=useRef<AbortController|null>(null);
  const format=useMemo(()=>new Intl.DateTimeFormat(zh?'zh-CN':'en-US',{
    month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,
  }),[zh]);

  async function run(op:Operation,entry?:Entry) {
    pending.current?.abort();
    const job=new AbortController();
    pending.current=job;
    setBusy(true);setError('');setConfirm(false);setCopied(undefined);
    try {
      const result=await request(sessionId,op,job.signal);
      if(job.signal.aborted)return;
      if(entry) {
        if(result?.path!==entry.path || typeof result.text!=='string')throw Error();
        setPreview({entry,text:result.text});
      } else if (op.action === 'scan') {
        if (!result || !Array.isArray(result.entries)) throw Error();
        setEntries(result.entries);
        if (result.added) setError(zh?`已补记 ${result.added} 个外部改动。`:`Recorded ${result.added} external change(s).`);
      } else {
        if(!Array.isArray(result) || !result.every(e=>e && typeof e.id==='string' && typeof e.path==='string' &&
          Number.isSafeInteger(e.at) && Number.isSafeInteger(e.bytes)))throw Error();
        setEntries(result);
      }
    } catch(e) {
      if(!job.signal.aborted)setError(e instanceof Error && e.message==='409'
        ? zh?'文件历史有更新，请刷新后重新确认。':'History changed. Refresh before clearing.'
        : zh?'无法访问本地文件历史，请检查工作区或刷新重试。':'Local history unavailable. Check the workspace or refresh.');
    } finally {
      if(!job.signal.aborted)setBusy(false);
    }
  }
  useEffect(()=>{
    void run({action:'list'});
    return ()=>pending.current?.abort();
  },[sessionId]);
  return <div className="history-body">
    <div className="history-actions">
      <span className="spacer">{zh?'当前会话与工作区':'This session and workspace'} · {entries.length}/80</span>
      <IconButton icon={ArrowClockwiseIcon} disabled={busy} label={zh?'刷新历史':'Refresh history'} onClick={()=>void run({action:'list'})}/>
      <button type="button" className="soft-button" disabled={busy} onClick={()=>void run({action:'scan'})}>{zh?'检查外部改动':'Scan external changes'}</button>
      <IconButton icon={TrashIcon} disabled={busy || !entries.length} label={zh?'清空文件历史':'Clear file history'} onClick={()=>setConfirm(true)}/>
    </div>
    {confirm && <div className="history-actions" role="group" aria-label={zh?'确认清空':'Confirm clearing history'}>
      <p>{zh?'永久清空本列表中的版本？磁盘文件会保留。':'Permanently clear these versions? Files on disk will be kept.'}</p>
      <button type="button" className="soft-button" onClick={()=>setConfirm(false)}>{zh?'取消':'Cancel'}</button>
      <button type="button" className="soft-button error" onClick={()=>void run({action:'clear',confirm:true,head:entries[0].id})}>{zh?'确认清空':'Clear versions'}</button>
    </div>}
    {error && <p className="inspect-note" role="alert">{error}</p>}
    {busy && <p className="inspect-note" role="status"><i className="media-spinner"/>{zh?'正在加载…':'Loading…'}</p>}
    {!busy && !entries.length && !error && <p className="inspect-note">{zh?'暂无文件版本。':'No versions yet.'}</p>}
    {!!entries.length && <div className="history-list">
      {entries.map(entry=><button type="button" key={entry.id} title={entry.path} disabled={busy} aria-haspopup="dialog"
        onClick={()=>void run({action:'read',id:entry.id},entry)}>
        <span className="truncate">{filename(entry.path)}{entry.source==='external' && <em className="history-external"> · {zh?'外部':'external'}</em>}</span>
        <small>{format.format(entry.at)} · {formatBytes(entry.bytes)}</small>
      </button>)}
    </div>}
    <p className="history-hint">{zh?'保留文件工具产生的近期文本版本。点击“检查外部改动”可补记已记录文件的当前版本，终端和其他程序无法恢复未观察到的中间版本。':'File tool versions are kept locally. Scan external changes to checkpoint the current versions of files already in history. Unobserved intermediate states from terminals or other programs cannot be recovered.'}</p>
    {preview && <Dialog label={zh?'历史版本':'File version'} className="history-preview" active={active} dismiss={()=>setPreview(undefined)}>
      <div className="history-actions"><h2 className="spacer truncate">{filename(preview.entry.path)}</h2>
        <IconButton icon={XIcon} label={zh?'关闭预览':'Close preview'} onClick={()=>setPreview(undefined)}/></div>
      <p>{preview.entry.path}</p>
      <p>{format.format(preview.entry.at)} · {formatBytes(preview.entry.bytes)}</p>
      <pre tabIndex={0}>{preview.text.slice(0,65536) || (zh?'（空文件）':'(Empty file)')}</pre>
      {preview.text.length>65536 && <p>{zh?'预览已截短，复制和恢复均使用全文。':'Preview truncated. Copy and restore use the full text.'}</p>}
      <p role="status">{copied==='failed'?(zh?'复制失败，请检查剪贴板权限。':'Check clipboard access and try again.'):
        zh?'恢复为草稿后，可在编辑器中核对并手动保存。':'Review the draft in the editor before saving.'}</p>
      <div className="history-actions">
        <button type="button" className="soft-button" onClick={async()=>{
          try{await navigator.clipboard.writeText(preview.text);setCopied('ok');}catch{setCopied('failed');}
        }}><CopyIcon size={15}/>{copied==='ok'?(zh?'已复制':'Copied'):(zh?'复制全文':'Copy full text')}</button>
        <button type="button" className="primary" onClick={()=>{setPreview(undefined);inspector.edit(preview.entry.path,preview.text);}}>
          {zh?'恢复为草稿':'Restore to draft'}</button>
      </div>
    </Dialog>}
  </div>;
}

/** No network request, timers or clipboard content retained while collapsed. */
export function LocalHistory(props:Props) {
  const [open,setOpen]=useState(false);
  return <div className="local-history">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <ClockCounterClockwiseIcon size={16}/><span className="spacer">{props.inspector.lang.startsWith('zh')?'本地文件历史':'Local file history'}</span>
      <CaretRightIcon size={13} className="disclosure"/>
    </button>
    {open && <Versions key={props.sessionId} {...props}/>}
  </div>;
}
