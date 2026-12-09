/**
 * Pure projection models for Raft star topology placement, swimlane segments
 * (supporting both live raft.role and evidence raft.status snapshots),
 * replication groups, and distinct PUT/GET/DEL/Batch traces.
 */
import type { ClusterObservation, RaftStatus, Role, Scalar, TimelineEntry, TimelineEvent } from '../shared/types.ts';

export type LaneRole = Role | 'unknown';
export interface Point { x: number; y: number }
export interface RoleSegment { nodeId: string; start: number; end: number; role: LaneRole; term?: number; eventId?: string }
export interface ReplicationGroup {
  key: string;
  at: number;
  from: string;
  term?: number;
  indexes?: [number, number];
  entries?: TimelineEntry[];
  replies: { nodeId: string; accepted: boolean; at: string; eventId: string }[];
}
export interface WriteTraceModel {
  key: string;
  op: string;
  readOnly?: boolean;
  found?: boolean;
  value?: Scalar;
  count?: number;
  outcome?: string;
  leader?: string;
  term?: number;
  index?: number;
  commitIndex?: number;
  lastApplied?: number;
  group?: ReplicationGroup;
  accepted: string[];
  rejected: string[];
  event: TimelineEvent;
}

const starFive: readonly Point[] = [
  { x: 50, y: 50 }, { x: 18, y: 22 }, { x: 82, y: 22 }, { x: 18, y: 78 }, { x: 82, y: 78 },
];
const starSix: readonly Point[] = [
  { x: 50, y: 50 }, { x: 50, y: 15 }, { x: 84, y: 34 }, { x: 84, y: 74 }, { x: 16, y: 74 }, { x: 16, y: 34 },
];
const ringFive: readonly Point[] = [
  { x: 50, y: 18 }, { x: 83, y: 40 }, { x: 70, y: 80 }, { x: 30, y: 80 }, { x: 17, y: 40 },
];

/** 唯一最高任期主节点居中呈星型辐射；无主选举期均匀成环。 */
export function placeMembers(nodeIds: readonly string[], statuses: readonly RaftStatus[]) {
  const maxTerm = statuses.length ? Math.max(...statuses.map(s => s.term)) : -1;
  const leaders = statuses.filter(s => s.role === 'leader' && s.term === maxTerm);
  const leader = leaders.length === 1 ? leaders[0] : undefined;
  const ordered = leader ? [leader.nodeId, ...nodeIds.filter(id => id !== leader.nodeId)] : [...nodeIds];
  const slots = leader
    ? (ordered.length > 5 ? starSix : starFive)
    : (ordered.length > 5 ? starSix.slice(1).concat({ x: 50, y: 84 }) : ringFive);
  const points = new Map(ordered.map((id, i) => [id, slots[i] ?? { x: 50, y: 50 }]));
  return { leader, points };
}

export function deriveLanes(events: readonly TimelineEvent[], fallback: readonly string[] = []): string[] {
  const set = new Set<string>(fallback);
  for (const event of events) for (const node of event.nodes) set.add(node);
  return [...set].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

export function computeExtent(events: readonly TimelineEvent[], windowMs?: number, now = Date.now()): [number, number] {
  const times = events.map(e => Date.parse(e.at)).filter(Number.isFinite);
  if (windowMs && windowMs > 0) {
    const end = Math.max(now, times.length ? Math.max(...times) : now);
    return [end - windowMs, end];
  }
  if (!times.length) return [now - 10000, now];
  const start = Math.min(...times);
  const end = Math.max(...times);
  return end - start < 1000 ? [start, start + 1000] : [start, end];
}

export function buildRoleSegments(
  events: readonly TimelineEvent[],
  lanes: readonly string[],
  [start, end]: readonly [number, number],
  cluster?: ClusterObservation,
): RoleSegment[] {
  if (end <= start) return [];
  const changes = new Map<string, { at: number; role: LaneRole; term?: number; eventId?: string }[]>();
  const push = (nodeId: string, item: { at: number; role: LaneRole; term?: number; eventId?: string }) => {
    const list = changes.get(nodeId) ?? [];
    list.push(item);
    changes.set(nodeId, list);
  };

  if (cluster) {
    for (const node of cluster.nodes) {
      const hasRoleEv = events.some(e => (e.kind === 'raft.role' || e.kind === 'raft.status') && e.nodes.includes(node.nodeId));
      const at = hasRoleEv ? Math.max(start, Date.parse(cluster.sampledAt) || end) : start;
      push(node.nodeId, node.ok
        ? { at, role: node.status.role, term: node.status.term }
        : { at, role: 'unknown' });
    }
  }
  for (const event of events) {
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    if (event.kind === 'raft.role' && event.nodes[0]) {
      const role = (event.raw as { role?: LaneRole } | undefined)?.role ?? 'unknown';
      push(event.nodes[0], { at, role, term: event.term, eventId: event.id });
    } else if (event.kind === 'raft.status') {
      // 历史实验 evidence/events.jsonl 通过 raft.status 记录各节点角色与任期快照。
      const details = (event.raw as { details?: { nodes?: Array<{ nodeId?: string; role?: LaneRole; term?: number }> } } | undefined)?.details;
      for (const n of details?.nodes ?? []) {
        if (typeof n.nodeId === 'string' && n.role) {
          push(n.nodeId, { at, role: n.role, term: typeof n.term === 'number' ? n.term : undefined, eventId: event.id });
        }
      }
    } else if (event.kind === 'fault.kill' && event.nodes[0]) {
      push(event.nodes[0], { at, role: 'unknown', eventId: event.id });
    }
  }

  const segments: RoleSegment[] = [];
  for (const nodeId of lanes) {
    const ordered = (changes.get(nodeId) ?? []).sort((a, b) => a.at - b.at);
    if (!ordered.length) { segments.push({ nodeId, start, end, role: 'unknown' }); continue; }
    // 合并相邻且角色与任期完全相同的采样点，彻底消除右侧重复切块与文字闪烁。
    const merged: typeof ordered = [];
    for (const item of ordered) {
      const prev = merged.at(-1);
      if (prev && prev.role === item.role && prev.term === item.term) continue;
      merged.push(item);
    }
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const from = i === 0 ? start : Math.max(cur.at, start);
      const to = Math.min(merged[i + 1]?.at ?? end, end);
      if (to > from) segments.push({ nodeId, start: from, end: to, role: cur.role, term: cur.term, eventId: cur.eventId });
    }
  }
  return segments;
}

/** 按 leader + term + 索引区间聚合一次 AppendEntries 复制批次，直接读取结构化 accepted 字段。 */
export function groupAppendRpc(events: readonly TimelineEvent[]): ReplicationGroup[] {
  const map = new Map<string, ReplicationGroup>();
  for (const event of events) {
    if (event.kind !== 'append' || event.nodes.length < 2) continue;
    // 跳过无日志条目的空心跳，防止它们聚合成幽灵组抢占泳道焦点弧线。
    if (event.accepted === true && !event.entries?.length) continue;
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    const key = `${event.nodes[0]}|${event.term ?? ''}|${event.indexes?.[0] ?? ''}-${event.indexes?.[1] ?? ''}`;
    let group = map.get(key);
    if (!group) {
      group = { key, at, from: event.nodes[0], term: event.term, indexes: event.indexes, entries: event.entries, replies: [] };
      map.set(key, group);
    }
    const existing = group.replies.find(r => r.nodeId === event.nodes[1]);
    if (!existing) {
      group.replies.push({ nodeId: event.nodes[1], accepted: event.accepted === true, at: event.at, eventId: event.id });
    }
  }
  return [...map.values()].sort((a, b) => a.at - b.at);
}

/** 基于结构化事件构建区分 PUT / GET(ReadIndex) / DEL / 批量 的精确操作轨迹。 */
export function buildWriteTrace(events: readonly TimelineEvent[], selected?: TimelineEvent): WriteTraceModel | undefined {
  if (!selected) return;
  const groups = groupAppendRpc(events);
  if (selected.kind === 'append') {
    const groupKey = `${selected.nodes[0]}|${selected.term ?? ''}|${selected.indexes?.[0] ?? ''}-${selected.indexes?.[1] ?? ''}`;
    const group = groups.find(g => g.key === groupKey);
    const entry = selected.entries?.find(e => e.key);
    if (!entry?.key && !group) return;
    return {
      key: entry?.key ?? selected.key ?? 'noop',
      op: entry?.type ?? 'append',
      leader: selected.nodes[0],
      term: selected.term,
      index: entry?.index ?? selected.indexes?.[0],
      group,
      accepted: group?.replies.filter(r => r.accepted).map(r => r.nodeId) ?? [],
      rejected: group?.replies.filter(r => !r.accepted).map(r => r.nodeId) ?? [],
      event: selected,
    };
  }
  if (selected.kind === 'teach.op' && selected.op === 'get') {
    // GET 走 ReadIndex 线性一致读，不追加日志，不应错误复用上一次 PUT 的复制批次。
    const raw = selected.raw as { result?: { found?: boolean; value?: Scalar }; outcome?: string } | undefined;
    return {
      key: selected.key ?? '',
      op: 'get',
      readOnly: true,
      found: raw?.result?.found,
      value: raw?.result?.value,
      outcome: raw?.outcome,
      leader: selected.nodes[0],
      term: selected.term,
      commitIndex: selected.commitIndex,
      lastApplied: selected.lastApplied,
      accepted: [],
      rejected: [],
      event: selected,
    };
  }
  if (selected.kind === 'raft.client.write' || selected.kind === 'teach.op' || selected.kind === 'teach.batch') {
    const key = selected.key;
    if (!key) return;
    const raw = selected.raw as { count?: number; outcome?: string } | undefined;
    const group = groups.findLast(g => g.entries?.some(e => e.key === key || (selected.kind === 'teach.batch' && e.key?.startsWith(key))));
    return {
      key,
      op: selected.op ?? 'put',
      count: raw?.count,
      outcome: raw?.outcome,
      leader: group?.from ?? selected.nodes[0],
      term: selected.term ?? group?.term,
      index: group?.entries?.find(e => e.key === key)?.index ?? selected.commitIndex,
      commitIndex: selected.commitIndex,
      lastApplied: selected.lastApplied,
      group,
      accepted: group?.replies.filter(r => r.accepted).map(r => r.nodeId) ?? [],
      rejected: group?.replies.filter(r => !r.accepted).map(r => r.nodeId) ?? [],
      event: selected,
    };
  }
}
