/**
 * Smooth Blueprint SVG swimlane for Raft roles, real data-replication arcs,
 * election vote arcs, ReadIndex markers, and fault lines.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClusterObservation, TimelineEvent } from '../shared/types.ts';
import { formatClock } from './api.ts';
import { buildRoleSegments, computeExtent, deriveLanes, groupAppendRpc } from './raft-model.ts';
import type { LaneRole } from './raft-model.ts';

const AXIS_H = 19;
const LANE_H = 22;
const GAP = 4;
const LABEL_W = 52;
const PAD_L = 8;
const PAD_R = 44; // 右侧留足弧线空间，避免曲线在右边界翻转或裁切。
const roleText: Record<LaneRole, string> = { leader: '主节点', candidate: '候选', follower: '从节点', unknown: '离线' };

export function Swimlane({ events, lanes, cluster, windowMs, follow, selectedId, onSelect }: {
  events: readonly TimelineEvent[];
  lanes?: readonly string[];
  cluster?: ClusterObservation;
  windowMs?: number;
  follow?: boolean;
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [now, setNow] = useState(Date.now());
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const sync = () => setWidth(Math.max(320, Math.floor(el.getBoundingClientRect().width)));
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 使用 requestAnimationFrame 平滑推进时间轴，消除 500ms 跳帧顿挫。
  useEffect(() => {
    if (!follow || !windowMs) return;
    let raf = 0;
    let last = 0;
    const step = (ts: number) => {
      if (ts - last >= 40) { // ~25fps 平滑滚动，低开销且视觉连续
        last = ts;
        setNow(Date.now());
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [follow, windowMs]);

  const nodeIds = useMemo(() => deriveLanes(events, lanes), [events, lanes]);
  const [start, end] = useMemo(() => computeExtent(events, windowMs, now), [events, windowMs, now]);
  const segments = useMemo(() => buildRoleSegments(events, nodeIds, [start, end], cluster), [events, nodeIds, start, end, cluster]);
  const groups = useMemo(() => groupAppendRpc(events), [events]);
  const focus = useMemo(() =>
    groups.find(g => g.replies.some(r => r.eventId === selectedId)) ?? groups.at(-1), [groups, selectedId]);
  const laneOf = useMemo(() => new Map(nodeIds.map((id, i) => [id, i])), [nodeIds]);

  const left = LABEL_W + PAD_L;
  const plotW = Math.max(120, width - left - PAD_R);
  const height = AXIS_H + Math.max(nodeIds.length, 1) * (LANE_H + GAP) + 4;
  const yTop = (i: number) => AXIS_H + i * (LANE_H + GAP);
  const yMid = (i: number) => yTop(i) + LANE_H / 2;
  const xOf = (ms: number) => left + ((ms - start) / Math.max(end - start, 1)) * plotW;
  const inRange = (ms: number) => ms >= start && ms <= end;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(r => start + (end - start) * r);

  const voteEvents = useMemo(() =>
    events.filter(e => e.kind === 'vote' && e.nodes.length >= 2), [events]);
  const readMarkers = useMemo(() =>
    events.filter(e => (e.kind === 'teach.op' && e.op === 'get') || e.kind === 'read-index'), [events]);
  const faultEvents = useMemo(() =>
    events.filter(e => e.kind === 'fault.kill' || e.kind === 'fault.partition' || e.kind === 'fault.links'), [events]);

  return <div className="swimlane-box" ref={host}>
    <svg width={width} height={height} role="img" aria-label="Raft 复制泳道图">
      <defs>
        <marker id={`${uid}-ok`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0 6 3 0 6Z" fill="var(--blue)" />
        </marker>
        <marker id={`${uid}-vote`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0 6 3 0 6Z" fill="var(--amber)" />
        </marker>
        <marker id={`${uid}-no`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0 6 3 0 6Z" fill="var(--red)" />
        </marker>
      </defs>

      {nodeIds.map((id, i) => <g key={id}>
        <rect className="lane-track" x={left} y={yTop(i)} width={plotW} height={LANE_H} rx={5} />
        <text className="lane-label" x={2} y={yMid(i) + 3.5}>{id}</text>
      </g>)}

      {ticks.map((ms, i) => {
        const x = xOf(ms);
        return <g key={i}>
          <line className="lane-grid" x1={x} x2={x} y1={AXIS_H - 2} y2={height - 4} />
          <text className="lane-axis" x={Math.min(Math.max(x, left + 22), left + plotW - 12)} y={AXIS_H - 6} textAnchor="middle">
            {formatClock(new Date(ms).toISOString())}
          </text>
        </g>;
      })}

      {/* 节点角色时间段 */}
      {segments.map((seg, i) => {
        const lane = laneOf.get(seg.nodeId);
        if (lane === undefined) return null;
        const x1 = xOf(seg.start);
        const w = Math.max(xOf(seg.end) - x1, 2);
        const label = `${roleText[seg.role]}${seg.term !== undefined ? ` T${seg.term}` : ''}`;
        return <g key={`${seg.nodeId}-${i}`} onClick={() => seg.eventId && onSelect(seg.eventId)}>
          <rect className={`role-seg role-${seg.role}`} x={x1} y={yTop(lane) + 2} width={w} height={LANE_H - 4} rx={4}>
            <title>{`${seg.nodeId} · ${label}`}</title>
          </rect>
          {w > label.length * 6.5 + 10 &&
            <text className="seg-text" x={x1 + 7} y={yMid(lane) + 3.5}>{label}</text>}
        </g>;
      })}

      {/* 真实日志复制批次刻度 */}
      {groups.filter(g => inRange(g.at)).map(g => {
        const lane = laneOf.get(g.from);
        if (lane === undefined) return null;
        const x = xOf(g.at);
        const bad = g.replies.some(r => !r.accepted);
        return <rect key={g.key} className={`rep-tick${bad ? ' bad' : ''}${g.key === focus?.key ? ' active' : ''}`}
          x={x - 2.5} y={yTop(lane) + 2} width={5} height={LANE_H - 4} rx={2}
          onClick={() => onSelect(g.replies[0].eventId)}>
          <title>{`T${g.term ?? '—'} #${g.indexes?.join('–') ?? '—'} · ${g.replies.filter(r => r.accepted).length}/${g.replies.length}`}</title>
        </rect>;
      })}

      {/* 聚焦复制批次的稳定弧线（始终向右弯曲，不再在边界翻转或重播动画） */}
      {focus && inRange(focus.at) && (() => {
        const from = laneOf.get(focus.from);
        if (from === undefined) return null;
        const x = xOf(focus.at);
        return focus.replies.map(r => {
          const to = laneOf.get(r.nodeId);
          if (to === undefined || to === from) return null;
          const y1 = yMid(from);
          const y2 = yMid(to);
          const bulge = Math.min(36, 14 + Math.abs(y2 - y1) * 0.16);
          return <path key={`${focus.key}-${r.nodeId}`}
            className={`rpc-arc ${r.accepted ? 'ok' : 'no'}`}
            d={`M ${x} ${y1} C ${x + bulge} ${y1}, ${x + bulge} ${y2}, ${x} ${y2}`}
            markerEnd={`url(#${uid}-${r.accepted ? 'ok' : 'no'})`}
            onClick={() => onSelect(r.eventId)}>
            <title>{`${focus.from} → ${r.nodeId}（${r.accepted ? '接受' : '拒绝'}）`}</title>
          </path>;
        });
      })()}

      {/* 选举 RequestVote 琥珀色拉票弧线 */}
      {voteEvents.map(ev => {
        const at = Date.parse(ev.at);
        if (!Number.isFinite(at) || !inRange(at)) return null;
        const from = laneOf.get(ev.nodes[0]);
        const to = laneOf.get(ev.nodes[1]);
        if (from === undefined || to === undefined || from === to) return null;
        const x = xOf(at);
        const y1 = yMid(from);
        const y2 = yMid(to);
        const bulge = Math.min(32, 12 + Math.abs(y2 - y1) * 0.14);
        return <path key={ev.id} className={`rpc-arc ${ev.accepted ? 'vote' : 'no'}`}
          d={`M ${x} ${y1} C ${x + bulge} ${y1}, ${x + bulge} ${y2}, ${x} ${y2}`}
          markerEnd={`url(#${uid}-${ev.accepted ? 'vote' : 'no'})`}
          onClick={() => onSelect(ev.id)}>
          <title>{ev.label}</title>
        </path>;
      })}

      {/* ReadIndex 只读操作菱形标记 */}
      {readMarkers.map(ev => {
        const at = Date.parse(ev.at);
        const lane = laneOf.get(ev.nodes[0]);
        if (!Number.isFinite(at) || !inRange(at) || lane === undefined) return null;
        const x = xOf(at);
        const y = yMid(lane);
        return <polygon key={ev.id} className="read-marker"
          points={`${x},${y - 5} ${x + 5},${y} ${x},${y + 5} ${x - 5},${y}`}
          onClick={() => onSelect(ev.id)}>
          <title>{ev.label}</title>
        </polygon>;
      })}

      {/* 杀主 / 分区故障竖线 */}
      {faultEvents.map(e => {
        const at = Date.parse(e.at);
        if (!Number.isFinite(at) || !inRange(at)) return null;
        const x = xOf(at);
        return <line key={e.id} className="fault-line" x1={x} x2={x} y1={AXIS_H - 2} y2={height - 4} onClick={() => onSelect(e.id)}>
          <title>{e.label}</title>
        </line>;
      })}
    </svg>
  </div>;
}
