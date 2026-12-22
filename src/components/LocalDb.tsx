import { Component, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { Translate } from '../locale';
import type { LocalDbPage } from '../desktop';

type LocalDbView = 'kb' | 'dataset' | 'task' | 'mcp';
export type LocalDbRoute = { view: 'kb' | 'dataset' | 'task' | 'db-tab' | 'mcp-tab'; id?: string; tab?: string };

interface LocalDbBridge {
  version?: number;
  ensureStyles?(): void;
  DatabaseView?: ComponentType<{ initialRoute?: LocalDbRoute | null; embeddedView?: LocalDbView; active?: boolean }>;
  McpView?: ComponentType<Record<string, never>>;
}

// Filled right before the page changes, consumed when the new LocalDB pane mounts.
let pendingRoute: LocalDbRoute | null = null;
function takeLocalDbRoute(): LocalDbRoute | null {
  const route = pendingRoute;
  pendingRoute = null;
  return route;
}

function readBridge(): LocalDbBridge | null {
  try {
    const bridge = (window as unknown as { __DSH_LOCALDB__?: LocalDbBridge }).__DSH_LOCALDB__;
    return bridge && typeof bridge === 'object' && typeof bridge.DatabaseView === 'function' ? bridge : null;
  } catch {
    return null;
  }
}

export function localDbPageForRoute(route: LocalDbRoute): LocalDbPage {
  if (route.view === 'kb') return 'localdb-kb';
  if (route.view === 'dataset') return 'localdb-dataset';
  if (route.view === 'task') return 'localdb-task';
  if (route.view === 'mcp-tab') return 'localdb-mcp';
  if (route.view === 'db-tab') {
    if (route.tab === 'dataset') return 'localdb-dataset';
    if (route.tab === 'task') return 'localdb-task';
  }
  return 'localdb-kb';
}

function viewForPage(page: LocalDbPage): LocalDbView {
  if (page === 'localdb-dataset') return 'dataset';
  if (page === 'localdb-task') return 'task';
  if (page === 'localdb-mcp') return 'mcp';
  return 'kb';
}

class LocalDbBoundary extends Component<{ t: Translate; children?: ReactNode }, { error: Error | null }> {
  constructor(props: { t: Translate; children?: ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { try { console.error('[claude-desktop] localdb view error:', error); } catch { /* ignore */ } }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="localdb-host"><div className="localdb-missing" role="alert">
      <b>{this.props.t('localDbError')}</b>
      <p>{this.state.error.message || String(this.state.error)}</p>
      <button type="button" className="primary" onClick={() => this.setState({ error: null })}>{this.props.t('retry')}</button>
    </div></div>;
  }
}

export function LocalDbPane({ page, navigate, t, active=true }: { page: LocalDbPage; navigate(page: LocalDbPage): void; t: Translate; active?: boolean }) {
  const [bridge, setBridge] = useState<LocalDbBridge | null>(readBridge);
  const [route, setRoute] = useState<LocalDbRoute | null>(takeLocalDbRoute);
  const [waited, setWaited] = useState(false);
  const pageRef = useRef(page);
  const navigateRef = useRef(navigate);
  pageRef.current = page;
  navigateRef.current = navigate;

  // The database plugin may finish loading after this skin: wait for its bridge.
  useEffect(() => {
    if (bridge || !active) return;
    let timer:number|undefined, delay=400;
    const check = () => {
      window.clearTimeout(timer);
      const next = readBridge();
      if (next) setBridge(next);
      else { timer=window.setTimeout(check,delay); delay=Math.min(delay*2,8000); }
    };
    check();
    window.addEventListener('dsh-localdb:ready', check as EventListener);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('dsh-localdb:ready', check as EventListener);
    };
  }, [bridge,active]);
  useEffect(() => {
    if (bridge) return;
    const timer = window.setTimeout(() => setWaited(true), 1200);
    return () => window.clearTimeout(timer);
  }, [bridge]);
  useEffect(() => { try { bridge?.ensureStyles?.(); } catch { /* ignore */ } }, [bridge]);

  // Cross-panel links inside the database plugin (for example MCP → 数据集) stay inside this window.
  useEffect(() => {
    if (!active) return;
    const handler = {
      navigate(next: LocalDbRoute) {
        if (!next || typeof next.view !== 'string') return false;
        const target = localDbPageForRoute(next);
        if (target === pageRef.current) setRoute(next);
        else {
          pendingRoute = next;
          navigateRef.current(target);
        }
        return true;
      },
    };
    const host = window as unknown as { __DSH_LOCALDB_HOST__?: typeof handler };
    const previous = host.__DSH_LOCALDB_HOST__;
    host.__DSH_LOCALDB_HOST__ = handler;
    return () => {
      if (host.__DSH_LOCALDB_HOST__ === handler) {
        if (previous) host.__DSH_LOCALDB_HOST__ = previous;
        else delete host.__DSH_LOCALDB_HOST__;
      }
    };
  }, [active]);

  // Deep-link to an MCP tab after the MCP view has mounted its listener.
  useEffect(() => {
    if (page !== 'localdb-mcp' || !bridge || route?.view !== 'mcp-tab' || !route.tab) return;
    const tab = route.tab;
    const timer = window.setTimeout(() => {
      try { window.dispatchEvent(new CustomEvent('dsh-localdb:mcp-tab', { detail: tab })); } catch { /* ignore */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [page, bridge, route]);

  const DatabaseView = bridge?.DatabaseView;
  if (!bridge || !DatabaseView) {
    return <div className="localdb-host"><div className="localdb-missing">
      {waited ? <><b>{t('localDbMissing')}</b><p>{t('localDbMissingHint')}</p></> : <p>{t('loading')}</p>}
    </div></div>;
  }
  return <LocalDbBoundary t={t}>
    <div className="localdb-host">
      <DatabaseView initialRoute={route ?? undefined} embeddedView={viewForPage(page)} active={active} />
    </div>
  </LocalDbBoundary>;
}
