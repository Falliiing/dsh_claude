import { useMemo, useState } from 'react';
import { ChatCircleIcon, DownloadSimpleIcon, FolderSimpleIcon, MagnifyingGlassIcon, PlusIcon, XIcon } from '@phosphor-icons/react';
import type { Runtime, Session } from '../session';
import type { DesktopActions } from '../actions';
import { artifactsOf } from '../desktop';
import type { Translate } from '../locale';
import { Dialog, IconButton } from './Controls';
import { History } from './SessionRow';

type Props = { t: Translate; runtime?: Runtime; close(): void };
export function Search({ t, runtime, close, open }: Props & { open(row: Session): void }) {
  const [query, setQuery] = useState('');
  const rows = runtime?.sessions.filter(row => [row.displayTitle, row.cwd].some(value =>
    value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))) ?? [];
  return <Dialog className="search-dialog" label={t('search')} dismiss={close}>
    <div className="search-field"><MagnifyingGlassIcon size={20}/>
      <input type="search" autoFocus aria-label={t('search')} placeholder={t('searchHint')} value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && rows[0]) open(rows[0]);
        }}/>
      <button onClick={close}>Esc</button>
    </div>
    <div className="search-results">
      {rows.map(row => <button key={row.id} onClick={() => open(row)}><ChatCircleIcon size={17}/>
        <span className="truncate">{row.displayTitle}</span></button>)}
      {!rows.length && <p>{t('none')}</p>}
    </div>
  </Dialog>;
}

export function TextEditor({ t, label, value, save, hint, submit, close, maxLength }: Props & {
  label: string; save: string; hint?: string; maxLength?:number; value: string; submit(value: string): void | Promise<void>;
}) {
  const [text, setText] = useState(value);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  return <Dialog className="instructions-dialog" label={label} dismiss={close}>
    <div className="dialog-header"><h2>{label}</h2><IconButton icon={XIcon} label={t('closeWindow')} onClick={close}/></div>
    {hint && <p className="instructions-location">{hint}</p>}
    <textarea maxLength={maxLength} rows={hint ? 9 : 2} autoFocus className="instructions-editor" aria-label={label} value={text}
      onChange={event => setText(event.target.value)}/>
    {failure && <div className="error" role="alert">{failure}</div>}
    <div className="modal-actions">{maxLength && <small>{text.length} / {maxLength}</small>}<button onClick={close}>{t('cancel')}</button>
      <button className="primary" disabled={busy || (!hint && !text.trim())} onClick={async () => {
        setBusy(true);
        try { await submit(text); close(); } catch (error) { setFailure(error instanceof Error ? error.message : t('failed')); }
        finally { setBusy(false); }
      }}>{busy ? t('loading') : save}</button>
    </div>
  </Dialog>;
}

export function Collection(props: DesktopActions & {addProject(): Promise<void>}) {
  const {t,route,runtime,open,start,search,addProject,settings,library} = props;
  const {page} = route;
  const read = runtime?.readConversation;
  const items = useMemo(()=>page==='artifacts' && read ? artifactsOf(read()) : [],[page,read]);
  if (page === 'home' || page === 'thread') return null;
  return <main className="collection"><section>
    <header><h1>{t((page === 'console' ? 'consoleEnv' : page) as Parameters<Translate>[0])}</h1>
      {page === 'projects' && <button className="soft-button" onClick={addProject}><PlusIcon/>{t('addProject')}</button>}
      {page === 'history' && <IconButton label={t('find')} icon={MagnifyingGlassIcon} onClick={search}/>}
    </header>
    {page === 'projects' && (runtime?.workspaces.length ? runtime.workspaces.map(row =>
      <div key={row.workspaceId}><button className="collection-row" onClick={() => start(row.workspaceId, 'code')}>
        <FolderSimpleIcon size={18}/><span>{row.title || row.path}<small>{row.path}</small></span></button>
        {runtime.sessions.filter(s=>library.rows[s.id]?.project===row.workspaceId).map(s=><button className="collection-row project-link" key={s.id} onClick={()=>open(s)}><ChatCircleIcon/>{s.displayTitle}</button>)}
      </div>) : <p>{t(runtime ? 'noProjects' : 'previewHint')}</p>)}
    {page === 'history' && <History {...props}/>}
    {page === 'artifacts' && <>
      {runtime?.current && <p>{runtime.current.displayTitle}</p>}
      {!items.length && <p>{t('noArtifacts')}</p>}
      {items.map((item,i) => <details key={item.id}><summary>{item.kind} · {item.title}</summary>
        <pre>{item.text}</pre><a download={`artifact-${i+1}.${item.kind}`} href={'data:text/plain;charset=utf-8,' + encodeURIComponent(item.text)}><DownloadSimpleIcon/>{t('download')}</a>
      </details>)}
    </>}
    {page === 'help' && <><h2>{t('workspace')}</h2><p>{t('chatHelp')}</p><p>{t('codeHelp')}</p><h2>{t('shortcut')}</h2>
      <p>{t('shortcutHelp')}</p><button className="soft-button" onClick={() => settings('desktop')}>{t('settings')}</button></>}
  </section></main>;
}
