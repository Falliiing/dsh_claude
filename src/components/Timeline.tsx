import {useCallback,useDeferredValue,useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react';
import {ArrowDownIcon,ArrowUpIcon,MagnifyingGlassIcon,XIcon} from '@phosphor-icons/react';
import {IconButton} from './Controls';
import type {TimelineEntry} from '../activity';

const SIZE=64, STEP=28;
export const entryKey=(e:TimelineEntry)=>e.kind==='message'?e.message.key:e.key;
function searchable(entry:TimelineEntry) {
  return entry.kind==='message'?entry.message.content:entry.actions.map(a=>[a.detail,a.command,a.tool,...a.paths].join(' ')).join('\n');
}
export function useTimeline(entries:TimelineEntry[],box:RefObject<HTMLDivElement|null>,follow:RefObject<boolean>,zh:boolean) {
  const [first,setFirst]=useState<string>();
  const [query,setQuery]=useState('');
  const [finding,setFinding]=useState(false);
  const [index,setIndex]=useState(0);
  const [away,setAway]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const target=useRef<{key:string;offset?:number}|null>(null);
  const count=entries.length;
  const start=first?Math.max(0,entries.findIndex(e=>entryKey(e)===first)):Math.max(0,count-SIZE);
  const end=Math.min(count,start+SIZE);
  const rows=entries.slice(start,end);
  const needle=useDeferredValue(query.trim().toLocaleLowerCase());
  const hits=useMemo(()=>needle?entries.flatMap((entry,i)=>searchable(entry).toLocaleLowerCase().includes(needle)?[i]:[]):[],[entries,needle]);
  const current=hits.length?hits[Math.min(hits.length-1,index)]:undefined;
  const match=current===undefined?undefined:entryKey(entries[current]);
  const find=useCallback(()=>{setFinding(true);requestAnimationFrame(()=>{input.current?.focus();input.current?.select();});},[]);
  function latest(){target.current=null;follow.current=true;setFirst(undefined);setAway(false);if(box.current)box.current.scrollTop=box.current.scrollHeight;}
  function position(next:number){
    next=Math.max(0,Math.min(count-SIZE,next));
    setFirst(next+SIZE>=count?undefined:entryKey(entries[next]));
  }
  function page(back:boolean){
    const el=box.current;if(!el)return;
    const keys=el.querySelectorAll<HTMLElement>('[data-timeline-key]');
    const anchor=keys[back?0:keys.length-1];
    follow.current=false;setAway(true);
    if(anchor)target.current={key:anchor.dataset.timelineKey!,offset:anchor.getBoundingClientRect().top};
    position(start+(back?-STEP:STEP));
  }
  useLayoutEffect(()=>{
    if(current===undefined || !match || !finding)return;
    follow.current=false;setAway(true);target.current={key:match};position(current-12);
  },[match,finding]);
  useLayoutEffect(()=>{
    const el=box.current, aim=target.current;
    if(!el)return;
    if(aim){
      const row=Array.from(el.querySelectorAll<HTMLElement>('[data-timeline-key]')).find(node=>node.dataset.timelineKey===aim.key);
      if(!row)return;
      el.scrollTop+=row.getBoundingClientRect().top-(aim.offset??(el.getBoundingClientRect().top+40));
      target.current=null;
    }else if(follow.current)el.scrollTop=el.scrollHeight;
  },[start,end,match,entries]);
  useEffect(()=>{
    const el=box.current;
    if(!el)return;
    const shortcut=(e:KeyboardEvent)=>{
      if(!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='f'||e.altKey||e.shiftKey||!el.getClientRects().length||el.closest('.app')?.querySelector('dialog[open]'))return;
      e.preventDefault();e.stopPropagation();find();
    };
    const doc=el.ownerDocument;doc.addEventListener('keydown',shortcut,true);
    return ()=>doc.removeEventListener('keydown',shortcut,true);
  },[find]);
  useLayoutEffect(()=>{
    const el=box.current;
    if(!el || !el.firstElementChild)return;
    const measure=()=>{
      if(target.current)return;
      if(follow.current && end===count)el.scrollTop=el.scrollHeight;
      const bottom=end===count && el.scrollHeight-el.clientHeight-el.scrollTop<44;
      if(bottom)follow.current=true;
      setAway(!bottom);
    };
    const observer=new ResizeObserver(measure);
    observer.observe(el);observer.observe(el.firstElementChild);measure();
    return ()=>observer.disconnect();
  },[end,count,box,follow]);
  function move(direction:number) {if(hits.length)setIndex(n=>(n+direction+hits.length)%hits.length);}
  function dismiss(){setFinding(false);setQuery('');setIndex(0);box.current?.focus({preventScroll:true});}
  function onScroll(){
    const el=box.current;if(!el || target.current)return;
    const gap=el.scrollHeight-el.clientHeight-el.scrollTop;
    const bottom=gap<44 && end===count;
    follow.current=bottom;setAway(!bottom);
    if(bottom && first)setFirst(undefined);
    if(!bottom && first===undefined && rows.length===SIZE)setFirst(entryKey(rows[0]));
    if(el.scrollTop<65 && start>0 && !finding)page(true);
    else if(gap<65 && end<count && !finding)page(false);
  }
  const search=finding && <div className="thread-find"><MagnifyingGlassIcon size={16}/>
    <input ref={input} type="search" value={query} placeholder={zh?'查找已加载的消息和路径':'Find loaded messages and paths'} aria-label={zh?'在对话中查找':'Find in conversation'} onChange={e=>{setQuery(e.currentTarget.value);setIndex(0);}}
      onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();dismiss();}else if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();move(e.shiftKey?-1:1);}}}/>
    <small>{hits.length?`${Math.min(index+1,hits.length)}/${hits.length}`:'0'}</small>
    <IconButton label={zh?'上一个匹配':'Previous match'} icon={ArrowUpIcon} onClick={()=>move(-1)} disabled={!hits.length}/>
    <IconButton label={zh?'下一个匹配':'Next match'} icon={ArrowDownIcon} onClick={()=>move(1)} disabled={!hits.length}/>
    <IconButton label={zh?'关闭查找':'Close find'} icon={XIcon} onClick={dismiss}/>
  </div>;
  const top=start>0 && <button className="timeline-page" type="button" onClick={()=>{follow.current=false;position(start-STEP);if(box.current)box.current.scrollTop=100;}}>{zh?`更早的消息 (${start})`:`Earlier messages (${start})`}</button>;
  const more=end<count && <button className="timeline-page" type="button" onClick={()=>position(start+STEP)}>{zh?'显示后续消息':'Show newer messages'}</button>;
  const jump=away && <button type="button" className="jump-latest" onClick={latest}><ArrowDownIcon size={14}/>{zh?'回到最新':'Jump to latest'}</button>;
  return {rows,top,more,find,match,search,jump,onScroll,atEnd:end===count};
}
