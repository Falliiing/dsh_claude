import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Translate } from '../locale';
import { unwrap, type Directory, type Selection } from '../session';
import { Menu } from './Controls';

export function ModelPicker({ directory, t, setSelecting, onError, staged, stage, showEffort = true }: {
  directory: Directory; t: Translate; setSelecting(value: boolean): void; onError(reason: unknown): void;
  staged?: Selection; stage?(value: Selection): void; showEffort?: boolean;
}) {
  const subscribe = useCallback((fn:()=>void) => directory.store.subscribe(fn), [directory.store]);
  const catalog = useSyncExternalStore(subscribe, () => directory.store.getSnapshot());
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let alive = true;
    void directory.load().catch(error => { if (alive) setFailure(String(error)); });
    return () => { alive = false; };
  }, [directory]);
  const { groups, status } = catalog;
  const current = staged ?? catalog.current;
  const active = groups.find(g => g.id === current?.provider)?.models.find(m => m.id === current?.model);
  const effort = current?.reasoningEffort ?? active?.reasoning?.defaultEffort;
  const busy = status === 'selecting';
  useEffect(() => { setSelecting(busy); return () => setSelecting(false); }, [busy, setSelecting]);
  async function select(value: Selection) {
    if (busy) return;
    if (stage) { stage(value); return; }
    setSelecting(true);
    try { unwrap(await directory.select(value)); setFailure(''); }
    catch (error) { onError(error); }
    finally { setSelecting(false); }
  }
  const items = () => groups.flatMap(group => group.models.map(model => ({
    id: JSON.stringify([group.id, model.id]), label: model.name, description: group.name,
    accessibleName: `${group.name} · ${model.name}`,
    checked: current?.provider === group.id && model.id === current.model,
    action: () => void select({ provider: group.id, model: model.id }),
  })));
  if (!groups.some(group=>group.models.length)) return <span className="truncate" role="status" title={catalog.error || failure}>
    {status === 'loading' ? <><i className="media-spinner"/> {t('loading')}</> : t('emptyModels')}</span>;
  return <>
    <Menu className="model-button" label={t('model')} items={items} align="right">
      <span className="truncate">{busy ? t('loading') : active?.name ?? t('model')}</span>
    </Menu>
    {showEffort && current && !!active?.reasoning?.efforts.length && <Menu className="model-button effort" label={t('effort')} align="right"
      items={active.reasoning.efforts.map(option => ({ id: option.id, label: option.name, checked: option.id === effort,
        action: () => void select({ ...current, reasoningEffort: option.id }) }))}>
      <span className="truncate">{active.reasoning.efforts.find(e => e.id === effort)?.name ?? t('effort')}</span>
    </Menu>}
  </>;
}
