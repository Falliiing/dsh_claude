import {useState, type FormEvent} from 'react';
import {CaretDownIcon, CheckIcon, CopyIcon, DesktopIcon, DownloadSimpleIcon, LaptopIcon, TerminalWindowIcon, XIcon} from '@phosphor-icons/react';
import {connectionLine, desktopFile, validDestination, type Destination} from '../connection';
import type {Translate} from '../locale';
import {Dialog, IconButton, Menu} from './Controls';

export function ComputerMenu({t,path,disabled,onTerminal,onConnect}:{t:Translate;path?:string;disabled:boolean;onTerminal():void;onConnect(target:Destination):void}) {
  const [mode,setMode]=useState<'local'|'ssh'|'rdp'>();
  const [host,setHost]=useState('');
  const [user,setUser]=useState('');
  const [port,setPort]=useState('22');
  const [notice,setNotice]=useState('');
  const [copied,setCopied]=useState(false);
  function close() { setMode(undefined);setNotice('');setCopied(false); }
  function open(kind:'local'|'ssh'|'rdp') {
    setMode(kind);setHost('');setUser('');setPort(kind==='rdp'?'3389':'22');setNotice('');setCopied(false);
  }
  const rdp=mode==='rdp';
  const target:Destination={kind:rdp?'rdp':'ssh',host:host.trim().replace(/^\[([a-f\d:]+)\]$/i,'$1'),user:rdp?undefined:user.trim(),port:Number(port)};
  const valid=/^\d{1,5}$/.test(port) && validDestination(target);
  const label=mode==='local'?t('localMachine'):rdp?t('remoteDesktop'):'SSH';
  return <>
    <Menu className="machine-trigger" label={t('localMachine')} disabled={disabled} title={path || t('localMachine')} heading={t('computer')}
      items={[
        {label:t('localMachine'),icon:LaptopIcon,action:()=>open('local'),checked:true},
        {label:'SSH',icon:TerminalWindowIcon,hint:'22',accessibleName:'SSH',action:()=>open('ssh')},
        {label:t('remoteDesktop'),icon:DesktopIcon,hint:'3389',accessibleName:`${t('remoteDesktop')} 3389`,action:()=>open('rdp')},
      ]}>
      <LaptopIcon size={15}/><span className="truncate">{t('localMachine')}</span><CaretDownIcon size={11}/>
    </Menu>
    {mode && <Dialog className="machine-dialog" label={label} dismiss={close}>
      <header className="dialog-header"><h2>{label}</h2><IconButton label={t('closeWindow')} icon={XIcon} onClick={close}/></header>
      {mode==='local' ? <>
        <p>{t('localDirectory')}</p><code className="machine-line">{path || t('selectWorkspace')}</code>
        <div className="modal-actions"><button type="button" onClick={close}>{t('closeWindow')}</button>
          <button type="button" className="primary" onClick={()=>{onTerminal();close();}}>{t('terminal')}</button></div>
      </> : <form onSubmit={(event:FormEvent)=>{event.preventDefault();if(valid){onConnect(target);close();}}} onChange={()=>{setCopied(false);setNotice('');}}>
        <p>{t(rdp?'rdpInfo':'sshInfo')}</p>
        <div className="machine-fields"><label>{t('hostAddress')}<input aria-label={t('hostAddress')} autoFocus value={host} autoComplete="off" spellCheck={false} maxLength={255} placeholder="host.example.com" onChange={e=>setHost(e.target.value)}/></label>
          <label>{t('port')}<input aria-label={t('port')} inputMode="numeric" autoComplete="off" value={port} maxLength={5} onChange={e=>setPort(e.target.value)}/></label></div>
        {!rdp && <label>{t('username')}<input aria-label={t('username')} value={user} maxLength={64} autoComplete="off" placeholder={t('optional')} onChange={e=>setUser(e.target.value)}/></label>}
        {host && !valid && <p className="error" role="alert">{t('badAddress')}</p>}
        {valid && <code className="machine-line">{connectionLine(target)}</code>}
        <p className="machine-help">{t('localTools')}</p>
        <div className="modal-actions">
          {rdp && valid && <a className="soft-button" download="Remote Desktop.rdp" href={'data:application/x-rdp;charset=utf-8,'+encodeURIComponent(desktopFile(target))}><DownloadSimpleIcon size={15}/> .rdp</a>}
          <button type="button" disabled={!valid} onClick={async()=>{try{await navigator.clipboard.writeText(connectionLine(target));setCopied(true);} catch {setNotice(t('failed'));}}}>
            {copied?<CheckIcon/>:<CopyIcon/>}{t(copied?'copied':'copy')}</button>
          <span className="spacer"/><button type="button" onClick={close}>{t('cancel')}</button>
          <button className="primary" type="submit" disabled={!valid}>{t('connect')}</button>
        </div>
      </form>}
      {notice && <p className="error" role="alert">{notice}</p>}
    </Dialog>}
  </>;
}
