/**
 * Projects structured container logs and Evidence JSONL into typed timeline
 * events and streams live updates over SSE. Consumes explicit rpcId, accepted,
 * and client write fields emitted by Raft nodes instead of guessing.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { isScalar } from '../../src/contracts/history.ts';
import type { RpcObservation, TimelineEntry, TimelineEvent } from '../shared/types.ts';

const exec = promisify(execFile);
const rpcNames: Record<string, string> = {
  vote: 'RequestVote', append: 'AppendEntries', snapshot: 'InstallSnapshot', readIndex: 'ReadIndex',
};

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const num = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function parseContainerLine(line: string): { event: Omit<TimelineEvent, 'id'>; rpc?: RpcObservation } | undefined {
  const match = /^(\S+)\s+(\{.*\})\s*$/.exec(line);
  if (!match || !Number.isFinite(Date.parse(match[1]))) return;
  const at = match[1];
  let raw: Record<string, unknown>;
  try { raw = rec(JSON.parse(match[2])); } catch { return; }
  const { kind, nodeId, role, from, to } = raw;

  if (kind === 'raft.role' && typeof nodeId === 'string' && typeof role === 'string') {
    return { event: { at, kind, nodes: [nodeId], term: num(raw.term), label: `${nodeId} · ${role}`, raw } };
  }
  if (kind === 'raft.client.write' && typeof nodeId === 'string' && typeof raw.key === 'string') {
    const op = typeof raw.op === 'string' ? raw.op : 'put';
    const commitIndex = num(raw.commitIndex);
    const lastApplied = num(raw.lastApplied);
    return {
      event: {
        at, kind, nodes: [nodeId], term: num(raw.term), op, key: raw.key, commitIndex, lastApplied,
        label: `${op.toUpperCase()} ${raw.key} · 已提交 #${commitIndex ?? '—'}`, raw,
      },
    };
  }
  if (kind === 'fault.links' && typeof nodeId === 'string') {
    const peers = Array.isArray(raw.blockedPeers) ? raw.blockedPeers.filter((p): p is string => typeof p === 'string') : [];
    return { event: { at, kind, nodes: [nodeId, ...peers], label: peers.length ? `阻断 ${peers.join('、')}` : '恢复 RPC 链路', raw } };
  }
  if (typeof from !== 'string' || typeof to !== 'string' || from === to) return;

  if (kind === 'raft.rpc.error' && typeof raw.rpc === 'string') {
    return {
      event: {
        at, kind: 'rpc.error', nodes: [from, to], accepted: false,
        label: `${rpcNames[raw.rpc] ?? raw.rpc} 失败 · ${String(raw.reason ?? '')}`, raw,
      },
    };
  }
  const reply = rec(raw.reply);
  if (kind === 'raft.read-index' && reply.ok === true) {
    const term = num(reply.term);
    const readIndex = num(reply.readIndex);
    if (term === undefined || readIndex === undefined) return;
    return {
      event: { at, kind: 'read-index', nodes: [from, to], term, accepted: true, commitIndex: readIndex, label: 'ReadIndex · 接受', raw },
      rpc: { at, from, to, term, kind: 'read-index', accepted: true },
    };
  }
  if (kind !== 'raft.rpc') return;
  const request = rec(raw.request);
  const reqKind = request.kind;
  const term = num(request.term);
  if (term === undefined || (reqKind !== 'vote' && reqKind !== 'append' && reqKind !== 'snapshot')) return;
  const accepted = typeof raw.accepted === 'boolean'
    ? raw.accepted
    : reqKind === 'vote' ? reply.granted : reply.success;
  if (typeof accepted !== 'boolean') return;

  const prev = num(request.prevLogIndex);
  const rawEntries = Array.isArray(request.entries) ? request.entries.map(rec) : [];
  const entries: TimelineEntry[] = prev === undefined ? [] : rawEntries.map((entry, offset) => {
    const cmd = rec(entry.command);
    return {
      index: prev + offset + 1,
      ...(typeof cmd.type === 'string' ? { type: cmd.type } : {}),
      ...(typeof cmd.key === 'string' ? { key: cmd.key } : {}),
      ...(isScalar(cmd.value) ? { value: cmd.value } : {}),
    };
  });
  const indexes: [number, number] | undefined = entries.length && prev !== undefined
    ? [prev + 1, prev + entries.length] : undefined;
  const firstEntry = entries.find(item => item.key);
  const firstKey = firstEntry?.key;
  const rpcId = typeof raw.rpcId === 'string' ? raw.rpcId : undefined;
  const title = rpcNames[reqKind] ?? reqKind;
  return {
    event: {
      at, kind: reqKind, nodes: [from, to], term, accepted, rpcId, indexes,
      entries: entries.length ? entries : undefined, key: firstKey, op: firstEntry?.type,
      label: `${title}${firstKey ? ` · ${firstEntry?.type?.toUpperCase() ?? ''} ${firstKey}` : ''} · ${accepted ? '接受' : '拒绝'}`, raw,
    },
    rpc: { at, rpcId, from, to, term, kind: reqKind, accepted, entriesCount: entries.length, op: firstEntry?.type },
  };
}

export function parseEvidenceLine(line: string, lineNumber: number): TimelineEvent | undefined {
  let raw: Record<string, unknown>;
  try { raw = rec(JSON.parse(line)); } catch { return; }
  const { at, kind } = raw;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof kind !== 'string') return;
  const details = rec(raw.details);
  const statuses = Array.isArray(details.nodes) ? details.nodes.map(rec) : [];
  const nodes = [...new Set([
    details.nodeId, details.from, details.to,
    ...statuses.map(s => s.nodeId),
    ...(Array.isArray(details.majority) ? details.majority : []),
    ...(Array.isArray(details.minority) ? details.minority : []),
  ].filter((value): value is string => typeof value === 'string'))];

  let label = typeof details.name === 'string' ? details.name : typeof details.label === 'string' ? details.label : kind;
  if (kind === 'raft.status' && statuses.length) {
    const ld = statuses.find(s => s.role === 'leader');
    const stage = typeof details.label === 'string' ? `${details.label} · ` : '';
    label = ld ? `${stage}主 ${String(ld.nodeId)} · T${String(ld.term ?? '')}` : `${stage}采样 ${statuses.length} 节点`;
  } else if (kind === 'fault.partition') {
    const maj = Array.isArray(details.majority) ? details.majority.join(',') : '';
    const min = Array.isArray(details.minority) ? details.minority.join(',') : '';
    label = `3–2 分区 · 多数派 [${maj}] / 少数派 [${min}]`;
  } else if (kind === 'fault.links') {
    const peers = Array.isArray(details.blockedPeers) ? details.blockedPeers.map(String) : [];
    label = peers.length ? `${String(details.nodeId ?? '')} 阻断 → ${peers.join('、')}` : `${String(details.nodeId ?? '')} 恢复链路`;
  } else if (kind === 'fault.kill') {
    label = `SIGKILL 终止 ${String(details.nodeId ?? '')}`;
  } else if (kind === 'client.invoke' || kind === 'client.return') {
    const op = rec(details.operation);
    const opType = typeof op.type === 'string' ? op.type.toUpperCase() : '';
    const key = typeof op.key === 'string' ? op.key : '';
    const out = typeof details.outcome === 'string' ? ` → ${details.outcome}` : '';
    label = `${kind === 'client.invoke' ? '发起' : '返回'} ${opType} ${key}${out}`.trim();
  }
  const term = num(details.term) ?? num(statuses.find(s => s.role === 'leader')?.term);
  return { id: String(lineNumber), at, kind, nodes, term, label, raw };
}

export function liveEvents(members: readonly string[], {
  capacity = 400,
  now = Date.now,
  membershipLab = false,
  cwd = process.cwd(),
  read,
}: {
  capacity?: number;
  now?: () => number;
  membershipLab?: boolean;
  cwd?: string;
  read?: () => Promise<string>;
} = {}) {
  const memberSet = new Set(members);
  const epoch = randomUUID();
  const history: TimelineEvent[] = [];
  const clients = new Set<ServerResponse>();
  let seen = new Map<string, number>();
  let seq = 0;
  let sampledAt = -Infinity;
  let lastLogs = '';
  let available: boolean | null = null;
  let inFlight: Promise<void> | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const fetchLogs = read ?? (async () => {
    const compose = membershipLab ? ['compose', '--profile', 'membership'] : ['compose'];
    const { stdout } = await exec('docker', [...compose, 'logs', '--timestamps', '--no-log-prefix', '--no-color', '--since', '8s', ...members],
      { cwd, encoding: 'utf8', timeout: 1500, maxBuffer: 512 * 1024, windowsHide: true });
    return stdout;
  });

  const frame = (event: TimelineEvent) => `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;

  function publish(event: Omit<TimelineEvent, 'id'>) {
    const entry = { ...event, id: `${epoch}:${++seq}` };
    history.push(entry);
    if (history.length > capacity) history.shift();
    for (const res of clients) {
      if (res.writableLength > 512 * 1024) res.destroy();
      else res.write(frame(entry));
    }
  }

  function refresh() {
    if (closed || now() - sampledAt < 300) return Promise.resolve();
    inFlight ??= fetchLogs().then(stdout => {
      if (closed) return;
      const next = new Map<string, number>();
      const added: Omit<TimelineEvent, 'id'>[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const parsed = parseContainerLine(line);
        if (!parsed || !memberSet.has(parsed.event.nodes[0])) continue;
        // 过滤空心跳 AppendEntries，避免每秒几十条空心跳冲掉 200 条事件缓冲并导致泳道跳动。
        if (parsed.event.kind === 'append' && parsed.event.accepted === true && !parsed.event.entries?.length) continue;
        const count = (next.get(line) ?? 0) + 1;
        next.set(line, count);
        if (count > (seen.get(line) ?? 0)) added.push(parsed.event);
      }
      added.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).forEach(publish);
      seen = next;
      lastLogs = stdout;
      available = true;
      sampledAt = now();
    }).catch(() => {
      available = false;
      sampledAt = now();
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  function recentRpc(): Promise<RpcObservation[] | null> {
    return refresh().then(() => {
      if (!available) return null;
      const latest = new Map<string, RpcObservation>();
      const cutoff = now() - 2800;
      for (const line of lastLogs.split(/\r?\n/)) {
        const rpc = parseContainerLine(line)?.rpc;
        if (!rpc || !memberSet.has(rpc.from) || !memberSet.has(rpc.to) || Date.parse(rpc.at) < cutoff) continue;
        // 过滤空心跳 AppendEntries，仅保留真实日志复制、拉票、快照、ReadIndex 或被拒 RPC。
        if (rpc.kind === 'append' && rpc.accepted && (rpc.entriesCount ?? 0) === 0) continue;
        latest.set(`${rpc.from}/${rpc.to}`, rpc);
      }
      return [...latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    });
  }

  function subscribe(res: ServerResponse, cursor?: string) {
    if (closed || clients.size >= 12) { res.writeHead(503).end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    res.on('close', () => {
      clients.delete(res);
      if (clients.size === 0 && ticker) { clearInterval(ticker); ticker = undefined; }
    });
    clients.add(res);
    res.write('retry: 1000\n\n');
    const idx = cursor ? history.findIndex(e => e.id === cursor) : -1;
    const batch = cursor && idx >= 0 ? history.slice(idx + 1) : history;
    for (const entry of batch) res.write(frame(entry));
    ticker ??= setInterval(() => { void refresh(); }, 1000).unref();
    void refresh();
  }

  return {
    subscribe, refresh, publish, recentRpc,
    close() {
      closed = true;
      if (ticker) clearInterval(ticker);
      for (const res of clients) res.end();
      clients.clear();
    },
  };
}
