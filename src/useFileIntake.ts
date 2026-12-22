import {useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject} from 'react';
import type {Runtime} from './session';
import {checkFiles, getTransferFiles} from './media';
import type {Translate} from './locale';
import type {Draft, DraftStore} from './components/Composer';

type Intake = DraftStore & {
  t: Translate; runtime?: Runtime; visible:boolean; enabled:boolean; thread:boolean;
  content: RefObject<HTMLDivElement|null>;
};

/** Own file gestures only inside the foreground Claude surface. In particular,
 * the underlying DSH composer also listens for unclaimed document-level drops. */
export function useFileIntake({t,runtime,visible,enabled,thread,content,draft,update}:Intake) {
  const [dragging,setDragging] = useState(false);
  const depth = useRef(0);
  function reset() { depth.current=0; setDragging(false); }
  useEffect(()=>{
    if (!enabled || !visible) { reset(); return; }
    window.addEventListener('blur',reset);
    window.addEventListener('dragend',reset,true);
    window.addEventListener('drop',reset,true);
    return ()=>{
      window.removeEventListener('blur',reset);
      window.removeEventListener('dragend',reset,true);
      window.removeEventListener('drop',reset,true);
    };
  },[enabled,visible]);
  function add(files:File[],directories=false,text='') {
    if (!visible || !enabled || draft.sending) return;
    if (thread && !runtime?.canUpload) { update({error:t('uploadFailed')}); return; }
    if (!files.length) {update({error:t(directories?'fileFolder':'fileReadError')});return;}
    const input=content.current?.querySelector<HTMLTextAreaElement>('.input-box textarea');
    const start = input?.selectionStart ?? draft.text.length;
    const end = input?.selectionEnd ?? start;
    const insert=text && !/^file:\/\//i.test(text) && !/^[A-Za-z]:[\\/]/.test(text) ? text : '';
    update((previous:Draft)=>{
      if (previous.sending) return {};
      const next=[...previous.files,...files];
      const problem=checkFiles(next,runtime?.limits,t);
      if(problem) return {error:problem};
      return {files:next,error:directories?t('fileFolder'):undefined,
        ...(insert?{text:previous.text.slice(0,start)+insert+previous.text.slice(end)}:{})};
    });
    input?.focus({preventScroll:true});
    if (insert) requestAnimationFrame(()=>{if(input?.isConnected) input.setSelectionRange(start+insert.length,start+insert.length);});
  }
  function blocked(target:EventTarget|null) {
    return !enabled || draft.sending || (target instanceof Element && !!target.closest('dialog, [role=dialog], [role=menu], .request-card'));
  }
  function paste(event:ClipboardEvent<HTMLDivElement>) {
    if (!visible) return;
    const data=event.clipboardData;
    if(!data || (!data.files.length && !Array.from(data.items).some(item=>item.kind==='file'))) return;
    event.stopPropagation();
    if(blocked(event.target)) return;
    event.preventDefault();
    const {files,directories}=getTransferFiles(data);
    add(files,directories,data.getData('text/plain'));
  }
  function drag(event:DragEvent<HTMLDivElement>) {
    const data=event.dataTransfer;
    if (!visible || !data || !Array.from(data.types).some(type=>type==='Files' || type==='application/x-dsh-file')) return;
    event.stopPropagation(); event.preventDefault();
    if (blocked(event.target)) {data.dropEffect='none';reset();return;}
    if (event.type==='dragleave') {
      depth.current=Math.max(0,depth.current-1);
      if (!depth.current || !event.relatedTarget) reset();
    } else if (event.type==='drop') {
      reset();
      const internal=runtime?.readDrag?.(data);
      if (internal) {add([internal]);return;}
      const {files,directories}=getTransferFiles(data);
      add(files,directories);
    } else {
      if(event.type==='dragenter') depth.current++;
      data.dropEffect='copy';setDragging(true);
    }
  }
  return {dragging,add,events:{onPasteCapture:paste,onDragEnterCapture:drag,onDragOverCapture:drag,onDragLeaveCapture:drag,onDropCapture:drag}};
}
