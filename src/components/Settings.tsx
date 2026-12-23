import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BellIcon, ChartPieIcon, CodeIcon, CpuIcon, DesktopIcon, LockKeyIcon, MagnifyingGlassIcon,
  PaletteIcon, PlugsIcon, SparkleIcon, UserIcon, UserCircleIcon, WrenchIcon, XIcon, type Icon,
} from '@phosphor-icons/react';
import type { DesktopActions } from '../actions';
import { defaults, validatePrefs, type Section, type UpdatePrefs } from '../desktop';
import type { Key } from '../locale';
import { Dialog, IconButton, Picker } from './Controls';
import { TextEditor } from './Overlays';
import { elapsed } from './Usage';
import { languages } from '../languages';
import { legacyWorkflow, type Selection } from '../session';
import { ModelSettings } from './ModelSettings';
import { version } from '../../package.json';

type Props = DesktopActions & { tab: Section; setTab(id: Section): void; set: UpdatePrefs; close(): void;
  selection?:Selection; sending:boolean; stageModel(selection:Selection):void };
type Group = [Section, Icon, Key[]];
const groups: Group[][] = [
  [['account',UserIcon,['alias','signIn','signOut']],['usage',ChartPieIcon,['tokens','turns','steps','usageBar']]],
  [['appearance',PaletteIcon,['theme','language','font','fontFamily','heiti','nationalPark','yasong','codeTheme','motion','compact']],['personal',UserCircleIcon,['personalInstructions','memory','style']],
   ['modelSettings',CpuIcon,['model','addModel','effort']],
   ['notifications',BellIcon,['notify']],['privacy',LockKeyIcon,['remember','showRecents','reset']]],
  [['plugins',PlugsIcon,['managePlugins']],['skills',SparkleIcon,['skills','skillsHint']],['code',CodeIcon,['yourSetup','branch','transcript','dynamic','workflowPrompt','preset','normal','verbose','thinking','focus','style','codeTheme','localConfig']]],
  [['desktop',DesktopIcon,['startup','defaultMode','enter','shortcut','chat']],['developer',WrenchIcon,['localConfig','showTools','modelHints','release']]],
];
function Row({label, hint, local, children}: {label: string; hint?: string; local?: string; children: ReactNode}) {
  return <div className="pref-row"><div className="pref-label"><div>{label}{local && <small>{local}</small>}</div>{hint && <p>{hint}</p>}</div>
    <div className="pref-control">{children}</div></div>;
}
function Switch({label, value, change}: {label:string; value:boolean; change(next:boolean):void}) {
  return <button type="button" className="switch" role="switch" aria-label={label} aria-checked={value} onClick={() => change(!value)}><span/></button>;
}
function Select({label,value,choices,change}: {label:string; value:string; choices:[string,string][]; change(next:string):void}) {
  return <div className="pref-select"><Picker aria-label={label} value={value} onChange={e => change(e.target.value)}>
    {choices.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
  </Picker></div>;
}

export function Settings({t,tab,setTab,prefs:p,set,close,runtime:r,inspector,route,title,logout,toolPage,chooseLanguage,selection,sending,stageModel}: Props) {
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<'instructions'|'workflow'|'config'|'reset'|null>(null);
  const [notice, setNotice] = useState('');
  const [prefix, setPrefix] = useState(p.prefix);
  const scroller = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = groups.map(group => group.filter(([name,,fields]) =>
    [name,...fields].some(k => `${k} ${t(k)}`.toLowerCase().includes(needle)) || (name === 'code' && 'settings.json'.includes(needle))
      || (name==='modelSettings' && 'api key 服务商 提供商 接口地址 密钥 endpoint provider'.includes(needle))));
  const ids = matches.flat().map(([id]) => id);
  const current = ids.includes(tab) ? tab : ids[0];
  const jump = (to:Section) => { setQuery(''); setNotice(''); setTab(to); };
  useEffect(() => {
    scroller.current?.scrollTo(0,0);
    const nav=scroller.current?.parentElement?.querySelector('.settings-nav');
    if (nav && nav.scrollWidth>nav.clientWidth) nav.querySelector('[aria-current=page]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }, [current]);
  useEffect(() => setPrefix(p.prefix), [p.prefix]);
  const toggler = (label:Key, field:'autoMemory'|'workflows'|'enter'|'reduceMotion'|'recents'|'remember'|'startup'|'showUsage'|'showTools'|'modelHints'|'compact', hint?:Key, local = false) =>
    <Row label={t(label)} hint={hint && t(hint)} local={local ? t('local') : undefined}>
      <Switch label={t(label)} value={p[field]} change={value => set({[field]:value})}/></Row>;
  const options = (keys:Key[]):[string,string][] => keys.map(k => [k,t(k)]);
  const personal = <>
    <Row label={t('personalInstructions')} hint={t('instructionsHint')} local={t('local')}>
      <button className="soft-button" aria-label={`${t('editValue')} ${t('personalInstructions')}`} onClick={() => setEditor('instructions')}>{t('editValue')}</button>
    </Row>
    {toggler('memory','autoMemory','memoryHint',true)}
    <Row label={t('style')} hint={t('styleHint')}><Select label={t('style')} choices={options(['default','concise','explanatory','learning'])} value={p.output} change={output => set({output})}/></Row>
  </>;
  const config = <Row label="settings.json" local={t('local')} hint={t('jsonHint')}>
    <button className="soft-button" aria-label={`${t('editValue')} settings.json`} onClick={() => setEditor('config')}>{t('editValue')}</button>
  </Row>;
  const stats = route.page==='thread' && route.id===r?.current?.id ? r?.usage : undefined;
  const cn = inspector.lang.startsWith('zh');
  async function notifications(value: boolean) {
    setNotice('');
    if (!value) { set({notify:false}); return; }
    try {
      if (typeof Notification === 'undefined' || (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted')) {
        setNotice(t('unavailable')); return;
      }
      set({notify:true});
    } catch { setNotice(t('unavailable')); }
  }
  function panel() {
    switch (current) {
      case 'account': return <>
        <Row label={title} hint={t('loginHelp')}>
          {r?.account.signedIn && r.account.signOut ? <button className="soft-button" onClick={logout}>{t('signOut')}</button>
            : r?.account.signIn ? <button className="soft-button" onClick={r.account.signIn}>{t('signIn')}</button> : <span>{t(r ? 'guest' : 'offlineLabel')}</span>}
        </Row>
        <Row label={t('alias')} local={t('local')}><input aria-label={t('alias')} className="pref-input" maxLength={64} value={p.alias} placeholder={r?.account.name || t('guest')} onChange={e => set({alias:e.target.value})}/></Row>
        <Row label={t('language')}><button className="soft-button" onClick={chooseLanguage}>{t('chooseLanguage')}</button></Row>
      </>;
      case 'usage': return <>
        {stats && (stats.turnCount!==undefined || stats.outputTokens!==undefined || stats.steps!==undefined) ? <>
          <Row label={t('activeSession')}><span>{r?.current?.displayTitle}</span></Row>
          {([['turns','turnCount',stats.turnCount],['steps','steps',stats.steps],['tokens','outputTokens',stats.outputTokens],
            ['modelTime','llmMs',elapsed(stats.llmMs,cn)],['toolTime','toolMs',elapsed(stats.toolMs,cn)]] as const).map(([name,key,v]) =>
            <Row key={name} label={t(name)+(stats.loadedOnly?.includes(key) ? (cn?'（已加载）':' (loaded)') : '')}><span>{v ?? '—'}</span></Row>)}
        </> : <p className="pref-note">{t('noStats')}</p>}
        {toggler('usageBar','showUsage')}
      </>;
      case 'appearance': return <>
        <Row label={t('theme')}><Select label={t('theme')} choices={options(['light','dark','system'])} value={p.theme} change={theme => set({theme})}/></Row>
        <Row label={t('language')}><Select label={t('language')} choices={[["auto",t('auto')],...languages.map((lang):[string,string]=>[lang.id,lang.native])]} value={p.language} change={language => set({language})}/></Row>
        <Row label={t('font')}><Select label={t('font')} choices={['14','16','18','20'].map(n=>[n,n+' px'])} value={p.fontSize} change={fontSize => set({fontSize})}/></Row>
        <Row label={t('fontFamily')} hint={p.fontFamily==='yasong'?t('yasongHint'):p.fontFamily==='national-park'?t('nationalParkHint'):undefined}>
          <Select label={t('fontFamily')} choices={[['system',t('system')],['heiti',t('heiti')],['national-park',t('nationalPark')],['yasong',t('yasong')]]}
            value={p.fontFamily} change={fontFamily=>set({fontFamily})}/>
        </Row>
        <Row label={t('codeTheme')}><Select label={t('codeTheme')} value={p.codeTheme} choices={options(['system','light','dark'])} change={codeTheme=>set({codeTheme})}/></Row>
        {toggler('motion','reduceMotion')}{toggler('compact','compact')}
      </>;
      case 'personal': return personal;
      case 'modelSettings': return <ModelSettings runtime={r} route={route} t={t} zh={cn} selection={selection} sending={sending} stage={stageModel}/>;
      case 'notifications': return <Row label={t('notify')} hint={t('notificationsHint')}><Switch label={t('notify')} value={p.notify} change={notifications}/></Row>;
      case 'privacy': return <>
        {toggler('remember','remember','localHint')}{toggler('showRecents','recents')}
        <Row label={t('reset')}><button className="soft-button" onClick={() => setEditor('reset')}>{t('reset')}</button></Row>
      </>;
      case 'plugins': return <>
        <Row label={t('workspace')} hint={t('pluginHelp')}><button className="soft-button" onClick={() => { close(); toolPage('plugins'); }}>{t('managePlugins')}</button></Row>
      </>;
      case 'skills': return <>
        <Row label={t('skills')} hint={t('skillsHint')}><button className="soft-button" onClick={() => { close(); toolPage('skills'); }}>{t('openSkills')}</button></Row>
      </>;
      case 'code': return <>
        {personal}{config}<h2>{t('codeSetup')}</h2>
        <Row label={t('branch')} hint={t('prefixHint')}><input className="pref-input" title={t('prefixHint')} aria-label={t('branch')} maxLength={48} value={prefix}
          onChange={e => {const value = e.target.value; setPrefix(value); if (/^[\w.-]{0,48}$/.test(value)) {set({prefix:value});setNotice('');} else setNotice(t('prefixError'));}}
          onBlur={() => setPrefix(p.prefix)}/></Row>
        <Row label={t('transcript')} hint={t('transcriptHint')}>
          <div className="segmented" role="group" aria-label={t('transcript')} title={t('transcriptHelp')}>
            {(['normal','focus','thinking','verbose'] as const).map(value => <button key={value} type="button" aria-pressed={p.transcript===value} onClick={() => set({transcript:value})}>{t(value)}</button>)}
          </div>
        </Row>
        <Row label={t('codeTheme')} hint={t('codeThemeHint')}><button className="soft-button" onClick={() => jump('appearance')}>{t('openAppearance')}</button></Row>
        {toggler('dynamic','workflows','dynamicHint',true)}
        <Row label={t('workflowPrompt')} hint={t('workflowPromptHint')} local={t('local')}>
          <button className="soft-button" aria-label={`${t('editValue')} ${t('workflowPrompt')}`} onClick={() => setEditor('workflow')}>{t('editValue')}</button>
        </Row>
        <Row label={t('presets')} hint={t('agentHelp')}><Select label={t('preset')} choices={[['',t('default')],...(r?.presets ?? []).map((preset):[string,string]=>[preset.id,typeof preset.name==='string' ? preset.name : preset.id])]} value={p.preset} change={preset=>set({preset})}/></Row>
        {toggler('modelHints','modelHints')}{toggler('showTools','showTools')}
      </>;
      case 'desktop': return <>
        {toggler('startup','startup')}<Row label={t('defaultMode')}><Select label={t('defaultMode')} value={p.defaultMode} choices={options(['chat','code'])} change={defaultMode=>set({defaultMode})}/></Row>
        {toggler('enter','enter')}
        <h2>{t('shortcut')}</h2><p className="pref-note">{t('shortcutHelp')}</p>
        {r && <button className="soft-button" onClick={r.close}>{t('close')}</button>}
      </>;
      case 'developer': return <>{config}<Row label={t('hostName')}><span>{t(r ? 'workspace' : 'offlineLabel')}</span></Row>
        {r?.current && <Row label={t('environment')}><span>{r.current.cwd}</span></Row>}
        {toggler('showTools','showTools')}{toggler('modelHints','modelHints')}<Row label={t('release')}><span>{version}</span></Row>
      </>;
      default: return <p className="pref-note">{t('noSettings')}</p>;
    }
  }
  return <Dialog className="settings-dialog" label={t('settings')} dismiss={close}>
    <div className="settings-top"><h1>{t('settings')}</h1><IconButton icon={XIcon} label={t('closeWindow')} onClick={close}/></div>
    <div className="settings-body">
      <nav className="settings-nav" aria-label={t('settings')}>
        <label className="settings-search"><MagnifyingGlassIcon size={16}/><input type="search" placeholder={t('find')} aria-label={t('settingsSearch')} value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {if (e.key === 'Enter' && current && !e.nativeEvent.isComposing) jump(current);}}/></label>
        {matches.map((group,i) => group.length > 0 && <div className="settings-group" key={i}>{group.map(([id,Symbol]) =>
          <button type="button" key={id} aria-current={current===id?'page':undefined} onClick={() => jump(id)}><Symbol size={17}/>{t(id)}</button>)}</div>)}
      </nav>
      <div className="settings-pane" key={current} ref={scroller}>
        {current && <h2>{t(current === 'code' ? 'yourSetup' : current)}</h2>}
        {notice && <p className="error" role="alert">{notice}</p>}
        {panel()}
      </div>
    </div>
    {editor === 'instructions' && <TextEditor label={t('personalInstructions')} t={t} close={()=>setEditor(null)} hint={t('instructionsHint')} save={t('apply')} value={p.instructions} submit={instructions=>set({instructions})}/>}
    {editor === 'workflow' && <TextEditor label={t('workflowPrompt')} t={t} close={()=>setEditor(null)} hint={t('workflowPromptHint')} save={t('apply')} maxLength={8000} value={p.workflowPrompt||legacyWorkflow} submit={workflowPrompt=>set({workflowPrompt:workflowPrompt.trim()===legacyWorkflow?'':workflowPrompt.trim()})}/>}
    {editor === 'config' && <TextEditor label="settings.json" t={t} close={()=>setEditor(null)} hint={t('jsonHint')} save={t('apply')} value={JSON.stringify(p,null,2)} submit={text=>set(validatePrefs(JSON.parse(text)))}/>}
    {editor === 'reset' && <Dialog className="modal" label={t('reset')} dismiss={()=>setEditor(null)}>
      <p className="config-notice">{t('resetQuestion')}</p><div className="modal-actions"><button onClick={()=>setEditor(null)}>{t('cancel')}</button>
        <button className="primary" onClick={()=>{set(defaults);setEditor(null);}}>{t('reset')}</button></div>
    </Dialog>}
  </Dialog>;
}
