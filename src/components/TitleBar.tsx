import { ArrowSquareOutIcon, BrowserIcon, CaretLeftIcon, CaretRightIcon, ChatsIcon, CodeIcon, FolderSimpleIcon, GearSixIcon, ListIcon, MagnifyingGlassIcon, PlusIcon, QuestionIcon, SidebarSimpleIcon, TerminalWindowIcon } from '@phosphor-icons/react';
import type { DesktopActions } from '../actions';
import type { Mode } from '../session';
import { IconButton, Menu } from './Controls';

type Props = DesktopActions & { visible: boolean; toggle(): void; onMode(mode: Mode): void; back?: () => void; forward?: () => void };
export function TitleBar({ t, route, onMode, visible, toggle, runtime, back, forward, start, search, settings, showHelp, embeddedTarget, inspector }: Props) {
  const { mode, page } = route;
  const zh=inspector.lang.startsWith('zh');
  const localTitle = page === 'localdb-kb' ? t('knowledgeBase') : page === 'localdb-dataset' ? t('datasets') : page === 'localdb-task' ? t('localTasks') : page === 'localdb-mcp' ? t('mcp') : undefined;
  const active=page==='thread' && route.id===runtime?.current?.id ? runtime?.background?.running : 0;
  return <header className="title-bar" aria-label={t('workspace')}>
    <div className="window-nav">
      <Menu className="icon-button app-menu" label={t('menu')} items={() => [
        { label:t('create'), icon:PlusIcon, hint:'Ctrl+N', action:() => start() },
        { label:t('find'), icon:MagnifyingGlassIcon, hint:'Ctrl+K', action:search },
        { label:t('settings'), icon:GearSixIcon, hint:'Ctrl+,', divider:true, action:() => settings() },
        { label:t('help'), icon:QuestionIcon, action:showHelp },
        ...(runtime ? [{label:t('close'), icon:ArrowSquareOutIcon, divider:true, action:runtime.close}] : []),
      ]}><ListIcon size={18}/></Menu>
      <IconButton icon={SidebarSimpleIcon} label={t(visible ? 'hide' : 'show')} onClick={toggle} />
      <IconButton className="history-button" icon={CaretLeftIcon} label={t('back')} disabled={!back} onClick={back} />
      <IconButton className="history-button" icon={CaretRightIcon} label={t('forward')} disabled={!forward} onClick={forward} />
      <div className="modes" role="group" aria-label={t('workspace')}>
        {(['chat', 'code'] as const).map(view => {
          const Symbol = view === 'chat' ? ChatsIcon : CodeIcon;
          return <button key={view} type="button" title={`${t(view)} · Ctrl+Alt+${view === 'chat' ? '←' : '→'}`}
            aria-label={t(view)} aria-pressed={mode === view} data-mode={view} onClick={() => onMode(view)}>
            <Symbol size={17} aria-hidden/>
          </button>;
        })}
      </div>
    </div>
    <div className="window-main">
      {(page === 'thread' || mode === 'code' || !!localTitle) && <span key={route.id ?? page} className="session-title truncate">{page === 'thread' ? runtime?.current?.displayTitle : localTitle ?? t('new')}</span>}
      <span className="spacer"/>
      {runtime && <div className="panel-actions">
        {mode === 'code' && runtime.session && <>
          <IconButton icon={TerminalWindowIcon} label={t('terminal')} onClick={() => embeddedTarget({kind:'terminal'})}/>
          <IconButton icon={BrowserIcon} label={t('browser')} onClick={() => embeddedTarget({kind:'browser'})}/>
          <IconButton icon={FolderSimpleIcon} label={t('files')} onClick={() => inspector.open({tab:'files'})}/>
        </>}
        {(page==='home'||page==='thread') && <button type="button" className="inspect-toggle" aria-label={zh?'会话详情':'Conversation details'}
          aria-pressed={!!inspector.target} title={`${zh?'会话详情':'Conversation details'} · Ctrl+Shift+B`}
          onClick={()=>inspector.target?inspector.close():inspector.open({tab:'activity'})}>
          <SidebarSimpleIcon size={18} style={{transform:'scaleX(-1)'}}/><span>{zh?'详情':'Details'}</span>{!!active && <small>{active}</small>}
        </button>}
        <IconButton label={t('close')} icon={ArrowSquareOutIcon} onClick={runtime.close}/>
      </div>}
    </div>
  </header>;
}
