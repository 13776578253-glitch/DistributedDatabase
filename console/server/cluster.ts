/**
 * Samples Raft members over HTTP and forwards explicit teaching KV actions
 * (single PUT/GET/DELETE or fixed small batch) to the current Leader.
 */
import { isScalar } from '../../src/contracts/history.ts';
import type { RaftStatus } from '../../src/contracts/raft.ts';
import type {
  ClusterObservation, NodeObservation, RpcObservation, TeachingAction, TeachingActionResult, TimelineEvent,
} from '../shared/types.ts';

export interface NodeTarget {
  nodeId: string;
  address?: string;
}

export function pickLeader(nodes: readonly NodeObservation[]): Extract<NodeObservation, { ok: true }> | undefined {
  const valid = nodes.filter((node): node is Extract<NodeObservation, { ok: true }> => node.ok);
  if (!valid.length) return;
  const maxTerm = Math.max(...valid.map(node => node.status.term));
  const leaders = valid.filter(node => node.status.term === maxTerm && node.status.role === 'leader');
  return leaders.length === 1 ? leaders[0] : undefined;
}

export function clusterReader(
  targets: readonly NodeTarget[],
  { timeoutMs = 1000, request = fetch, project, startupWarning, readRpc }: {
    timeoutMs?: number;
    request?: typeof fetch;
    project?: string;
    startupWarning?: string;
    readRpc?: () => Promise<RpcObservation[] | null>;
  } = {},
) {
  async function observe({ nodeId, address }: NodeTarget): Promise<NodeObservation> {
    const fail = (reason: Extract<NodeObservation, { ok: false }>['reason'], httpStatus?: number): NodeObservation =>
      ({ nodeId, ok: false, reason, httpStatus, observedAt: new Date().toISOString() });
    if (!address) return fail('unconfigured');

    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await request(`${address}/internal/raft/status`, { signal });
      if (!response.ok) {
        await response.body?.cancel();
        return fail('http', response.status);
      }
      const status = await response.json() as Partial<RaftStatus>;
      if (status?.nodeId !== nodeId || typeof status.term !== 'number') return fail('invalid-response');
      return { nodeId, ok: true, observedAt: new Date().toISOString(), status: status as RaftStatus };
    } catch {
      return fail(signal.aborted ? 'timeout' : 'unreachable');
    }
  }

  let inFlight: Promise<ClusterObservation> | undefined;
  return () => {
    inFlight ??= Promise.all([Promise.all(targets.map(observe)), readRpc?.()])
      .then(([nodes, recentRpc]) => ({
        nodes, recentRpc, project, sampledAt: new Date().toISOString(), startupWarning,
      }))
      .finally(() => { inFlight = undefined; });
    return inFlight;
  };
}

export function parseTeachingAction(input: unknown): TeachingAction | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  if (raw.kind === 'batch') {
    const count = raw.count === undefined ? 5 : Number(raw.count);
    if (!Number.isInteger(count) || count < 1 || count > 20) return;
    const prefix = typeof raw.prefix === 'string' && raw.prefix.trim() ? raw.prefix.trim() : 'demo/batch';
    return { kind: 'batch', prefix, count };
  }
  if (typeof raw.key !== 'string' || !raw.key.trim()) return;
  const key = raw.key.trim();
  if (raw.kind === 'get' || raw.kind === 'delete') return { kind: raw.kind, key };
  if (raw.kind === 'put' && isScalar(raw.value)) return { kind: 'put', key, value: raw.value };
}

/**
 * 向当前唯一 Leader 发送单次读写删或固定小批量写入，并返回精确的任期和提交水位。
 * 取代了旧版持续后台负载循环与统计，仅用于交互式教学演示。
 */
export async function executeTeachingAction(
  action: TeachingAction,
  { targets, readStatuses, publish, request = fetch }: {
    targets: readonly NodeTarget[];
    readStatuses: () => Promise<ClusterObservation>;
    publish: (event: Omit<TimelineEvent, 'id'>) => void;
    request?: typeof fetch;
  },
): Promise<TeachingActionResult> {
  const started = performance.now();
  const leaderObs = pickLeader((await readStatuses()).nodes);
  const target = leaderObs ? targets.find(item => item.nodeId === leaderObs.nodeId && item.address) : undefined;
  if (!leaderObs || !target?.address) {
    return { ok: false, kind: action.kind, latencyMs: Math.round(performance.now() - started), outcome: 'NO_LEADER' };
  }

  const sendOne = async (op: 'put' | 'get' | 'delete', key: string, value?: unknown) => {
    const url = op === 'get'
      ? `${target.address}/kv?key=${encodeURIComponent(key)}`
      : `${target.address}/kv/${op}`;
    const response = await request(url, {
      method: op === 'get' ? 'GET' : 'POST',
      headers: op === 'get' ? undefined : { 'content-type': 'application/json' },
      body: op === 'get' ? undefined : JSON.stringify(op === 'put' ? { key, value } : { key }),
      signal: AbortSignal.timeout(2500),
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    return { response, body };
  };

  if (action.kind === 'batch') {
    const count = action.count ?? 5;
    const prefix = `${action.prefix ?? 'demo/batch'}/${Date.now().toString(36)}`;
    const replies = await Promise.all(Array.from({ length: count }, (_, i) => sendOne('put', `${prefix}/k${i + 1}`, i + 1)));
    const succeeded = replies.filter(item => item.response.ok).length;
    const after = (await readStatuses()).nodes.find(n => n.ok && n.nodeId === target.nodeId);
    const status = after?.ok ? after.status : leaderObs.status;
    const latencyMs = Math.round(performance.now() - started);
    const ok = succeeded === count;
    publish({
      at: new Date().toISOString(), kind: 'teach.batch', nodes: [target.nodeId],
      term: status.term, key: prefix, op: 'batch',
      commitIndex: status.commitIndex, lastApplied: status.lastApplied,
      label: `批量 PUT ${succeeded}/${count} · ${prefix} · ${latencyMs}ms`,
      raw: { action, prefix, count, succeeded, leader: target.nodeId, term: status.term, commitIndex: status.commitIndex },
    });
    return {
      ok, kind: 'batch', leader: target.nodeId, term: status.term,
      commitIndex: status.commitIndex, lastApplied: status.lastApplied,
      latencyMs, key: prefix, count, outcome: ok ? `stored ${succeeded}/${count}` : `partial ${succeeded}/${count}`,
    };
  }

  const { response, body } = await sendOne(action.kind, action.key, action.kind === 'put' ? action.value : undefined);
  const latencyMs = Math.round(performance.now() - started);
  const after = (await readStatuses()).nodes.find(n => n.ok && n.nodeId === target.nodeId);
  const status = after?.ok ? after.status : leaderObs.status;
  const result = (body.result ?? {}) as Record<string, unknown>;
  const outcome = !response.ok
    ? String(body.error ?? `HTTP ${response.status}`)
    : action.kind === 'put' ? 'stored'
      : action.kind === 'delete' ? (result.deleted ? 'deleted' : 'absent')
        : (result.found ? 'found' : 'absent');
  publish({
    at: new Date().toISOString(), kind: 'teach.op', nodes: [target.nodeId],
    term: status.term, key: action.key, op: action.kind,
    commitIndex: status.commitIndex, lastApplied: status.lastApplied,
    label: `${action.kind.toUpperCase()} ${action.key} · ${outcome} · ${latencyMs}ms`,
    raw: { action, leader: target.nodeId, status: response.status, outcome, result, term: status.term, commitIndex: status.commitIndex },
  });
  return {
    ok: response.ok, kind: action.kind, leader: target.nodeId, term: status.term,
    commitIndex: status.commitIndex, lastApplied: status.lastApplied,
    latencyMs, key: action.key, outcome,
    ...(action.kind === 'get' && typeof result.found === 'boolean' ? { found: result.found, value: result.value as never } : {}),
  };
}
