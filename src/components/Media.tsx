import {memo, useEffect, useRef, useState} from 'react';
import {ArrowClockwiseIcon, FileTextIcon, ImageBrokenIcon, MagnifyingGlassPlusIcon, XIcon} from '@phosphor-icons/react';
import {Dialog, IconButton} from './Controls';
import {formatBytes, imageType, type Transfer} from '../media';
import type {ImageRef, Message, Runtime} from '../session';
import type {Translate} from '../locale';

export type MediaSource = Pick<Runtime,'session'|'imageUrl'|'peekImageUrl'> & {id?:string};
type PictureProps = {name:string; t:Translate; file?:File; refData?:ImageRef; preview?:string; runtime?:MediaSource};
const Picture=memo(function Picture({name,t,file,refData,preview,runtime}:PictureProps) {
  const [url,setUrl] = useState<string>();
  const [attempt,setAttempt] = useState(0);
  const [state,setState] = useState<'loading'|'ready'|'error'>('loading');
  const [expanded,setExpanded] = useState(false);
  const holder=useRef<HTMLDivElement>(null);
  const load=runtime?.imageUrl, peek=runtime?.peekImageUrl, session=runtime?.session;
  useEffect(()=>{
    let live=true,owned:string|undefined,timer:ReturnType<typeof setTimeout>|undefined,probe:HTMLImageElement|undefined;
    setState('loading');setUrl(undefined);
    function cleanup(){
      live=false;
      clearTimeout(timer);
      if(probe){probe.onload=probe.onerror=null;probe.removeAttribute('src');probe=undefined;}
      // Only draft and fallback URLs belong to this component. DSH owns its session cache.
      if(owned){URL.revokeObjectURL(owned);owned=undefined;}
    }
    const fail=()=>{if(live){cleanup();setState('error');}};
    async function resolve() {
      if(!live)return;
      timer=setTimeout(fail,25000);
      try {
        let src=preview;
        if(file) src=owned=URL.createObjectURL(file);
        if (refData) {
          if (load && !attempt) src=peek?.(refData) ?? await load(refData);
          else if (session?.readAttachment) {
            const result=await session.readAttachment(refData);
            if (!result.ok || !live) return fail();
            const {data,attachment}=result.value;
            const bytes=data.buffer instanceof ArrayBuffer
              ? new Uint8Array(data.buffer,data.byteOffset,data.byteLength) : new Uint8Array(data);
            src=owned=URL.createObjectURL(new Blob([bytes],{type:attachment.mediaType}));
          } else if (load) src=await load(refData);
        }
        if(!live) return;
        if (!src || !/^(blob:|data:image\/(png|jpeg|webp|gif);base64,)/i.test(src)) return fail();
        setUrl(src);
        probe=new Image();
        probe.onload=()=>{clearTimeout(timer);probe=undefined;if(live)setState('ready');};
        probe.onerror=fail;
        probe.src=src;
      } catch {fail();}
    }
    let observer:IntersectionObserver|undefined;
    if(refData && holder.current && typeof IntersectionObserver==='function') {
      observer=new IntersectionObserver(rows=>{if(rows.some(row=>row.isIntersecting)){observer?.disconnect();void resolve();}},{rootMargin:'400px'});
      observer.observe(holder.current);
    } else void resolve();
    return ()=>{
      observer?.disconnect();cleanup();
    };
  },[file,refData?.attachmentId,preview,session,load,peek,attempt]);
  const dimensions=refData ? {aspectRatio:`${refData.width}/${refData.height}`} : undefined;
  return <div className="media-picture" ref={holder} data-state={state} title={name}>
    {state==='error' ? <button type="button" className="media-failure" onClick={()=>setAttempt(n=>n+1)} aria-label={`${t('retry')} ${name}`}>
      <ImageBrokenIcon size={19}/><span className="truncate">{t('imageError')}</span><ArrowClockwiseIcon size={14}/></button>
      : state==='ready' && url ? <button type="button" className="media-thumb" aria-label={`${t('previewImage')} ${name}`} onClick={()=>setExpanded(true)}>
        <img src={url} alt={name} draggable={false} decoding="async" onError={()=>setState('error')}/>
        {file && <span className="draft-filename truncate">{name}</span>}
        <MagnifyingGlassPlusIcon className="media-zoom" size={17}/>
      </button> : <div className="media-skeleton" style={dimensions} role="status" aria-label={t('loading')}><i className="media-spinner"/></div>}
    {expanded && url && <Dialog className="image-lightbox" label={`${t('previewImage')} ${name}`} dismiss={()=>setExpanded(false)}>
      <header><span className="truncate">{name}</span><IconButton icon={XIcon} label={t('closeWindow')} onClick={()=>setExpanded(false)}/></header>
      <img src={url} alt={name} draggable={false}/>
    </Dialog>}
  </div>;
});
function FileCard({name,bytes,asFile,t}:{name:string;bytes:number;asFile?:boolean;t:Translate}) {
  const ext=name.match(/\.([^.]{1,8})$/)?.[1]?.toUpperCase();
  return <div className="media-file" title={name}><FileTextIcon size={23}/><span><span className="truncate">{name}</span>
    <small>{asFile ? t('fileOnly') : ext || t('files')} · {bytes===0?t('emptyFile'):formatBytes(bytes)}</small></span></div>;
}
export function MessageMedia({media,source,t}:{media:NonNullable<Message['media']>;source:MediaSource;t:Translate}) {
  return <div className="message-media">{media.map(({type,value},i)=>{
    const id='attachmentId' in value ? value.attachmentId : value.previewUrl;
    const key=`${source.id}-${i}-${id}`;
    if(type==='file') return <FileCard key={key} name={value.name} bytes={value.bytes} t={t}/>;
    return <Picture key={key} name={value.name || t('image')} runtime={source} t={t}
      {...('previewUrl' in value?{preview:value.previewUrl}:{refData:value})}/>;
  })}</div>;
}
export function DraftMedia({files,disabled,remove,t}:{files:File[];disabled:boolean;remove(index:number):void;t:Translate}) {
  return <div className="draft-media" title={t('filesHint')}>{files.map((file,i)=>{
    const name=file.name || t('image');
    return <div className="draft-tile" key={`${file.name}-${i}-${file.lastModified}-${file.size}`}>
      {imageType(file) ? <Picture file={file} name={name} t={t}/> : <FileCard name={name} bytes={file.size} asFile={file.type.startsWith('image/')} t={t}/>}
      <IconButton className="remove-file" icon={XIcon} size={12} label={`${t('remove')} ${name}`} disabled={disabled} onClick={()=>remove(i)}/>
    </div>;
  })}</div>;
}
export function UploadStatus({progress,cancel,t}:{progress:Transfer;cancel():void;t:Translate}) {
  const percent=progress.total && progress.loaded ? Math.min(100,Math.floor(progress.loaded*100/progress.total)):undefined;
  return <div className="upload-status" role="status">
    <i className="media-spinner"/><span>{t(progress.stage)}{progress.index ? ` ${progress.index}/${progress.count} ·` : ''}</span>
    <span className="truncate" title={progress.name}>{progress.name}</span>
    {percent!==undefined && <small>{percent}%</small>}
    {progress.stage!=='sending' && <button type="button" className="upload-cancel" onClick={cancel}>{t('cancelUpload')}</button>}
    <div className="transfer-track"><span className={percent===undefined?'unknown':''} style={{width:percent===undefined?'32%':`${percent}%`}}/></div>
  </div>;
}
