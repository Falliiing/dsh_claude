import {useEffect,useState} from 'react';
import {ArrowSquareOutIcon,GlobeIcon,XIcon} from '@phosphor-icons/react';
import {Dialog,IconButton} from './Controls';
import type {Runtime} from '../session';

// An explicit per-message request uses the active agent's web tools and its
// existing permission/authentication settings. External searches use only the
// separately entered query, never the draft, attachment names or conversation.
export function SearchOptions({runtime,enabled,zh,choose,close}:{runtime?:Runtime;enabled:boolean;zh:boolean;choose(on:boolean):void;close():void}) {
  const [query,setQuery]=useState('');
  const [providers,setProviders]=useState<string[]>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    let live=true;
    const timer=setTimeout(()=>{if(live)setError(true);},8000);
    const result=runtime?.searchProviders?.();
    if(!result)setError(true);
    else void result.then(rows=>{if(live){clearTimeout(timer);setProviders(rows);setError(false);}},()=>{if(live)setError(true);});
    return ()=>{live=false;clearTimeout(timer);};
  },[]);
  const title=zh?'联网搜索':'Web search';
  return <Dialog label={title} className="web-options" dismiss={close}>
    <header className="dialog-header"><h2><GlobeIcon size={19}/>{title}</h2><IconButton icon={XIcon} label={zh?'关闭':'Close'} onClick={close}/></header>
    <p>{zh?'让模型在回复这条消息前搜索网页并附来源。实际搜索由当前会话的工具和账户权限决定。':'Ask the model to search the web before replying and cite sources. Availability depends on session tools and account access.'}</p>
    <div className="web-provider">{error||providers?.length===0?(zh?'未获取到搜索服务列表。':'Search providers unavailable.'):
      providers?(zh?'已注册服务 · ':'Registered · ')+providers.join(', '):<i className="media-spinner"/>}</div>
    <button type="button" className="primary" onClick={()=>{choose(!enabled);close();}}>{enabled?(zh?'取消本次联网搜索':'Remove search request'):(zh?'这条消息使用联网搜索':'Use web search for this message')}</button>
    <div className="web-external"><label>{zh?'在浏览器中单独搜索':'Search separately in your browser'}
      <input type="search" value={query} placeholder={zh?'输入搜索词':'Enter keywords'} onChange={event=>setQuery(event.currentTarget.value)}/></label>
      {query.trim() && <a href={'https://www.bing.com/search?q='+encodeURIComponent(query.trim())} target="_blank" rel="noopener noreferrer">Bing <ArrowSquareOutIcon size={14}/></a>}
    </div>
  </Dialog>;
}
