import { useState } from 'react';
import { ArchiveBoxIcon, CaretDownIcon, CaretRightIcon, ClockIcon, GearSixIcon, GlobeIcon, MagnifyingGlassIcon, PlugsIcon, PlusIcon, QuestionIcon, ShapesIcon, SignOutIcon, SparkleIcon, UserIcon } from '@phosphor-icons/react';
import type { DesktopActions } from '../actions';
import { Menu } from './Controls';
import { SessionRow } from './SessionRow';

export function Sidebar(props: DesktopActions) {
  const { t, title, runtime, route, prefs, search, settings, start, go, logout, showHelp, library } = props;
  const [folded,setFolded] = useState<string[]>([]);
  const [limits,setLimits] = useState<Record<string,number>>({});
  const [expanded, setExpanded] = useState(true);
  const {mode, page} = route;
  const account = runtime?.account;
  const rows = runtime?.sessions ?? [];
  const menu = [
    {label:t('settings'), icon:GearSixIcon, hint:'Ctrl+,', action:() => settings()},
    {label:t('language'), icon:GlobeIcon, action:props.chooseLanguage},
    {label:t('setup'), icon:GlobeIcon, action:() => settings('code')},
    {label:t('help'), icon:QuestionIcon, hint:'›', action:showHelp},
    ...(account?.signedIn && account.signOut ? [{label:t('signOut'), icon:SignOutIcon, divider:true, action:logout}]
      : [{label:t(account?.signIn ? 'signIn' : 'account'), icon:UserIcon, divider:true, action:account?.signIn ?? (() => settings('account'))}]),
  ];
  return <aside className="sidebar">
    <nav className="sidebar-scroll" aria-label={t('workspace')}>
      <button type="button" className="nav-item" aria-current={page === 'home' ? 'page' : undefined} onClick={() => start()}>
        <PlusIcon size={17}/>{t(mode === 'code' ? 'new' : 'create')}
      </button>
      <button type="button" className="nav-item search-link" onClick={search}><MagnifyingGlassIcon size={17}/>{t('find')}<small>Ctrl+K</small></button>
      <button className="nav-item" aria-current={page === 'projects' ? 'page' : undefined} onClick={() => go({mode,page:'projects'})}><ArchiveBoxIcon size={17}/>{t('projects')}</button>
      <button className="nav-item" aria-current={page === 'artifacts' ? 'page' : undefined} onClick={() => go({mode,page:'artifacts'})}><ShapesIcon size={17}/>{t('artifacts')}</button>
      <button className="nav-item" aria-current={page === 'plugins' ? 'page' : undefined} onClick={() => go({mode,page:'plugins'})}><PlugsIcon size={17}/>{t('plugins')}</button>
      <button className="nav-item" aria-current={page === 'skills' ? 'page' : undefined} onClick={() => go({mode,page:'skills'})}><SparkleIcon size={17}/>{t('skills')}</button>
      {mode === 'code' && <>
        <button className="nav-item" aria-current={page === 'schedules' ? 'page' : undefined} onClick={() => go({mode,page:'schedules'})}><ClockIcon size={17}/>{t('schedules')}</button>
        <button className="nav-item" onClick={() => settings('code')}><GearSixIcon size={17}/>{t('setup')}</button>
      </>}
      {prefs.recents && <section className="recents" aria-label={t('recents')}>
        <button className="recents-head" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t('recents')}{expanded ? <CaretDownIcon size={11}/> : <CaretRightIcon size={11}/>}</button>
        {expanded && <>
          {[...library.organized].map(([group,items])=>{
            const limit=Object.prototype.hasOwnProperty.call(limits,group)?limits[group]:24;
            const current=route.id && items.slice(limit).find(item=>item.session.id===route.id);
            const shown=items.slice(0,limit);
            if(current) shown.push(current);
            return <div key={group} className="session-group">
            {group && <button className="recents-head group-name" aria-expanded={!folded.includes(group)}
              onClick={()=>setFolded(folded.includes(group) ? folded.filter(g=>g!==group) : [...folded,group])}><span className="truncate">{group}</span>{folded.includes(group)?<CaretRightIcon/>:<CaretDownIcon/>}</button>}
            {!folded.includes(group) && shown.map(({session,depth})=><SessionRow key={session.id} {...props} row={session} depth={depth}/>)}
            {!folded.includes(group) && items.length>shown.length && <button className="nav-item history-link" type="button"
              onClick={()=>setLimits(previous=>({...previous,[group]:limit+24}))}>{t('longer')} ({items.length-shown.length})</button>}
          </div>;})}
        </>}
      </section>}
      <button className="nav-item history-link" aria-current={page === 'history' ? 'page' : undefined} onClick={() => go({mode,page:'history'})}>{t(prefs.recents ? 'all' : 'history')}</button>
      {prefs.recents && expanded && !rows.length && <p className="sessions-empty">{t('noHistory')}</p>}
    </nav>
    <footer className="account-bar"><Menu className="account" label={t('accountMenu')} heading={title} items={menu}>
      <span className="avatar">{Array.from(title)[0]?.toLocaleUpperCase()}</span><span className="truncate">{title}</span><span className="spacer"/><CaretDownIcon size={12}/>
    </Menu></footer>
  </aside>;
}
