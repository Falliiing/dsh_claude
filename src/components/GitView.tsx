import {useEffect,useMemo,useState} from 'react';
import {ArrowClockwiseIcon,CaretRightIcon,GitBranchIcon} from '@phosphor-icons/react';
import {IconButton} from './Controls';

type Props={sessionId:string;zh:boolean};
type Entry={hash:string;at:number;label:string;title:string};
type Kind='log'|'stash';

async function read(sessionId:string,kind:Kind,signal:AbortSignal):Promise<Entry[]> {
  const response=await fetch('/api/claude.git',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId,kind}),
    signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
  });
  if(!response.ok)throw Error(String(response.status));
  const rows=(await response.json()).value;
  if(!Array.isArray(rows)||rows.length>30||!rows.every(row=>row && typeof row.hash==='string' &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.hash) && Number.isSafeInteger(row.at) && Math.abs(row.at)<=8.64e15 &&
    typeof row.label==='string' && row.label.length<=100 && typeof row.title==='string' && row.title.length<=300))throw Error();
  return rows;
}

function History({sessionId,zh}:Props) {
  const [kind,setKind]=useState<Kind>('log');
  const [revision,refresh]=useState(0);
  const [rows,setRows]=useState<Entry[]>();
  const [error,setError]=useState('');
  const [copied,setCopied]=useState('');
  const format=useMemo(()=>new Intl.DateTimeFormat(zh?'zh-CN':'en-US',{year:'numeric',month:'short',day:'numeric'}),[zh]);
  useEffect(()=>{
    const job=new AbortController();
    void read(sessionId,kind,job.signal).then(data=>{
      if(!job.signal.aborted)setRows(data);
    },reason=>{
      if(!job.signal.aborted)setError(reason instanceof Error && reason.message || 'failed');
    });
    return ()=>job.abort();
  },[sessionId,kind,revision]);

  function change(next:Kind) {
    setRows(undefined);setError('');setCopied('');
    if(kind===next)refresh(n=>n+1);
    else setKind(next);
  }
  const busy=!rows&&!error;
  const problem=error==='404'?(zh?'当前目录没有 Git 仓库。请打开仓库根目录。':'Open the root of a Git repository.'):
    error==='403'?(zh?'仅支持有读取权限、包含 .git 目录的本地工作区。':'Open a readable local workspace with a .git directory.'):
    error==='429'?(zh?'Git 查询繁忙，请稍后刷新。':'Git is busy. Refresh in a moment.'):
    zh?'无法读取历史，请检查 Git 安装和工作区后重试。':'Check your Git installation and workspace, then refresh.';
  return <div className="history-body">
    <div className="inspect-stages" role="group" aria-label={zh?'Git 历史类型':'Git history type'}>
      <button type="button" aria-pressed={kind==='log'} disabled={busy} onClick={()=>change('log')}>{zh?'提交':'Commits'}</button>
      <button type="button" aria-pressed={kind==='stash'} disabled={busy} onClick={()=>change('stash')}>{zh?'贮藏':'Stashes'}</button>
      <span className="spacer"/>
      <IconButton icon={ArrowClockwiseIcon} disabled={busy} label={zh?'刷新 Git 历史':'Refresh Git history'} onClick={()=>change(kind)}/>
    </div>
    {busy && <p className="inspect-note" role="status"><i className="media-spinner"/>{zh?'正在读取 Git 历史…':'Reading Git history…'}</p>}
    {error && <p className="inspect-note" role="alert">{problem}</p>}
    {rows?.length===0 && <p className="inspect-note">{kind==='log'?(zh?'当前分支暂无提交。':'No commits on this branch.'):(zh?'暂无贮藏。':'No stashes.')}</p>}
    {!!rows?.length && <>
      <div className="history-list">{rows.map(({hash,at,label,title},index)=>
        <button type="button" key={hash+index} title={title+'\n'+hash}
          aria-label={(zh?'复制提交哈希':'Copy commit hash')+' '+hash.slice(0,8)+' '+title}
          onClick={async()=>{
            try{await navigator.clipboard.writeText(hash);setCopied(hash);}
            catch{setCopied('failed');}
          }}>
          <span className="truncate" dir="auto">{title || (zh?'（无标题）':'(Untitled)')}</span>
          <small className="truncate"><code>{hash.slice(0,8)}</code> · {format.format(at)} · <bdi>{label}</bdi></small>
        </button>)}</div>
      <p className="history-hint" role="status">{copied==='failed'?(zh?'复制失败，请检查剪贴板权限。':'Check clipboard permissions.'):
        copied?(zh?'已复制完整哈希 ':'Copied full hash ')+copied.slice(0,8):
        zh?'只读显示最近 30 条，点击记录复制完整哈希。':'Latest 30 entries, read-only. Select an entry to copy its hash.'}</p>
    </>}
  </div>;
}

export function GitView({sessionId,zh}:Props) {
  const [open,setOpen]=useState(false);
  return <div className="local-history">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <GitBranchIcon size={16}/><span className="spacer">{zh?'Git 提交与贮藏':'Git commits and stashes'}</span>
      <CaretRightIcon size={13} className="disclosure"/>
    </button>
    {open && <History key={sessionId} sessionId={sessionId} zh={zh}/>}
  </div>;
}
