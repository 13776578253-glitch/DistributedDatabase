/**
 * Raft Blueprint Workbench: star-topology stage with embedded 4-slot real log
 * bars, distinct PUT/GET/DEL/Batch animations, live partition lines, right
 * control/trace dock, and compact 10s swimlane.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClusterObservation, ConsoleJob, RunnableExperiment, Scalar, TeachingActionResult, TimelineEvent,
} from '../shared/types.ts';
import { formatClock, postJson, usePolling } from './api.ts';
import { buildWriteTrace, placeMembers } from './raft-model.ts';
import { Swimlane } from './swimlane.tsx';

const demoFaults: readonly { id: RunnableExperiment; label: string }[] = [
  { id: 'R01', label: 'R01 杀主' },
  { id: 'R02', label: 'R02 分区' },
];

interface ActionPulse {
  seq: number;
  kind: 'put' | 'get' | 'delete' | 'batch';
  leader?: string;
  label: string;
}

function parseScalar(text: string): Scalar {
  const s = text.trim();
  if (s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s !== '' && Number.isFinite(Number(s)) ? Number(s) : text;
}

/** 生成主从间平滑贝塞尔弧线。 */
function edgeCurve(a: { x: number; y: number }, b: { x: number; y: number }, bend = 24) {
  const sx = a.x * 10;
  const sy = a.y * 4.2;
  const ex = b.x * 10;
  const ey = b.y * 4.2;
  const dx = ex - sx;
  const dy = ey - sy;
  const len = Math.hypot(dx, dy) || 1;
  const mx = (sx + ex) / 2 - (dy / len) * bend;
  const my = (sy + ey) / 2 + (dx / len) * bend;
  return { d: `M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`, lx: 0.25 * sx + 0.5 * mx + 0.25 * ex, ly: 0.25 * sy + 0.5 * my + 0.25 * ey };
}

export function RaftView({ cluster, onRefresh, onBusyChange }: {
  cluster?: ClusterObservation;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [selectedNode, setSelectedNode] = useState<string>();
  const [inspector, setInspector] = useState<'trace' | 'node'>('trace');
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [follow, setFollow] = useState(true);
  const [windowMs, setWindowMs] = useState(10000);
  const [selectedEventId, setSelectedEventId] = useState<string>();
  const [showTable, setShowTable] = useState(false);

  const [keyInput, setKeyInput] = useState('demo/k1');
  const [valInput, setValInput] = useState('1');
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState<TeachingActionResult>();
  const [pulse, setPulse] = useState<ActionPulse>();
  const pulseTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [blockedLinks, setBlockedLinks] = useState<Record<string, string[]>>({});
  const { data: jobState } = usePolling<{ busy: boolean; jobs: ConsoleJob[] }>('/api/jobs', 800);

  useEffect(() => {
    onBusyChange(Boolean(jobState?.busy));
    return () => onBusyChange(false);
  }, [jobState?.busy, onBusyChange]);

  useEffect(() => {
    const es = new EventSource('/api/events/stream');
    es.onmessage = msg => {
      const ev = JSON.parse(msg.data) as TimelineEvent;
      setEvents(prev => prev.some(i => i.id === ev.id) ? prev : [...prev, ev].slice(-200));
      if (ev.kind === 'fault.links' && ev.nodes[0]) {
        const raw = ev.raw as { blockedPeers?: string[] } | undefined;
        const peers = Array.isArray(raw?.blockedPeers) ? raw.blockedPeers : [];
        setBlockedLinks(prev => {
          const next = { ...prev };
          if (peers.length) next[ev.nodes[0]] = peers;
          else delete next[ev.nodes[0]];
          return next;
        });
      }
    };
    return () => es.close();
  }, []);

  const nodeIds = cluster?.nodes.map(n => n.nodeId) ?? [];
  const obsMap = useMemo(() => new Map(cluster?.nodes.map(n => [n.nodeId, n])), [cluster]);
  const statuses = useMemo(() => cluster?.nodes.flatMap(n => n.ok ? [n.status] : []) ?? [], [cluster]);
  const { leader, points } = useMemo(() => placeMembers(nodeIds, statuses), [nodeIds, statuses]);
  const maxTerm = statuses.length ? Math.max(...statuses.map(s => s.term)) : undefined;
  const maxLog = statuses.length ? Math.max(...statuses.map(s => Math.max(s.logLength, s.commitIndex))) : 0;

  const logWindow = useMemo(() => {
    const end = Math.max(maxLog, 4);
    return [end - 3, end - 2, end - 1, end];
  }, [maxLog]);

  const activeId = selectedNode && obsMap.has(selectedNode) ? selectedNode : (leader?.nodeId ?? nodeIds[0]);
  const activeObs = activeId ? obsMap.get(activeId) : undefined;
  const activeSt = activeObs?.ok ? activeObs.status : undefined;

  const activeRpc = (cluster?.recentRpc ?? []).filter(r =>
    r.term === maxTerm && obsMap.get(r.from)?.ok && obsMap.get(r.to)?.ok);

  // 判断两个节点之间是否被 R02 应用层分区阻断。
  const isBlocked = (a: string, b: string) =>
    Boolean(blockedLinks[a]?.includes(b) || blockedLinks[b]?.includes(a));
  const hasPartition = Object.keys(blockedLinks).length > 0;

  async function runAction(payload: { kind: 'put' | 'get' | 'delete' | 'batch'; key?: string; value?: Scalar; prefix?: string; count?: number }) {
    setBusy(true);
    try {
      const res = await postJson<TeachingActionResult>('/api/action', payload);
      setLastAction(res);
      setSelectedEventId(undefined);
      setInspector('trace');
      onRefresh();
      clearTimeout(pulseTimer.current);
      const label = payload.kind === 'get'
        ? `ReadIndex 线性一致读 · ${res.found ? `= ${JSON.stringify(res.value)}` : '无此键'}（不写日志）`
        : payload.kind === 'delete' ? `DEL 墓碑条目复制 → 提交 #${res.commitIndex ?? '—'}`
        : payload.kind === 'batch' ? `批量 ×${res.count ?? 5} 并发复制 → 提交 #${res.commitIndex ?? '—'}`
        : `PUT 日志复制 → 提交 #${res.commitIndex ?? '—'}`;
      setPulse({ seq: Date.now(), kind: payload.kind, leader: res.leader ?? leader?.nodeId, label });
      pulseTimer.current = setTimeout(() => setPulse(undefined), 2400);
    } finally { setBusy(false); }
  }

  async function runFault(experimentId: RunnableExperiment) {
    const label = demoFaults.find(f => f.id === experimentId)?.label ?? experimentId;
    if (!window.confirm(`执行 ${label}？（执行期间自动切至 350ms 高频采样）`)) return;
    onBusyChange(true);
    await postJson('/api/jobs', { kind: 'experiment', experimentId }).catch(() => onBusyChange(false));
  }

  // 默认聚焦最近一次真实客户端操作或含日志条目的复制，避免空心跳 append 顶掉操作追踪。
  const latestMeaningful = useMemo(() => events.findLast(e =>
    e.kind === 'teach.op' || e.kind === 'teach.batch' || e.kind === 'raft.client.write'
    || (e.kind === 'append' && Boolean(e.entries?.length))), [events]);
  const selectedEvent = events.find(e => e.id === selectedEventId) ?? latestMeaningful;
  const trace = useMemo(() => buildWriteTrace(events, selectedEvent), [events, selectedEvent]);
  const latestJob = jobState?.jobs[0];

  const pulseLeader = pulse?.leader ?? leader?.nodeId;
  const pulseTargets = pulseLeader ? nodeIds.filter(id => id !== pulseLeader && obsMap.get(id)?.ok && !isBlocked(pulseLeader, id)) : [];

  return <>
    <div className="raft-grid">
      {/* 左：白底点阵星型拓扑主舞台 */}
      <section className="blueprint topo-stage" aria-label="Raft 集群拓扑">
        <svg className="topo-svg" viewBox="0 0 1000 420" preserveAspectRatio="none" aria-hidden="true">
          {/* 候选者选举脉冲环 */}
          {statuses.filter(s => s.role === 'candidate').map(s => {
            const pt = points.get(s.nodeId);
            if (!pt) return null;
            return <circle key={`cand-${s.nodeId}`} className="cand-ring" cx={pt.x * 10} cy={pt.y * 4.2} r={54} />;
          })}

          {/* GET ReadIndex 主节点扩散确认环 */}
          {pulse?.kind === 'get' && pulseLeader && points.get(pulseLeader) && (
            <circle key={`ri-${pulse.seq}`} className="read-ring"
              cx={points.get(pulseLeader)!.x * 10} cy={points.get(pulseLeader)!.y * 4.2} r={58} />
          )}

          {/* 主从静态引导弧 / 离线或分区阻断红虚线 */}
          {leader && nodeIds.filter(id => id !== leader.nodeId).map((id, i) => {
            const a = points.get(leader.nodeId);
            const b = points.get(id);
            if (!a || !b) return null;
            const ok = obsMap.get(id)?.ok;
            const blocked = isBlocked(leader.nodeId, id);
            const curve = edgeCurve(a, b, i % 2 === 0 ? 24 : -24);
            return <g key={`rel-${id}`}>
              <path className={ok && !blocked ? 'topo-guide' : 'topo-severed'} d={curve.d} />
              {(!ok || blocked) && <>
                <rect x={curve.lx - 26} y={curve.ly - 9} width={52} height={18} rx={4} fill="#fef2f2" stroke="#fca5a5" strokeWidth="1" />
                <text x={curve.lx} y={curve.ly + 3.5} textAnchor="middle" fontSize="10" fontWeight="700" fill="#dc2626">
                  {blocked ? '✕ 阻断' : '✕ 离线'}
                </text>
              </>}
            </g>;
          })}

          {/* 4 种客户端操作专属差异化脉冲动画（PUT 绿 / GET 紫双向 / DEL 琥珀红 / 批量×5 多弹幕） */}
          {pulse && pulseLeader && pulseTargets.map((toId, i) => {
            const a = points.get(pulseLeader);
            const b = points.get(toId);
            if (!a || !b) return null;
            const forward = edgeCurve(a, b, i % 2 === 0 ? 24 : -24);
            const reverse = edgeCurve(b, a, i % 2 === 0 ? -24 : 24);
            const cls = pulse.kind === 'put' ? 'op-put' : pulse.kind === 'get' ? 'op-get' : pulse.kind === 'delete' ? 'op-del' : 'op-batch';
            const bursts = pulse.kind === 'batch' ? ['0s', '0.22s', '0.44s'] : ['0s'];
            return <g key={`pulse-${pulse.seq}-${toId}`}>
              <path className={`topo-rpc ${cls}`} d={forward.d} />
              {bursts.map(begin => <circle key={begin} r={pulse.kind === 'batch' ? 4 : 5} className={`rpc-dot ${cls}`}>
                <animateMotion dur="0.72s" begin={begin} repeatCount="indefinite" path={forward.d} />
              </circle>)}
              {pulse.kind === 'get' && <circle r="4" className="rpc-dot op-get">
                <animateMotion dur="0.72s" begin="0.36s" repeatCount="indefinite" path={reverse.d} />
              </circle>}
            </g>;
          })}

          {/* 非心跳真实协议 RPC（选主拉票、快照、被拒、或后台实验触发的复制） */}
          {!pulse && activeRpc.map((r, i) => {
            const a = points.get(r.from);
            const b = points.get(r.to);
            if (!a || !b) return null;
            const curve = edgeCurve(a, b, i % 2 === 0 ? 24 : -24);
            const cls = !r.accepted ? 'bad' : r.kind === 'vote' ? 'vote' : r.kind === 'snapshot' ? 'snapshot'
              : r.kind === 'read-index' ? 'op-get' : r.op === 'delete' ? 'op-del' : 'op-put';
            return <g key={`${r.from}-${r.to}-${r.rpcId ?? r.at}`}>
              <path className={`topo-rpc ${cls}`} d={curve.d} />
              <circle r="4.5" className={`rpc-dot ${cls}`}>
                <animateMotion dur="0.8s" repeatCount="indefinite" path={curve.d} />
              </circle>
            </g>;
          })}
        </svg>

        {/* 顶部动作/分区实时提示条 */}
        {(pulse || hasPartition) && <div className="stage-banner">
          {hasPartition && <span className="tag red">⚡ 3–2 RPC 分区生效中</span>}
          {pulse && <span className={`tag ${pulse.kind === 'put' ? 'green' : pulse.kind === 'delete' ? 'amber' : 'blue'}`}>{pulse.label}</span>}
        </div>}

        <ul className="topo-nodes">
          {nodeIds.map(id => {
            const obs = obsMap.get(id);
            const st = obs?.ok ? obs.status : undefined;
            const pt = points.get(id) ?? { x: 50, y: 50 };
            const isolated = Boolean(blockedLinks[id]?.length);
            const roleTag = st?.role === 'leader' ? '主节点' : st?.role === 'candidate' ? '候选者' : st ? '从节点' : '离线';
            return <li key={id} style={{ left: `${pt.x}%`, top: `${pt.y}%` }}>
              <button type="button" className={`node-card ${st?.role ?? 'unknown'}${isolated ? ' isolated' : ''}`}
                aria-pressed={activeId === id} onClick={() => { setSelectedNode(id); setInspector('node'); }}>
                <div className="node-head">
                  <span className="node-name">
                    <span className={`dot ${st?.role === 'leader' ? 'ok' : st?.role === 'candidate' ? 'amber' : st ? 'blue' : 'bad'}`} />
                    {id}
                  </span>
                  <span className={`tag ${isolated ? 'red' : st?.role ?? 'unknown'}`}>{isolated ? `${roleTag}·分区` : roleTag}</span>
                </div>
                <div className="log-strip" aria-label="日志槽状态">
                  {logWindow.map((idx, pos) => {
                    const cls = !st || idx > st.logLength ? 'lagging'
                      : idx <= Math.max(st.commitIndex, st.lastApplied) ? 'committed' : 'uncommitted';
                    const flash = pulse && pulse.kind !== 'get' && pos === 3 && cls === 'committed' ? ' flash' : '';
                    return <span key={idx} className={`log-slot ${cls}${flash}`}>{idx % 1000}</span>;
                  })}
                </div>
                <div className="node-meta">
                  <span>{st ? `T${st.term}` : '断链'}</span>
                  <span>{st ? `提交 #${st.commitIndex}` : '不可达'}</span>
                </div>
              </button>
            </li>;
          })}
        </ul>

        <div className="stage-legend">
          <span><i className="swatch emerald" />PUT 写提交</span>
          <span><i className="swatch violet" />GET 租约读</span>
          <span><i className="swatch amber" />DEL / 候选</span>
          <span><i className="swatch blue" />批量复制</span>
          <span><i className="swatch lag" />日志落后</span>
        </div>
      </section>

      {/* 右：精简控制与追踪栏 */}
      <aside className="panel dock">
        <div className="dock-block">
          <div className="dock-label">
            <span>写入演示</span>
            {lastAction && <span className={`tag ${lastAction.ok ? 'green' : 'red'}`}>
              {lastAction.kind.toUpperCase()} #{lastAction.commitIndex ?? '—'} · {lastAction.latencyMs}ms
              {lastAction.found !== undefined ? ` = ${lastAction.found ? JSON.stringify(lastAction.value) : '∅'}` : ''}
            </span>}
          </div>
          <div className="row">
            <input aria-label="键" value={keyInput} onChange={e => setKeyInput(e.target.value)} style={{ flex: 1, minWidth: 90 }} />
            <input aria-label="值" value={valInput} onChange={e => setValInput(e.target.value)} style={{ width: 68 }} />
          </div>
          <div className="row">
            <button type="button" className="btn primary" disabled={busy}
              onClick={() => void runAction({ kind: 'put', key: keyInput, value: parseScalar(valInput) })}>PUT 写入</button>
            <button type="button" className="btn violet" disabled={busy}
              onClick={() => void runAction({ kind: 'get', key: keyInput })}>GET 读</button>
            <button type="button" className="btn amber" disabled={busy}
              onClick={() => void runAction({ kind: 'delete', key: keyInput })}>DEL 删</button>
          </div>
        </div>

        <div className="dock-block">
          <div className="dock-label">
            <span>故障演示</span>
            {latestJob && <span className={`tag ${latestJob.verdict?.toLowerCase() ?? 'blue'}`}>
              {latestJob.action.kind === 'experiment' ? latestJob.action.experimentId : latestJob.action.nodeId} · {latestJob.verdict ?? (latestJob.status === 'running' ? '执行中' : latestJob.status)}
            </span>}
          </div>
          <div className="row">
            {demoFaults.map(f => <button key={f.id} type="button" className="btn sm"
              disabled={Boolean(jobState?.busy)} onClick={() => void runFault(f.id)}>{f.label}</button>)}
          </div>
        </div>

        <div className="dock-block" style={{ flex: 1 }}>
          <div className="dock-label">
            <div className="seg">
              <button type="button" aria-pressed={inspector === 'trace'} onClick={() => setInspector('trace')}>操作追踪</button>
              <button type="button" aria-pressed={inspector === 'node'} onClick={() => setInspector('node')}>节点详情</button>
            </div>
          </div>

          {inspector === 'trace' ? (trace ? (trace.readOnly ? <div className="trace-rail">
            <div className="trace-step done"><span>1. 客户端读请求</span><strong className="mono">GET {trace.key}</strong></div>
            <div className="trace-step done"><span>2. 主节点定点</span><span className="tag green">{trace.leader ?? '—'} · T{trace.term ?? '—'}</span></div>
            <div className="trace-step done"><span>3. ReadIndex 确认</span><span className="tag blue">多数派租约 · 不写日志</span></div>
            <div className="trace-step done">
              <span>4. 返回线性一致值</span>
              <strong className="mono">{trace.found ? JSON.stringify(trace.value) : '∅ (不存在)'}</strong>
            </div>
          </div> : <div className="trace-rail">
            <div className="trace-step done">
              <span>1. 客户端请求</span>
              <strong className="mono">{trace.op === 'batch' ? `批量 ×${trace.count ?? 5}` : `${trace.op.toUpperCase()} ${trace.key}`}</strong>
            </div>
            <div className="trace-step done"><span>2. 主节点受理</span><span className="tag green">{trace.leader ?? '—'} · T{trace.term ?? '—'}</span></div>
            <div className={`trace-step${trace.accepted.length >= 2 ? ' done' : ''}`}>
              <span>3. {trace.op === 'delete' ? '墓碑条目复制' : '从节点复制'}</span>
              <span className="tag blue">{trace.accepted.length} 接受{trace.rejected.length ? ` / ${trace.rejected.length} 拒` : ''}</span>
            </div>
            <div className={`trace-step${trace.commitIndex ? ' done' : ''}`}>
              <span>4. 多数派提交</span><strong className="mono">#{trace.commitIndex ?? trace.index ?? '—'}</strong>
            </div>
            {trace.accepted.length > 0 && <div className="row" style={{ paddingTop: 2 }}>
              {trace.accepted.map(n => <span key={n} className="tag green">{n}</span>)}
            </div>}
          </div>) : <p className="muted">执行 PUT / GET / DEL / 批量 或点击泳道事件查看链路</p>)
          : (activeSt ? <div className="kv-list">
            <div className="kv-row"><span>节点</span><strong className="mono">{activeSt.nodeId}</strong></div>
            <div className="kv-row"><span>角色 / 任期</span><span className={`tag ${activeSt.role}`}>
              {activeSt.role === 'leader' ? '主节点' : activeSt.role === 'candidate' ? '候选者' : '从节点'} · T{activeSt.term}
            </span></div>
            <div className="kv-row"><span>提交 / 应用</span><span className="mono">#{activeSt.commitIndex} / #{activeSt.lastApplied}</span></div>
            <div className="kv-row"><span>日志长度</span><span className="mono">#{activeSt.logLength}</span></div>
            <div className="kv-row"><span>快照 / 保留</span><span className="mono">#{activeSt.snapshotIndex ?? 0} / {activeSt.retainedEntries ?? activeSt.logLength}</span></div>
            <div className="kv-row"><span>已提交摘要</span><code className="faint">{activeSt.committedDigest.slice(0, 14)}</code></div>
          </div> : <p className="muted">当前节点离线</p>)}
        </div>
      </aside>
    </div>

    {/* 底：紧凑复制泳道条 */}
    <section className="panel">
      <div className="panel-head">
        <div className="row">
          <span className="panel-title">复制泳道</span>
          <div className="seg">
            {([10000, 30000, 60000, 0] as const).map(ms => <button key={ms} type="button"
              aria-pressed={windowMs === ms} onClick={() => setWindowMs(ms)}>{ms ? `${ms / 1000}秒` : '全部'}</button>)}
          </div>
          <button type="button" className="btn sm" onClick={() => setFollow(f => !f)}>{follow ? '暂停' : '实时'}</button>
        </div>
        <div className="row">
          <button type="button" className={`btn sm${showTable ? ' active' : ''}`} onClick={() => setShowTable(v => !v)}>
            事件明细 ({events.length})
          </button>
        </div>
      </div>

      <Swimlane events={events} lanes={nodeIds} cluster={cluster} windowMs={windowMs} follow={follow}
        selectedId={selectedEvent?.id} onSelect={id => { setSelectedEventId(id); setInspector('trace'); }} />

      {showTable && <div className="table-wrap" tabIndex={0} role="region" aria-label="实时协议事件表" style={{ marginTop: 10 }}>
        <table className="data-table">
          <thead><tr><th>时间</th><th>事件</th><th>路径</th><th>任期</th><th>索引</th><th>摘要</th></tr></thead>
          <tbody>{events.slice(-40).toReversed().map(ev => <tr key={ev.id}
            className={ev.id === selectedEvent?.id ? 'selected' : ''}
            onClick={() => { setSelectedEventId(ev.id); setInspector('trace'); }}>
            <td className="mono faint">{formatClock(ev.at)}</td>
            <td><code>{ev.kind}</code></td>
            <td className="mono">{ev.nodes.join(' → ') || '—'}</td>
            <td className="mono">{ev.term ?? '—'}</td>
            <td className="mono">{ev.indexes?.join('–') ?? ev.commitIndex ?? '—'}</td>
            <td>{ev.label}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </>;
}
