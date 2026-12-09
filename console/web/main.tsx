/**
 * Blueprint Light Workbench shell: 44px top navigation + inline live telemetry strip.
 * Switches cluster polling from 1800ms to 350ms while a fault/restart job is running.
 */
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClusterObservation } from '../shared/types.ts';
import { usePolling } from './api.ts';
import { RaftView } from './raft-view.tsx';
import { TransactionView } from './transaction-view.tsx';
import { VerificationView } from './verification-view.tsx';
import './style.css';

type Tab = 'raft' | 'mvcc' | 'verify';
const tabs: { id: Tab; label: string }[] = [
  { id: 'raft', label: 'Raft 共识' },
  { id: 'mvcc', label: 'MVCC 事务' },
  { id: 'verify', label: '一致性验证' },
];

function App() {
  const [tab, setTab] = useState<Tab>('raft');
  const [rev, setRev] = useState(0);
  const [fastPoll, setFastPoll] = useState(false);
  const { data: cluster, error } = usePolling<ClusterObservation>('/api/cluster', fastPoll ? 350 : 1800, rev);

  const summary = useMemo(() => {
    const nodes = cluster?.nodes ?? [];
    const ok = nodes.flatMap(n => n.ok ? [n.status] : []);
    const maxTerm = ok.length ? Math.max(...ok.map(s => s.term)) : undefined;
    const leaders = maxTerm === undefined ? [] : ok.filter(s => s.role === 'leader' && s.term === maxTerm);
    const maxCommit = ok.length ? Math.max(...ok.map(s => s.commitIndex)) : undefined;
    return { reachable: ok.length, total: nodes.length, leader: leaders.length === 1 ? leaders[0] : undefined, maxTerm, maxCommit };
  }, [cluster]);

  return <>
    <header className="topbar">
      <nav className="nav-tabs" aria-label="视图切换">
        {tabs.map(t => <button key={t.id} type="button"
          aria-current={tab === t.id ? 'page' : undefined}
          onClick={() => setTab(t.id)}>{t.label}</button>)}
      </nav>
      <div className="telemetry">
        {fastPoll && <span className="metric-pill" style={{ borderColor: 'var(--amber-bd)', color: 'var(--amber)' }}>高频采样 350ms</span>}
        {summary.leader && <span className="metric-pill emerald">主 <strong>{summary.leader.nodeId}</strong></span>}
        {summary.maxTerm !== undefined && <span className="metric-pill">任期 <strong>T{summary.maxTerm}</strong></span>}
        {summary.maxCommit !== undefined && <span className="metric-pill">提交 <strong>#{summary.maxCommit}</strong></span>}
        <span className="metric-pill">
          <span className={`dot ${error ? 'bad' : summary.reachable >= 3 ? 'ok' : summary.reachable > 0 ? 'amber' : ''}`} />
          <strong>{summary.total ? `${summary.reachable}/${summary.total}` : '—'}</strong>
        </span>
        <button type="button" className="btn sm" onClick={() => setRev(r => r + 1)} aria-label="刷新">↻</button>
      </div>
    </header>

    <main className="workbench">
      {tab === 'raft' && <RaftView cluster={cluster} onRefresh={() => setRev(r => r + 1)} onBusyChange={setFastPoll} />}
      {tab === 'mvcc' && <TransactionView />}
      {tab === 'verify' && <VerificationView />}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
