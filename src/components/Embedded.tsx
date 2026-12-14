import {useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ArrowClockwiseIcon,ArrowLeftIcon,ArrowRightIcon,ArrowSquareOutIcon,GlobeIcon,PlusIcon,TerminalWindowIcon,TrashIcon,XIcon} from '@phosphor-icons/react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import terminalStyles from '@xterm/xterm/css/xterm.css?inline';
import {connectionLine} from '../connection';
import {attachGuest,browserURL,frameRenderer,type EmbeddedTarget,type EmbeddedService,type TerminalSeat,type PreparedTerminal,type GuestHandle,type BrowserReading} from '../embedded';
import {IconButton} from './Controls';

const en={browser:'Browser',terminal:'Terminal',hide:'Hide terminal',close:'Close browser',go:'Go',back:'Back',forward:'Forward',reload:'Reload',external:'Open in system browser',address:'Web address',
  prompt:'Enter a website or local preview address.',badAddress:'Enter an HTTP or HTTPS address without credentials, outside the DSH application.',
  failed:'Page unavailable. Retry or open the address in your browser.',frame:'Some sites block embedded pages. Use the external browser if the frame is empty.',unknown:'The page navigated. Reload to return to the entered address.',
  missing:'Open a DSH conversation to use this tool.',unavailable:'Terminal unavailable in this conversation.',opening:'Opening terminal…',fresh:'New terminal',end:'End terminal',confirm:'Stop the shell and its running processes?',cancel:'Cancel',
  agent:'Agent terminal · read only',take:'Take control',readOnly:'Read only',ended:'Process exited',retry:'Reconnect',failure:'Unable to attach to the terminal.',
  timedOut:'The terminal did not become ready. Open the connection menu to try again.',refused:'The selected terminal is unavailable. The connection command was not sent.',
  loading:'Loading…',lost:'Connection interrupted. Reconnect to view the latest screen.',warning:'Closing the panel keeps the process running.',screen:'Interactive terminal',blocked:'Unable to start the terminal screen.'};
const cn:typeof en={browser:'浏览器',terminal:'终端',hide:'收起终端',close:'关闭浏览器',go:'前往',back:'后退',forward:'前进',reload:'重新加载',external:'在系统浏览器中打开',address:'网址',prompt:'输入网站或本地预览地址。',badAddress:'请输入 HTTP 或 HTTPS 地址，不要包含登录信息或当前 DSH 应用地址。',
  failed:'页面无法加载。请重试或在系统浏览器中打开。',frame:'部分网站不允许嵌入。页面空白时可在系统浏览器中打开。',unknown:'页面已跳转，重新加载可返回输入的地址。',missing:'请先打开一个 DSH 会话。',unavailable:'此会话暂时无法使用终端。',opening:'正在打开终端…',fresh:'新建终端',end:'结束终端',confirm:'结束终端和正在运行的进程？',cancel:'取消',agent:'智能体终端 · 只读',take:'接管输入',readOnly:'只读',ended:'进程已退出',retry:'重新连接',failure:'无法连接到终端。',timedOut:'终端未能及时就绪，请从连接菜单重新发起。',refused:'无法确认新终端的归属，未发送连接命令。',loading:'加载中…',lost:'终端连接已中断，重新连接可查看当前画面。',warning:'收起面板后，进程继续运行。',screen:'交互式终端',blocked:'终端界面启动失败。'};
type Labels=typeof en;
type Props={service?:EmbeddedService;target:EmbeddedTarget;lang?:string;active?:boolean;onClose():void};

export function Embedded({service,target,active=true,lang='en',onClose}:Props){
  const labels=lang.startsWith('zh')?cn:en;
  const title=target.kind==='browser'?labels.browser:labels.terminal;
  return <section className="embedded-panel" data-kind={target.kind} aria-label={title} hidden={!active}
    onKeyDown={event=>event.stopPropagation()} onContextMenu={event=>event.stopPropagation()} onPaste={event=>event.stopPropagation()}>
    {!service || !service.sessionId ? <><header><strong>{title}</strong><span className="spacer"/><IconButton icon={XIcon} label={target.kind==='browser'?labels.close:labels.hide} onClick={onClose}/></header><p className="embedded-note">{labels.missing}</p></>:
      target.kind==='browser'?<Browser key={service.sessionId+':'+(target.url??'')} service={service} initial={target.url} labels={labels} close={onClose} active={active}/>:
      <TerminalPane key={service.sessionId+':'+(target.terminalId??'')} target={target} service={service} labels={labels} active={active} close={onClose}/>}
  </section>;
}
type Common={service:EmbeddedService;labels:Labels;active:boolean;close():void};
function TerminalPane({target,service,labels,active,close}:Common & {target:Extract<EmbeddedTarget,{kind:'terminal'}>}) {
  const {destination,terminalId}=target;
  const [seat,setSeat]=useState<TerminalSeat>();
  const [preparing,setPreparing]=useState(!!destination);
  const [failure,setFailure]=useState<'unavailable'|'timedOut'|'refused'>();
  const [confirm,setConfirm]=useState(false);
  useEffect(()=>{
    if(!active)return;
    setSeat(undefined);setFailure(undefined);setConfirm(false);setPreparing(!!destination);
    if(!service.terminalAvailable || (destination && terminalId)){setFailure('unavailable');return;}
    const controller=new AbortController();
    const {signal}=controller;
    const timer=setTimeout(()=>{setFailure('timedOut');controller.abort();},16000);
    let unsubscribe:(()=>void)|undefined;
    function release(){clearTimeout(timer);unsubscribe?.();unsubscribe=undefined;}
    function open(prepared:PreparedTerminal){
      const {seat,launch}=prepared;
      setSeat(seat);
      function inspect(){
        if(signal.aborted)return;
        const state=seat.model.state.getSnapshot();
        try {
          if(['failed','closed','closing','disconnected'].includes(state.phase))throw Error();
          if(launch()){release();setPreparing(false);}
        } catch {release();controller.abort();setFailure('refused');}
      }
      unsubscribe=seat.model.state.subscribe(inspect);inspect();
    }
    if(destination)void service.prepare(destination,connectionLine,signal).then(value=>{if(!signal.aborted)open(value);},()=>{if(!signal.aborted)setFailure('refused');release();});
    else {
      clearTimeout(timer);
      try{setSeat(service.terminal(terminalId));}catch{setFailure('unavailable');}
    }
    return ()=>{controller.abort();release();};
  },[active,service,terminalId,destination]);
  const fresh=()=>{try{setFailure(undefined);setConfirm(false);setSeat(service.terminal(undefined,true));}catch{setFailure('unavailable');}};
  return <>
    <header><TerminalWindowIcon size={17}/><strong>{labels.terminal}</strong><span className="spacer"/>
      {active && seat && <IconButton size={15} icon={PlusIcon} label={labels.fresh} onClick={fresh} disabled={preparing && !failure}/>}
      {seat?.owned && <IconButton icon={TrashIcon} size={15} label={labels.end} onClick={()=>setConfirm(true)}/>}
      <IconButton icon={XIcon} label={labels.hide} title={labels.warning} onClick={close}/>
    </header>
    {confirm && seat && <div className="embedded-bar" role="alert"><span>{labels.confirm}</span><button onClick={()=>setConfirm(false)}>{labels.cancel}</button><button className="error" onClick={()=>{seat.terminate();close();}}>{labels.end}</button></div>}
    {failure && <p className="embedded-note error" role="alert">{labels[failure]}</p>}
    {!seat && !failure && <p className="embedded-note" role="status"><i className="media-spinner"/>{labels.opening}</p>}
    {seat && active && <TerminalScreen key={seat.model.id} seat={seat} labels={labels} service={service}/>}
  </>;
}
function TerminalScreen({seat,labels,service}:{seat:TerminalSeat;labels:Labels;service:EmbeddedService}) {
  const {model}=seat;
  const pane=useRef<HTMLDivElement>(null);
  const [failed,setFailed]=useState(false);
  const [take,setTake]=useState(false);
  const subscribe=useCallback((listener:()=>void)=>model.state.subscribe(listener),[model]);
  const state=useSyncExternalStore(subscribe,()=>model.state.getSnapshot());
  const info=state.info;
  const agent=info?.control==='agent' && !take;
  const allowed=useRef(false);allowed.current=!!state.writable && !agent;
  const screen=useRef<Terminal|undefined>(undefined);
  const refit=useRef<(()=>void)|undefined>(undefined);
  useLayoutEffect(()=>{
    const node=pane.current;if(!node)return;
    const life=new AbortController();
    const terminal=new Terminal({fontFamily:'Cascadia Mono, Consolas, monospace',fontSize:13,minimumContrastRatio:4.5,scrollback:1000,
      cursorBlink:!matchMedia('(prefers-reduced-motion:reduce)').matches,disableStdin:true,theme:{background:'#1c1c1b',foreground:'#f5f4ef',cursor:'#f5f4ef',selectionBackground:'#6c819f88'}});
    const fit=new FitAddon();
    let detach:(()=>void)|undefined,off:(()=>void)|undefined;
    const renderer=frameRenderer(model,terminal);
    let gesture=-Infinity;
    const mark=()=>{gesture=performance.now();};
    function measure(){
      const current=model.state.getSnapshot();
      if(!node?.clientWidth || !node.clientHeight || !current.info || !current.writable || !allowed.current || !service.current())return;
      const proposed=fit.proposeDimensions();if(!proposed)return;
      const cols=Math.min(proposed.cols,current.environment?.maxCols??500),rows=Math.min(proposed.rows,current.environment?.maxRows??200);
      if(!Number.isFinite(cols)||!Number.isFinite(rows)||cols<2||rows<1)return;
      if(terminal.cols!==cols || terminal.rows!==rows){terminal.resize(cols,rows);model.resize(cols,rows);}
    }
    const ro=new ResizeObserver(measure);
    const cleanup=()=>{life.abort();ro.disconnect();off?.();renderer.dispose();detach?.();terminal.dispose();screen.current=undefined;refit.current=undefined;};
    try {
      terminal.loadAddon(fit);terminal.open(node);screen.current=terminal;refit.current=measure;
      const listen={capture:true,passive:true,signal:life.signal};
      for(const key of ['keydown','beforeinput','paste','compositionend','touchstart','mousedown'])node.addEventListener(key,mark,listen);
      terminal.onData(data=>{if(allowed.current && service.current())model.write(data,performance.now()-gesture<250 && data!=='\x1b[I' && data!=='\x1b[O');});
      detach=model.mount();
      const paint=()=>renderer.paint(model.state.getSnapshot());
      off=model.state.subscribe(paint);paint();ro.observe(node);
    }catch{cleanup();setFailed(true);return;}
    return cleanup;
  },[model,service]);
  useLayoutEffect(()=>{
    const terminal=screen.current;
    if(!terminal)return;
    terminal.options.disableStdin=!allowed.current;
    terminal.textarea?.setAttribute('aria-label',labels.screen);
    if(allowed.current){terminal.focus();refit.current?.();}
  },[state.writable,agent,labels,model]);
  const ended=state.phase==='closed'||info?.state==='exited';
  const lost=state.phase==='disconnected'||state.phase==='failed';
  const status=failed?labels.blocked:ended?labels.ended:lost?state.error||labels.lost:agent?labels.agent:state.phase!=='connected'?labels.opening:!state.writable?labels.readOnly:'';
  return <>
    <style>{`@scope (.embedded-terminal) {${terminalStyles}}`}</style>
    {status && <div className="embedded-bar" role="status"><span>{status}</span>
      {!ended && !failed && (lost||agent||!state.writable && state.phase==='connected') && <button onClick={()=>{
        if(!service.current())return;
        if(agent)setTake(true);
        if(info)model.connect();else void model.refresh().catch(()=>setFailed(true));
      }}>{agent?labels.take:labels.retry}</button>}
    </div>}
    <div className="embedded-terminal" ref={pane}/>
    <footer><span className="truncate" title={info?.cwd}>{info?.cwd}</span><span className="spacer"/><span>{info?.shell?.name || state.title}</span></footer>
  </>;
}

function Browser({service,initial,active,labels,close}:Common & {initial?:string}) {
  const [input,setInput]=useState(initial??'');
  const [url,setURL]=useState(()=>initial?browserURL(initial):undefined);
  const [revision,setRevision]=useState(0);
  const [reading,setReading]=useState<BrowserReading>();
  const [invalid,setInvalid]=useState(!!initial&&!url);
  const [failed,setFailed]=useState(false);
  const [unknown,setUnknown]=useState(false);
  const [loading,setLoading]=useState(!!url);
  const frame=useRef<HTMLDivElement>(null);
  const guest=useRef<GuestHandle|undefined>(undefined);
  const started=useRef(false);
  const remote=!!service.desktop;
  const address=reading?.url ?? url;
  useEffect(()=>{
    if(!active||!url||!frame.current)return;
    started.current=false;setLoading(true);setFailed(false);setUnknown(false);
    if(!remote)return;
    try{
      const handler=attachGuest(service,frame.current,url,next=>{
        setReading(next);setInput(next.url);setLoading(next.loading);setFailed(false);
      },()=>{guest.current=undefined;setLoading(false);setFailed(true);});
      guest.current=handler;
      return ()=>{handler.dispose();guest.current=undefined;};
    }catch{setLoading(false);setFailed(true);}
  },[url,active,service,remote,revision]);
  useEffect(()=>{
    if(!loading||!active)return;
    const timeout=setTimeout(()=>{guest.current?.dispose();guest.current=undefined;setFailed(true);setLoading(false);},30000);
    return ()=>clearTimeout(timeout);
  },[active,loading,url,revision]);
  function navigate(raw:string){
    const next=browserURL(raw);setInvalid(!next);if(!next)return;
    setInput(next);setFailed(false);setUnknown(false);setLoading(true);
    if(guest.current && remote)guest.current.go(next);
    else {setReading(undefined);setURL(next);setRevision(value=>value+1);}
  }
  return <>
    <header><GlobeIcon size={17}/><strong>{labels.browser}</strong><span className="truncate">{reading?.title}</span><span className="spacer"/>
      {address&&!unknown && <a className="icon-button" aria-label={labels.external} title={labels.external} href={address} target="_blank" rel="noopener noreferrer"><ArrowSquareOutIcon size={16}/></a>}
      <IconButton icon={XIcon} label={labels.close} onClick={close}/>
    </header>
    <form className="embedded-address" onSubmit={e=>{e.preventDefault();navigate(input);}}>
      {remote && <><IconButton icon={ArrowLeftIcon} size={15} label={labels.back} disabled={!reading?.back||failed} onClick={()=>guest.current?.command('goBack')}/>
        <IconButton icon={ArrowRightIcon} size={15} label={labels.forward} disabled={!reading?.next||failed} onClick={()=>guest.current?.command('goForward')}/></>}
      <IconButton icon={ArrowClockwiseIcon} size={15} label={labels.reload} disabled={!address} onClick={()=>{if(guest.current && !failed)guest.current.command('reload');else if(address)navigate(address);}}/>
      <input type="text" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} aria-label={labels.address} aria-invalid={invalid} placeholder="https://" value={input} onChange={e=>{setInput(e.target.value);setInvalid(false);}}/>
      <button type="submit" disabled={!input.trim()}>{labels.go}</button>
    </form>
    {invalid && <p className="embedded-note error" role="alert">{labels.badAddress}</p>}
    {failed && <p className="embedded-note error" role="alert">{labels.failed}</p>}
    {loading && <div className="embedded-loading" role="status" aria-label={labels.loading}><i/></div>}
    {!url && !invalid && <p className="embedded-note">{labels.prompt}</p>}
    <div ref={frame} className="embedded-page">
      {!remote && active && url && !failed && <iframe key={revision} title={labels.browser} src={url} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" onLoad={()=>{
        if(started.current)setUnknown(true);started.current=true;setLoading(false);
      }} onError={()=>{setLoading(false);setFailed(true);}}/>}
    </div>
    {!remote && url && <footer>{unknown?labels.unknown:labels.frame}</footer>}
  </>;
}
