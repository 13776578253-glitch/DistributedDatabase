/**
 * MVCC & ARIES Recovery Blueprint Workbench:
 * Uses live minidb-txn when reachable, and seamlessly projects real WAL +
 * RecoveryReport from T01–T03 evidence runs when offline so the stage is never blank.
 */
import { useEffect, useMemo, useState } from 'react';
import { transactionExperiments } from '../../src/contracts/history.ts';
import type { TransactionReadResult } from '../../src/contracts/transaction.ts';
import type {
  ConsoleWalRecord, ExperimentId, RecoveryReport, RunDetail, RunSummary, TransactionStatus,
} from '../shared/types.ts';
import { getJson, usePolling } from './api.ts';
import { buildVersionChains, extractEvidenceTransaction } from './mvcc-model.ts';
import type { ChainNode } from './mvcc-model.ts';

const txnExpNames: Record<string, string> = { T01: 'T01 崩溃恢复', T02: 'T02 隔离语义', T03: 'T03 检查点与CLR' };

function MvccChainSvg({ chains, filter }: { chains: Map<string, ChainNode[]>; filter: string }) {
  const entries = [...chains.entries()].filter(([k]) => !filter || k.includes(filter)).slice(0, 6);
  if (!entries.length) return <p className="muted" style={{ padding: 20 }}>暂无匹配键的版本记录</p>;
  const rowH = 66;
  const nodeW = 164;
  const gap = 30;
  const maxLen = Math.max(...entries.map(([, list]) => list.length), 1);
  const width = Math.max(760, 128 + maxLen * (nodeW + gap));
  const height = 24 + entries.length * rowH;

  return <svg className="diagram-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="MVCC 多版本链">
    <defs>
      <marker id="mvcc-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M1 1 7 4 1 7Z" fill="#64748b" />
      </marker>
    </defs>
    {entries.map(([key, nodes], row) => {
      const y = 14 + row * rowH;
      return <g key={key}>
        <rect x={14} y={y + 8} width={84} height={28} rx={6} fill="#ffffff" stroke="var(--border)" strokeWidth="1.2" />
        <text x={56} y={y + 26} textAnchor="middle" fontSize="11.5" fontWeight="700" fontFamily="var(--mono)" fill="var(--ink)">
          {key.slice(0, 10)}
        </text>
        <line x1={98} y1={y + 22} x2={116} y2={y + 22} stroke="#94a3b8" strokeWidth="1.5" markerEnd="url(#mvcc-arr)" />
        {nodes.map((node, col) => {
          const x = 120 + col * (nodeW + gap);
          const fill = node.state === 'committed' ? 'var(--emerald-bg)' : node.state === 'undone' ? 'var(--red-bg)' : 'var(--amber-bg)';
          const stroke = node.state === 'committed' ? 'var(--emerald)' : node.state === 'undone' ? 'var(--red)' : 'var(--amber)';
          const badge = node.commitSeq !== undefined ? `C${node.commitSeq}` : node.state === 'undone' ? 'CLR 撤销' : '待提交';
          return <g key={`${node.versionId}-${node.lsn}`}>
            {col > 0 && <line x1={x - gap + 2} y1={y + 22} x2={x - 4} y2={y + 22}
              stroke="#64748b" strokeWidth="1.6" markerEnd="url(#mvcc-arr)" />}
            <rect x={x} y={y} width={nodeW} height={46} rx={8} fill={fill} stroke={stroke} strokeWidth="1.6"
              strokeDasharray={node.state === 'undone' ? '5 3' : undefined} />
            <text x={x + 10} y={y + 18} fontSize="11" fontWeight="700" fontFamily="var(--mono)" fill="var(--ink)">
              {node.versionId}
            </text>
            <text x={x + nodeW - 10} y={y + 18} textAnchor="end" fontSize="10" fontWeight="700" fontFamily="var(--mono)" fill={stroke}>
              {badge}
            </text>
            <text x={x + 10} y={y + 36} fontSize="11" fontFamily="var(--mono)" fill="var(--muted)">
              {node.label.slice(0, 14)} · L{node.lsn}
            </text>
          </g>;
        })}
      </g>;
    })}
  </svg>;
}

function RecoveryTrackSvg({ recovery }: { recovery: RecoveryReport }) {
  const stages = [
    { step: '01', name: 'Analysis 分析', meta: `起点 L${recovery.analysisStartLsn} · 检查点 ${recovery.checkpointLsn ?? '无'}`, accent: 'var(--blue)' },
    { step: '02', name: 'Redo 重做', meta: `起点 L${recovery.redoStartLsn} · 重放 ${recovery.redoLsns.length} 条`, accent: 'var(--emerald)' },
    { step: '03', name: 'Undo / CLR 撤销', meta: `胜者 ${recovery.winners.length} · 败者 ${recovery.losers.length} · CLR ${recovery.undoneLsns.length}`, accent: 'var(--red)' },
  ];
  return <svg className="diagram-svg" viewBox="0 0 840 76" role="img" aria-label="ARIES 三阶段恢复流程">
    <defs>
      <marker id="aries-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M1 1 7 4 1 7Z" fill="var(--blue)" />
      </marker>
    </defs>
    {stages.map((s, i) => {
      const x = 14 + i * 278;
      return <g key={s.name}>
        {i > 0 && <line x1={x - 24} y1={38} x2={x - 4} y2={38} stroke="var(--blue)" strokeWidth="2" markerEnd="url(#aries-arr)" />}
        <rect x={x} y={10} width={254} height={56} rx={9} fill="#ffffff" stroke="var(--border)" strokeWidth="1.4" />
        <rect x={x} y={10} width={5} height={56} rx={2} fill={s.accent} />
        <text x={x + 16} y={32} fontSize="12" fontWeight="700" fill="var(--ink)">{s.step} · {s.name}</text>
        <text x={x + 16} y={52} fontSize="11" fontFamily="var(--mono)" fill="var(--muted)">{s.meta}</text>
      </g>;
    })}
  </svg>;
}

export function TransactionView() {
  const { data: liveStatus } = usePolling<TransactionStatus>('/api/transaction/status', 3000);
  const { data: liveWal } = usePolling<ConsoleWalRecord[]>(liveStatus ? '/api/transaction/wal' : undefined, 3000);
  const { data: liveRecovery } = usePolling<RecoveryReport>(liveStatus ? '/api/transaction/recovery' : undefined, 5000);

  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [expId, setExpId] = useState<ExperimentId>('T01');
  const [source, setSource] = useState<'auto' | 'evidence'>('auto');
  const [detail, setDetail] = useState<RunDetail>();
  const [keyFilter, setKeyFilter] = useState('');
  const [showWal, setShowWal] = useState(true);
  const [asOfKey, setAsOfKey] = useState('x');
  const [asOfLsn, setAsOfLsn] = useState('0');
  const [asOfRes, setAsOfRes] = useState<string>();

  useEffect(() => {
    const stop = new AbortController();
    getJson<RunSummary[]>('/api/runs', stop.signal)
      .then(list => setRuns(list.filter(r => (transactionExperiments as readonly ExperimentId[]).includes(r.experimentId))))
      .catch(() => {});
    return () => stop.abort();
  }, []);

  const chosenRun = useMemo(() =>
    runs.find(r => r.experimentId === expId && r.status === 'PASS')
    ?? runs.find(r => r.experimentId === expId) ?? runs[0], [runs, expId]);

  useEffect(() => {
    if (!chosenRun) return;
    const stop = new AbortController();
    getJson<RunDetail>(`/api/runs/${chosenRun.experimentId}/${chosenRun.runId}`, stop.signal)
      .then(setDetail).catch(() => {});
    return () => stop.abort();
  }, [chosenRun?.experimentId, chosenRun?.runId]);

  const useLive = Boolean(liveStatus) && source === 'auto';
  const evData = useMemo(() => extractEvidenceTransaction(detail), [detail]);
  const wal = useLive ? (liveWal ?? []) : evData.wal;
  const recovery = useLive ? liveRecovery : evData.recovery;
  const chains = useMemo(() => buildVersionChains(wal), [wal]);
  const rows = useMemo(() => wal.filter(r => !keyFilter || r.key?.includes(keyFilter)).slice(-80).reverse(), [wal, keyFilter]);

  async function queryAsOf() {
    try {
      const r = await getJson<TransactionReadResult>(`/api/transaction/as-of?${new URLSearchParams({ key: asOfKey, lsn: asOfLsn })}`);
      setAsOfRes(r.found ? JSON.stringify(r.value) : '∅');
    } catch (e) { setAsOfRes(e instanceof Error ? e.message : 'err'); }
  }

  return <>
    {/* 顶部工具与数据源切换 */}
    <section className="panel">
      <div className="panel-head" style={{ marginBottom: 0 }}>
        <div className="row">
          <span className={`tag ${useLive ? 'green' : 'blue'}`}>
            {useLive ? `实时服务 · C${liveStatus!.commitSeq} · L${liveStatus!.lastLsn}` : `证据回放 · ${chosenRun?.experimentId ?? 'T01'}`}
          </span>
          <div className="seg">
            {transactionExperiments.map(id => <button key={id} type="button"
              aria-pressed={!useLive && expId === id}
              onClick={() => { setExpId(id); setSource('evidence'); }}>{txnExpNames[id] ?? id}</button>)}
            {liveStatus && <button type="button" aria-pressed={useLive} onClick={() => setSource('auto')}>实时连接</button>}
          </div>
          {!useLive && detail && <span className={`tag ${detail.result.status.toLowerCase()}`}>{detail.result.status}</span>}
        </div>
        <div className="row">
          <input aria-label="按键筛选" value={keyFilter} onChange={e => setKeyFilter(e.target.value)} placeholder="筛选键" style={{ width: 92 }} />
          {useLive && <>
            <input aria-label="AS OF 键" value={asOfKey} onChange={e => setAsOfKey(e.target.value)} style={{ width: 72 }} />
            <input aria-label="AS OF LSN" type="number" min="0" value={asOfLsn} onChange={e => setAsOfLsn(e.target.value)} style={{ width: 62 }} />
            <button type="button" className="btn sm primary" onClick={() => void queryAsOf()}>AS OF 读</button>
            {asOfRes !== undefined && <span className="tag blue">{asOfRes}</span>}
          </>}
        </div>
      </div>
    </section>

    {/* 主舞台：MVCC 版本链 + ARIES 三阶段恢复蓝图 */}
    <section className="panel">
      <div className="panel-head">
        <span className="panel-title">MVCC 多版本链</span>
        <div className="row">
          <span className="tag green">已提交 C#</span>
          <span className="tag amber">待提交</span>
          <span className="tag red">CLR 撤销</span>
        </div>
      </div>
      <div className="blueprint" style={{ padding: 10 }}>
        <MvccChainSvg chains={chains} filter={keyFilter} />
      </div>
      {recovery && <>
        <div className="panel-head" style={{ marginTop: 12 }}>
          <span className="panel-title">ARIES 崩溃恢复三阶段</span>
          <span className="faint mono">
            winners: {recovery.winners.join(', ') || '无'} · losers: {recovery.losers.join(', ') || '无'}
          </span>
        </div>
        <div className="blueprint" style={{ padding: 8 }}>
          <RecoveryTrackSvg recovery={recovery} />
        </div>
      </>}
    </section>

    {/* 底部可折叠 WAL & CLR 记录表 */}
    <section className="panel">
      <div className="panel-head" style={{ marginBottom: showWal ? 10 : 0 }}>
        <span className="panel-title">WAL 与 CLR 日志链（{rows.length} 条）</span>
        <button type="button" className={`btn sm${showWal ? ' active' : ''}`} onClick={() => setShowWal(v => !v)}>
          {showWal ? '收起' : '展开'}
        </button>
      </div>
      {showWal && rows.length > 0 && <div className="table-wrap" tabIndex={0} role="region" aria-label="WAL 日志表">
        <table className="data-table">
          <thead><tr><th>LSN</th><th>类型</th><th>事务</th><th>前序 prevLsn</th><th>键 / 版本</th><th>CLR 撤销链</th></tr></thead>
          <tbody>{rows.map(r => <tr key={`${r.lsn}-${r.type}`}>
            <td className="mono">{r.lsn}</td>
            <td><span className={`tag ${r.type === 'COMMIT' ? 'green' : r.type === 'CLR' || r.type === 'ABORT' ? 'red' : r.type === 'CHECKPOINT' ? 'blue' : ''}`}>{r.type}</span></td>
            <td className="mono">{r.txnId ?? '—'}</td>
            <td className="mono faint">{r.prevLsn ?? '—'}</td>
            <td className="mono">{[r.key, r.versionId].filter(Boolean).join(' / ') || '—'}</td>
            <td className="mono">{r.undoneLsn !== undefined ? `撤销 L${r.undoneLsn} → ${r.undoNextLsn ?? '结束'}` : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </>;
}
