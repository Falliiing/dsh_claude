import {useState} from 'react';
import {ShieldCheckIcon, ShieldWarningIcon} from '@phosphor-icons/react';
import type {Translate} from '../locale';
import type {Runtime} from '../session';
import {Dialog, Menu, type Option} from './Controls';

type Props = {
  runtime:Runtime; t:Translate; disabled:boolean; setBusy(next:boolean):void;
  onError(reason:unknown):void; stage?(value?:string):void; staged?:string;
};

export function PermissionPicker({runtime,t,onError,stage,staged,disabled,setBusy}:Props) {
  const [pending,setPending] = useState<string>();
  const [acknowledged,setAcknowledged] = useState(false);
  const [saving,setSaving] = useState(false);
  const labels:Record<string,string> = {'read-only':t('read'),'workspace-write':t('write'),'danger-full-access':t('full'),auto:t('review')};
  const current = stage ? staged ?? runtime.defaultPermission : runtime.permission;
  const highRisk = (value:string) => value!=='read-only' && value!=='workspace-write';
  const label = (value:string) => labels[value] ?? runtime.permissions.find(p=>p.value===value)?.name ?? value;
  const display = current ? label(current) : t('permission');
  const risk = !!pending && highRisk(pending);
  function cancel() { setPending(undefined);setAcknowledged(false); }
  async function choose(value:string) {
    if (saving || disabled || !runtime.permissions.some(p=>p.value === value)) return;
    if (highRisk(value) && (!acknowledged || pending!==value)) return;
    cancel();
    if (stage) { stage(value);return; }
    setSaving(true);setBusy(true);
    try { await runtime.setPermission(value); }
    catch (error) { onError(error); }
    finally { setSaving(false);setBusy(false); }
  }
  const items:Option[] = runtime.permissions.map(p=>({
    id:p.value, label:label(p.value), accessibleName:label(p.value), checked:current===p.value,
    action:()=>{
      if (current===p.value || disabled) return;
      if (p.value==='read-only') void choose(p.value);
      else { setAcknowledged(false);setPending(p.value); }
    },
  }));
  if (stage && staged) items.push({label:t('useDefault'),divider:true,action:()=>stage(undefined)});
  const Shield = current && highRisk(current) ? ShieldWarningIcon : ShieldCheckIcon;
  return <>
    <Menu className={`permission-button${current && highRisk(current) ? ' elevated' : ''}`} label={t('permission')} description={display} title={`${t('permission')} · ${display}`} disabled={disabled || saving}
      align="right" heading={t(stage?'newPermission':'permission')} items={items}>
      <Shield size={16}/><span className="truncate">{saving?t('loading'):display}</span>
    </Menu>
    {pending && <Dialog className="risk-dialog" label={label(pending)} dismiss={cancel}>
      <h2>{label(pending)}</h2>
      <p>{pending==='auto' ? t('autoRisk') : pending==='workspace-write' ? t('confirmWrite') : t('fullRisk')}</p>
      {stage && <p>{t('nextSession')}</p>}
      {risk && <label><input type="checkbox" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>{t('confirmRisk')}</label>}
      <div className="modal-actions"><button type="button" onClick={cancel}>{t('cancel')}</button>
        <button type="button" className="primary" disabled={disabled || saving || (risk && !acknowledged)} onClick={()=>void choose(pending)}>{t('applyPermission')}</button>
      </div>
    </Dialog>}
  </>;
}
