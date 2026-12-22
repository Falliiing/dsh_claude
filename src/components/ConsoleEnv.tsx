import { useEffect, useState } from 'react';
import { ArrowClockwiseIcon, CaretRightIcon, TerminalWindowIcon } from '@phosphor-icons/react';
import { IconButton } from './Controls';
import type { ConsoleRow, ConsoleService, ConsoleSnapshot } from '../console';

type Props = { service?: ConsoleService; lang?: string; active?: boolean };
const en = {
  title: 'Console environment',
  hint: 'Detected once on this machine. The same snapshot is handed to the AI before it runs cmd, shell or Python, so it never probes again.',
  refresh: 'Refresh', loading: 'Loading…', empty: 'No console was detected.',
  failed: 'Could not read the console environment.', retry: 'Retry',
  ready: 'Available', sandbox: 'Sandbox runtime', missing: 'Not installed', error: 'Check failed',
  command: 'Command', probe: 'Probe', version: 'Version', path: 'Path', output: 'Output', reason: 'Reason',
  platform: 'Platform', detectedAt: 'Detected at', unknown: 'Unknown',
};
const zh: typeof en = {
  title: '命令台环境',
  hint: '在本机检测一次。同一份快照会在 AI 调用 cmd、shell、Python 之前交给它，无需重复探测。',
  refresh: '刷新', loading: '加载中…', empty: '未检测到任何命令台。',
  failed: '无法读取命令台环境。', retry: '重试',
  ready: '可用', sandbox: '沙箱运行时', missing: '未安装', error: '检测失败',
  command: '命令', probe: '检测命令', version: '版本', path: '路径', output: '输出', reason: '原因',
  platform: '平台', detectedAt: '检测时间', unknown: '未知',
};
type Labels = typeof en;
const keyOf = (row: ConsoleRow) => row.id;

export function ConsoleEnv({ service, lang = 'en', active = true }: Props) {
  const l: Labels = lang.toLowerCase().startsWith('zh') ? zh : en;
  const [snapshot, setSnapshot] = useState<ConsoleSnapshot>(), [fetching, setFetching] = useState(true);
  const [problem, setProblem] = useState(''), [selected, setSelected] = useState(''), [reload, setReload] = useState(0);
  useEffect(() => {
    if (!active) return;
    if (!service) { setSnapshot(undefined); setProblem(l.failed); setFetching(false); return; }
    const controller = new AbortController();
    setFetching(true); setProblem('');
    void service.load(controller.signal)
      .then(data => { if (!controller.signal.aborted) setSnapshot(data); },
        error => { if (!controller.signal.aborted) { setSnapshot(undefined); setProblem(error instanceof Error && error.message ? error.message : l.failed); } })
      .finally(() => { if (!controller.signal.aborted) setFetching(false); });
    return () => controller.abort();
  }, [service, active, reload, l]);
  const rows = snapshot?.consoles ?? [];
  const when = snapshot?.detectedAt && Number.isFinite(Date.parse(snapshot.detectedAt))
    ? new Intl.DateTimeFormat(l === zh ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(snapshot.detectedAt))
    : l.unknown;
  return <main className="management-page"><div className="manage-inner">
    <header><h1>{l.title}</h1><span className="spacer"/>
      <IconButton label={l.refresh} icon={ArrowClockwiseIcon} disabled={fetching} onClick={() => setReload(n => n + 1)}/>
    </header>
    <p className="console-hint">{l.hint}</p>
    {snapshot && <dl className="console-meta"><dt>{l.platform}</dt><dd>{[snapshot.platform, snapshot.arch].filter(Boolean).join(' · ') || l.unknown}</dd>
      <dt>{l.detectedAt}</dt><dd>{when}</dd></dl>}
    {problem && <div role="alert" className="manage-error"><span>{problem}</span><button type="button" onClick={() => setReload(n => n + 1)}>{l.retry}</button></div>}
    {fetching && <p className="manage-placeholder" role="status"><i className="media-spinner"/>{l.loading}</p>}
    {!problem && !fetching && !rows.length && <p className="manage-placeholder">{l.empty}</p>}
    <div aria-busy={fetching}>{rows.map(row => {
      const expanded = selected === keyOf(row);
      const status = l[row.status];
      return <section key={keyOf(row)} className="manage-row" data-expanded={expanded}>
        <button type="button" aria-expanded={expanded} aria-label={row.label} className="manage-row-head" onClick={() => setSelected(expanded ? '' : keyOf(row))}>
          <TerminalWindowIcon size={19}/><span className="manage-label"><strong>{row.label}</strong>
            <small>{row.version ? `${row.version}${row.path ? ` · ${row.path}` : ''}` : `${row.command} · ${status}`}</small></span>
          <span className="manage-status" data-state={row.status === 'ready' ? 'active' : row.status === 'sandbox' ? 'sandbox' : row.status === 'error' ? 'error' : 'off'}>{status}</span>
          <CaretRightIcon size={13}/>
        </button>
        {expanded && <div className="manage-details">
          <dl>
            <dt>{l.command}</dt><dd>{row.command}</dd>
            {row.probe && <><dt>{l.probe}</dt><dd>{row.probe}</dd></>}
            <dt>{l.version}</dt><dd>{row.version ?? l.unknown}</dd>
            {row.path && <><dt>{l.path}</dt><dd>{row.path}</dd></>}
          </dl>
          {row.detail && <p className="console-output">{row.detail}</p>}
          {row.error && <p className="error">{l.reason}: {row.error}</p>}
        </div>}
      </section>;
    })}</div>
  </div></main>;
}
