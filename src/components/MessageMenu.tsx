import {useEffect, useState} from 'react';
import {ChatTeardropTextIcon, CopyIcon, FileArrowDownIcon, GitForkIcon, MagnifyingGlassIcon, PencilSimpleIcon, QuotesIcon, ChartPieSliceIcon, FilesIcon} from '@phosphor-icons/react';
import type {Message} from '../session';
import type {WorkspaceActions} from '../actions';
import type {DraftStore} from './Composer';
import {Dialog} from './Controls';

export type MessageTarget = {anchor:HTMLElement;point:{x:number;y:number};message?:Message;selection:string};
export function MessageMenu({target,close,props,find}:{target:MessageTarget;close():void;props:WorkspaceActions & DraftStore;find():void}) {
  const {runtime,inspector,update,draft,openFork,report,t,route}=props;
  const zh=inspector.lang.startsWith('zh');
  const item=target.message,selection=target.selection,body=item?.content || '';
  const seq=item && /^(assistant|user|steering):\d+$/.test(item.key)?Number(item.key.split(':')[1]):undefined;
  const turn=item && runtime?.usage.byMessage.get(item.key);
  const [busy,setBusy]=useState(false);
  const active=route.id && runtime?.current?.id===route.id;
  const label=zh?'消息操作':'Message actions';
  useEffect(()=>{
    const thread=target.anchor.closest('.thread');
    thread?.addEventListener('wheel',close,{once:true,passive:true});
    thread?.addEventListener('touchmove',close,{once:true,passive:true});
    return ()=>{thread?.removeEventListener('wheel',close);thread?.removeEventListener('touchmove',close);};
  },[target,close]);
  function insert(value:string) {
    update(old=>old.sending?{}:{text:old.text?old.text+'\n\n'+value:value,error:undefined});
    const area=target.anchor.closest('main')?.querySelector<HTMLTextAreaElement>('.input-box textarea');
    requestAnimationFrame(()=>{area?.focus();area?.setSelectionRange(area.value.length,area.value.length);});
  }
  async function copy(value:string){try{await navigator.clipboard.writeText(value);}catch{report(zh?'无法复制，请选择文字后按 Ctrl+C。':'Select text and press Ctrl+C to copy.');}}
  async function fork(){
    if(!route.id || !runtime?.forkAt || seq===undefined || !active || busy)return;
    setBusy(true);
    try{const id=await runtime.forkAt(route.id,seq);if(target.anchor.isConnected)openFork(id);}
    catch(error){report(error instanceof Error?error.message:t('failed'));}
    finally{setBusy(false);close();}
  }
  function exportChat(){
    const text=runtime?.readConversation().filter(m=>m.key!=='stream' && ['user','assistant'].includes(m.role)).map(m=>{
      const role=m.role==='user'?(zh?'我':'You'):(zh?'助手':'Assistant');
      return `## ${role}\n\n${[m.content,...(m.media??[]).map(file=>`[${file.value.name||t('image')}]`)].filter(Boolean).join('\n\n')}`;
    }).join('\n\n');
    if(!text)return;
    const url=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='conversation.md';link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  const options=[
    ...(selection?[{icon:CopyIcon,label:zh?'复制选中内容':'Copy selection',run:()=>copy(selection)}]:[]),
    ...(body?[{icon:CopyIcon,label:zh?'复制消息':'Copy message',run:()=>copy(body)},
      {icon:QuotesIcon,label:zh?'引用回复':'Quote reply',disabled:draft.sending,run:()=>insert((selection||body).split('\n').map(line=>'> '+line).join('\n')+'\n\n')},
      ...(item?.role==='user'?[{icon:PencilSimpleIcon,label:zh?'在输入框中编辑':'Edit in composer',disabled:draft.sending,run:()=>insert(body)}]:[]),
      ...(item?.role==='assistant'?[{icon:ChatTeardropTextIcon,label:zh?'继续追问':'Ask a follow-up',disabled:draft.sending,run:()=>insert((zh?'关于这段回答：':'Regarding this reply: ')+(selection||body).slice(0,400)+'\n')}]:[]),
    ]:[]),
    ...(seq!==undefined && runtime?.forkAt?[{icon:GitForkIcon,label:zh?'从这里分叉会话':'Branch from here',run:fork}]:[]),
    {icon:MagnifyingGlassIcon,label:zh?'在对话中查找':'Find in conversation',run:find},
    {icon:FilesIcon,label:zh?'查看文件改动':'Review file changes',run:()=>inspector.open({tab:'files',turn:turn?.turn})},
    {icon:ChartPieSliceIcon,label:zh?'查看会话用量':'View usage',run:()=>inspector.open({tab:'usage'})},
    {icon:FileArrowDownIcon,label:zh?'导出已加载的对话':'Export loaded conversation',disabled:!runtime?.hasMessages,run:exportChat},
  ];
  return <Dialog label={label} className="menu message-popup" anchor={target.anchor} point={target.point} modal={false} dismiss={close}>
    <div role="menu" aria-label={label} onKeyDown={e=>{
      if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
      const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const i=buttons.indexOf(e.target as HTMLButtonElement);e.preventDefault();
      buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
    }}>
      {options.map(({icon:Icon,label:name,run,...rest})=><button type="button" role="menuitem" key={name} disabled={busy || ('disabled' in rest && !!rest.disabled)}
        onClick={()=>{if(run!==fork)close();void run();}}><Icon size={16}/>{name}{busy&&run===fork&&<i className="media-spinner"/>}</button>)}
    </div>
  </Dialog>;
}
