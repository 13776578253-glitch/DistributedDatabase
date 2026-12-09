/**
 * Verification Blueprint Workbench (V01–V03):
 * Left experiment & assertion selector rail -> Right enlarged blueprint canvas
 * for dependency cycle graphs, linearizability witness chains, and invariant gauges.
 */
import { useEffect, useMemo, useState } from 'react';
import { verificationExperiments } from '../../src/contracts/history.ts';
import type { ExperimentId, RunDetail, RunSummary, VerificationDetails, VerificationEdge } from '../shared/types.ts';
import { getJson } from './api.ts';

const verifyLabels: Record<string, string> = { V01: 'V01 线性一致性', V02: 'V02 依赖图判环', V03: 'V03 业务不变量' };

function DependencyGraphSvg({ nodes, edges, cycle }: {
  nodes: readonly string[];
  edges: readonly VerificationEdge[];
  cycle: readonly VerificationEdge[];
}) {
  if (!nodes.length) return null;
  const cx = 320;
  const cy = 172;
  const rx = Math.min(220, 120 + nodes.length * 24);
  const ry = 112;
  const pos = new Map(nodes.map((id, i) => {
    const a = (2 * Math.PI * i) / nodes.length - Math.PI / 2;
    return [id, { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }];
  }));
  const isCycleEdge = (e: VerificationEdge) =>
    cycle.some(c => c.from === e.from && c.to === e.to && c.kind === e.kind && c.key === e.key);
  const cycleNodes = new Set(cycle.flatMap(e => [e.from, e.to]));
  const pairTotals = new Map<string, number>();
  for (const e of edges) {
    const k = `${e.from}->${e.to}`;
    pairTotals.set(k, (pairTotals.get(k) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();

  return <svg className="diagram-svg" viewBox="0 0 640 340" role="img" aria-label="事务依赖图">
    <defs>
      <marker id="dg-ok" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6.5" markerHeight="6.5" orient="auto">
        <path d="M1 1 7 4 1 7Z" fill="var(--blue)" />
      </marker>
      <marker id="dg-cyc" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
        <path d="M1 1 7 4 1 7Z" fill="var(--red)" />
      </marker>
    </defs>
    {edges.map((e, idx) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return null;
      const pairKey = `${e.from}->${e.to}`;
      const revKey = `${e.to}->${e.from}`;
      const total = pairTotals.get(pairKey) ?? 1;
      const hasReverse = (pairTotals.get(revKey) ?? 0) > 0;
      const rank = pairSeen.get(pairKey) ?? 0;
      pairSeen.set(pairKey, rank + 1);

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const sx = a.x + ux * 32;
      const sy = a.y + uy * 32;
      const ex = b.x - ux * 34;
      const ey = b.y - uy * 34;
      // 同向多条平行边对称展开，并按弧线高低自动错开标签参数 t，保证左右完全镜像且零重叠。
      const bend = hasReverse
        ? 30 + rank * 46
        : total > 1 ? (rank - (total - 1) / 2) * 104 : 24;
      const mx = (sx + ex) / 2 - uy * bend;
      const my = (sy + ey) / 2 + ux * bend;
      const t = total > 1 && !hasReverse ? (ux * bend < 0 ? 0.38 : 0.62) : 0.5;
      const mt = 1 - t;
      const lx = mt * mt * sx + 2 * mt * t * mx + t * t * ex;
      const ly = mt * mt * sy + 2 * mt * t * my + t * t * ey;
      const cyc = isCycleEdge(e);
      const text = `${e.kind}(${e.key})`;
      const pillW = Math.max(46, text.length * 7 + 14);
      return <g key={`${pairKey}-${idx}`}>
        <path className={`dep-edge${cyc ? ' cycle' : ''}`}
          d={`M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`}
          markerEnd={`url(#${cyc ? 'dg-cyc' : 'dg-ok'})`} />
        <rect x={lx - pillW / 2} y={ly - 10} width={pillW} height={20} rx={5}
          fill="#ffffff" stroke={cyc ? 'var(--red-bd)' : 'var(--blue-bd)'} strokeWidth="1" />
        <text x={lx} y={ly + 3.5} textAnchor="middle" fontSize="10.5" fontWeight="700"
          fontFamily="var(--mono)" fill={cyc ? 'var(--red)' : 'var(--blue)'}>{text}</text>
      </g>;
    })}
    {nodes.map(id => {
      const p = pos.get(id)!;
      const cyc = cycleNodes.has(id);
      return <g key={id}>
        {cyc && <circle cx={p.x} cy={p.y} r={34} fill="none" stroke="var(--red-bd)" strokeWidth="2" strokeDasharray="4 3" />}
        <circle className={`dep-node${cyc ? ' cycle' : ''}`} cx={p.x} cy={p.y} r={28} />
        <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize="12" fontWeight="700"
          fontFamily="var(--mono)" fill="var(--ink)">{id}</text>
      </g>;
    })}
  </svg>;
}

export function VerificationView() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [expId, setExpId] = useState<ExperimentId>('V02');
  const [detail, setDetail] = useState<RunDetail>();
  const [assertIdx, setAssertIdx] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    getJson<RunSummary[]>('/api/runs', stop.signal)
      .then(list => setRuns(list.filter(r => (verificationExperiments as readonly ExperimentId[]).includes(r.experimentId))))
      .catch(() => {});
    return () => stop.abort();
  }, []);

  const chosen = useMemo(() =>
    runs.find(r => r.experimentId === expId && r.status === 'PASS')
    ?? runs.find(r => r.experimentId === expId), [runs, expId]);

  useEffect(() => {
    if (!chosen) { setDetail(undefined); return; }
    const stop = new AbortController();
    getJson<RunDetail>(`/api/runs/${chosen.experimentId}/${chosen.runId}`, stop.signal).then(next => {
      setDetail(next);
      // 默认聚焦首个含依赖环或反例的断言，答辩打开即可见重点。
      const interesting = next.result.assertionResults.findIndex(a => {
        const d = (a.details ?? {}) as VerificationDetails;
        return Boolean(d.cycle?.length || d.counterexample || d.violation);
      });
      setAssertIdx(interesting >= 0 ? interesting : 0);
    }).catch(() => {});
    return () => stop.abort();
  }, [chosen?.experimentId, chosen?.runId]);

  const assertions = detail?.result.assertionResults ?? [];
  const active = assertions[assertIdx] ?? assertions[0];
  const d = (active?.details ?? {}) as VerificationDetails;
  const edges = d.edges ?? [];
  const cycle = d.cycle ?? [];
  const nodes = d.nodes ?? [...new Set(edges.flatMap(e => [e.from, e.to]))];

  return <div className="verify-grid">
    {/* 左：3 个预设实验与正反例断言栏 */}
    <aside className="panel dock">
      <div className="dock-block">
        <div className="dock-label">
          <span>{verifyLabels[expId] ?? expId}</span>
          {detail && <span className={`tag ${detail.result.status.toLowerCase()}`}>{detail.result.status}</span>}
        </div>
        <div className="seg" style={{ width: '100%', justifyContent: 'space-between' }}>
          {verificationExperiments.map(id => <button key={id} type="button" style={{ flex: 1 }}
            aria-pressed={expId === id} onClick={() => setExpId(id)}>{id}</button>)}
        </div>
      </div>

      <div className="dock-block">
        <div className="dock-label"><span>正反例断言（{assertions.length}）</span></div>
        <div className="kv-list">
          {assertions.map((a, idx) => {
            const ad = (a.details ?? {}) as VerificationDetails;
            return <button key={idx} type="button" className="assert-btn"
              aria-pressed={idx === assertIdx} onClick={() => setAssertIdx(idx)}>
              <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                <strong style={{ fontSize: 12 }}>{a.name}</strong>
                {ad.status && <span className={`tag ${ad.status.toLowerCase()}`}>{ad.status}</span>}
              </div>
              <span className="faint mono">
                {ad.cycle?.length ? `检测到 ${ad.cycle.length} 边依赖环`
                  : ad.edges?.length ? `${ad.edges.length} 条依赖边 · 无环`
                  : ad.counterexample ? `反例 · 键 ${ad.counterexample.key}`
                  : ad.violation ? `违背不变量 · ${ad.violation.txnId}`
                  : ad.witnesses?.length ? `${ad.witnesses.length} 组线性化见证` : '通过'}
              </span>
            </button>;
          })}
        </div>
      </div>
    </aside>

    {/* 右：放大的白底蓝图验证主舞台 */}
    <section className="panel">
      {active ? <>
        <div className="panel-head">
          <span className="panel-title">{active.name}</span>
          <div className="row">
            {d.status && <span className={`tag ${d.status.toLowerCase()}`}>{d.status}</span>}
            {cycle.length > 0 && <span className="tag red">
              环路：{[cycle[0].from, ...cycle.map(e => e.to)].join(' → ')}
            </span>}
            {nodes.length > 0 && !cycle.length && <span className="tag green">无环（可串行化）</span>}
          </div>
        </div>

        <div className="blueprint" style={{ padding: 14, minHeight: 360 }}>
          {nodes.length > 0 && <DependencyGraphSvg nodes={nodes} edges={edges} cycle={cycle} />}

          {d.witnesses && d.witnesses.length > 0 && <div className="kv-list" style={{ gap: 10 }}>
            {d.witnesses.map((w, i) => <div key={i} className="panel" style={{ background: '#ffffff' }}>
              <div className="dock-label" style={{ marginBottom: 6 }}>
                <span>合法线性化顺序 · 键 <code>{w.key}</code></span>
                <span className="tag green">{w.order.length} 次操作</span>
              </div>
              <div className="row">
                {w.order.map((op, j) => <span key={op} className="row" style={{ gap: 4 }}>
                  {j > 0 && <span className="faint">→</span>}
                  <span className="tag blue">{op}</span>
                </span>)}
              </div>
            </div>)}
          </div>}

          {d.counterexample && <div className="panel" style={{ borderColor: 'var(--red-bd)', background: 'var(--red-bg)' }}>
            <div className="dock-label" style={{ marginBottom: 8 }}>
              <span style={{ color: 'var(--red)' }}>非线性化反例 · 键 {d.counterexample.key}</span>
              <span className="tag red">{d.counterexample.mismatches?.length ?? 0} 处不匹配</span>
            </div>
            {d.counterexample.mismatches?.map((m, i) => <div key={i} className="kv-row mono" style={{ fontSize: 12 }}>
              <span>操作 {m.operationId}</span>
              <span>期望 {JSON.stringify(m.expected)} / 实测 <strong style={{ color: 'var(--red)' }}>{JSON.stringify(m.observed)}</strong></span>
            </div>)}
          </div>}

          {d.violation && <div className="panel" style={{ borderColor: 'var(--red-bd)', background: 'var(--red-bg)' }}>
            <div className="dock-label" style={{ marginBottom: 8 }}>
              <span style={{ color: 'var(--red)' }}>写偏斜违背业务不变量（On-Call Doctors）</span>
              <span className="tag red">{d.violation.txnId} · C{d.violation.commitSeq}</span>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <span className="metric-pill">要求至少在岗 <strong>{d.violation.required}</strong> 人</span>
              <span className="metric-pill" style={{ borderColor: 'var(--red-bd)', color: 'var(--red)' }}>
                提交后实测在岗 <strong style={{ color: 'var(--red)' }}>{d.violation.actual}</strong> 人
              </span>
            </div>
          </div>}

          {!nodes.length && !d.witnesses?.length && !d.counterexample && !d.violation && (
            <div className="panel" style={{ background: '#ffffff' }}>
              <span className="tag green">约束满足</span>
              <pre style={{ marginTop: 8, fontSize: 11.5, overflow: 'auto' }}>{JSON.stringify(active.details ?? {}, null, 2)}</pre>
            </div>
          )}
        </div>
      </> : <p className="muted">暂无可展示的验证实验记录</p>}
    </section>
  </div>;
}
