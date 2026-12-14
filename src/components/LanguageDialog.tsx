import { CheckIcon, XIcon } from '@phosphor-icons/react';
import { Dialog, IconButton } from './Controls';
import { languages, languageId } from '../languages';
import type { Translate } from '../locale';

type Props = {t:Translate; language:string; active:string; choose(id:string):void; close():void};
export function LanguageDialog({t,language,active,choose,close}:Props) {
  const selected = languageId(active);
  return <Dialog label={t('chooseLanguage')} className="language-window" dismiss={close}>
    <div className="dialog-header"><h2>{t('chooseLanguage')}</h2>
      <button type="button" className="language-auto" aria-pressed={language==='auto'} onClick={()=>choose('auto')}>{t('followHost')}</button>
      <IconButton icon={XIcon} label={t('closeWindow')} onClick={close}/>
    </div>
    <div className="language-grid" role="radiogroup" aria-label={t('language')} onKeyDown={e=>{
      const grid = e.currentTarget;
      const buttons = Array.from(grid.querySelectorAll('button'));
      const index = buttons.indexOf(grid.ownerDocument.activeElement as HTMLButtonElement);
      const width = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
      const steps:Record<string,number> = {ArrowRight:1,ArrowLeft:-1,ArrowDown:width,ArrowUp:-width};
      if (!(e.key in steps)) return;
      e.preventDefault(); e.stopPropagation();
      buttons[(index+steps[e.key]+buttons.length)%buttons.length]?.focus();
    }}>
      {languages.map(({id,native,name})=><button key={id} type="button" role="radio" data-language={id} aria-checked={selected===id}
        aria-label={native} onClick={()=>choose(id)}><span lang={id}>{native}</span><small lang="en">{name}</small>
        {id===selected && <CheckIcon size={16} weight="bold" aria-hidden/>}</button>)}
    </div>
  </Dialog>;
}
