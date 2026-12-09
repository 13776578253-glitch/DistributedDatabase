/** Unit tests for the optional console server and pure view projection models. */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { clusterReader, executeTeachingAction, parseTeachingAction, pickLeader } from '../server/cluster.ts';
import { liveEvents, parseContainerLine } from '../server/events.ts';
import { evidenceReader } from '../server/evidence.ts';
import { parseJobAction } from '../server/jobs.ts';
import type { RaftStatus, TimelineEvent } from '../shared/types.ts';
import { buildRoleSegments, buildWriteTrace, groupAppendRpc, placeMembers } from '../web/raft-model.ts';
import { buildVersionChains, extractEvidenceTransaction } from '../web/mvcc-model.ts';

function status(overrides: Partial<RaftStatus> & { nodeId: string }): RaftStatus {
  return {
    role: 'follower', term: 2, leader: 'raft-1', commitIndex: 4, lastApplied: 4,
    logLength: 4, ready: false, committedDigest: 'a'.repeat(64), ...overrides,
  };
}

describe('console server', () => {
  it('parses structured rpcId, accepted, and raft.client.write log lines directly', () => {
    const rpc = parseContainerLine('2026-12-06T08:00:00.000Z {"kind":"raft.rpc","rpcId":"raft-1-7","from":"raft-1","to":"raft-2","accepted":true,"request":{"kind":"append","term":3,"prevLogIndex":2,"entries":[{"term":3,"command":{"type":"put","key":"demo/k1","value":1}}]},"reply":{"kind":"append","term":3,"success":true}}');
    expect(rpc?.event).toMatchObject({
      kind: 'append', nodes: ['raft-1', 'raft-2'], term: 3, accepted: true, rpcId: 'raft-1-7', indexes: [3, 3], key: 'demo/k1',
    });
    expect(rpc?.rpc).toMatchObject({ rpcId: 'raft-1-7', accepted: true, kind: 'append' });

    const write = parseContainerLine('2026-12-06T08:00:01.000Z {"kind":"raft.client.write","nodeId":"raft-1","op":"put","key":"demo/k1","term":3,"commitIndex":3,"lastApplied":3}');
    expect(write?.event).toMatchObject({ kind: 'raft.client.write', nodes: ['raft-1'], key: 'demo/k1', commitIndex: 3 });
  });

  it('picks the unique highest-term leader and executes single/batch teaching actions', async () => {
    const nodes = [
      { nodeId: 'raft-1', ok: true as const, observedAt: '2026-12-06T08:00:00Z', status: status({ nodeId: 'raft-1', role: 'leader', term: 3, ready: true, commitIndex: 5, lastApplied: 5 }) },
      { nodeId: 'raft-2', ok: true as const, observedAt: '2026-12-06T08:00:00Z', status: status({ nodeId: 'raft-2', role: 'leader', term: 2 }) },
    ];
    expect(pickLeader(nodes)?.nodeId).toBe('raft-1');
    expect(parseTeachingAction({ kind: 'put', key: 'k', value: 1 })).toEqual({ kind: 'put', key: 'k', value: 1 });
    expect(parseTeachingAction({ kind: 'batch' })).toEqual({ kind: 'batch', prefix: 'demo/batch', count: 5 });
    expect(parseJobAction({ kind: 'experiment', experimentId: 'R01' })).toEqual({ kind: 'experiment', experimentId: 'R01' });

    const published: Omit<TimelineEvent, 'id'>[] = [];
    const req = vi.fn(async () => Response.json({ ok: true, result: { stored: true } }));
    const res = await executeTeachingAction({ kind: 'put', key: 'demo/k1', value: 42 }, {
      targets: [{ nodeId: 'raft-1', address: 'http://127.0.0.1:18081' }],
      readStatuses: async () => ({ sampledAt: '2026-12-06T08:00:00Z', nodes }),
      publish: e => published.push(e),
      request: req as unknown as typeof fetch,
    });
    expect(res).toMatchObject({ ok: true, leader: 'raft-1', term: 3, commitIndex: 5, outcome: 'stored' });
    expect(published).toHaveLength(1);
    expect(published[0].kind).toBe('teach.op');
  });

  it('samples cluster members independently and deduplicates live log windows', async () => {
    const read = clusterReader(
      [{ nodeId: 'raft-1', address: 'http://127.0.0.1:18081' }, { nodeId: 'raft-2' }],
      { request: (async () => Response.json(status({ nodeId: 'raft-1', role: 'leader', ready: true }))) as unknown as typeof fetch },
    );
    const obs = await read();
    expect(obs.nodes[0].ok).toBe(true);
    expect(obs.nodes[1]).toMatchObject({ ok: false, reason: 'unconfigured' });

    let t = 1000;
    const feed = liveEvents(['raft-1', 'raft-2'], {
      now: () => t,
      read: async () => '2026-12-06T08:00:00.000Z {"kind":"raft.role","nodeId":"raft-1","role":"leader","term":2}\n',
    });
    await feed.refresh();
    t = 2500;
    await feed.refresh();
    feed.close();
  });

  it('reads whitelisted Evidence files safely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'console-ev-'));
    try {
      const runId = '2026-12-06T08-00-00.000Z--abcd1234';
      const runDir = join(dir, 'R01', runId);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, 'result.json'), JSON.stringify({
        experimentId: 'R01', runId, startedAt: '2026-12-06T08:00:00.000Z',
        status: 'PASS', assertionResults: [], evidencePaths: ['result.json'],
      }));
      const reader = evidenceReader(dir);
      expect(await reader.list()).toHaveLength(1);
      expect(await reader.file('R01', runId, '../secret')).toBeUndefined();
      expect((await reader.detail('R01', runId))?.result.status).toBe('PASS');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('console web models', () => {
  it('places unique highest-term leader at star center and derives structured write traces', () => {
    const placed = placeMembers(['raft-1', 'raft-2', 'raft-3'], [
      status({ nodeId: 'raft-1', role: 'follower', term: 3 }),
      status({ nodeId: 'raft-2', role: 'leader', term: 3, ready: true }),
    ]);
    expect(placed.leader?.nodeId).toBe('raft-2');
    expect(placed.points.get('raft-2')).toEqual({ x: 50, y: 50 });

    const events: TimelineEvent[] = [
      { id: '1', at: '2026-12-06T08:00:00.100Z', kind: 'append', nodes: ['raft-2', 'raft-1'], term: 3, accepted: true, indexes: [5, 5], entries: [{ index: 5, type: 'put', key: 'k1', value: 1 }], label: 'AppendEntries' },
      { id: '2', at: '2026-12-06T08:00:00.120Z', kind: 'append', nodes: ['raft-2', 'raft-3'], term: 3, accepted: false, indexes: [5, 5], entries: [{ index: 5, type: 'put', key: 'k1', value: 1 }], label: 'AppendEntries' },
      { id: '3', at: '2026-12-06T08:00:00.150Z', kind: 'raft.client.write', nodes: ['raft-2'], term: 3, op: 'put', key: 'k1', commitIndex: 5, lastApplied: 5, label: 'PUT k1' },
    ];
    expect(groupAppendRpc(events)).toHaveLength(1);
    const trace = buildWriteTrace(events, events[2]);
    expect(trace).toMatchObject({ key: 'k1', leader: 'raft-2', term: 3, index: 5, accepted: ['raft-1'], rejected: ['raft-3'] });

    // GET 走 ReadIndex 只读路径，不应复用上一次 PUT 的复制组。
    const readEv: TimelineEvent = {
      id: '4', at: '2026-12-06T08:00:00.200Z', kind: 'teach.op', nodes: ['raft-2'], term: 3, op: 'get', key: 'k1',
      commitIndex: 5, label: 'GET k1', raw: { result: { found: true, value: 1 }, outcome: 'found' },
    };
    expect(buildWriteTrace([...events, readEv], readEv)).toMatchObject({ op: 'get', readOnly: true, found: true, value: 1, accepted: [] });

    // 历史回放 raft.status 快照应正确投影出主从角色段，而非全部标红离线。
    const statusEv: TimelineEvent = {
      id: '10', at: '2026-12-08T09:31:13.579Z', kind: 'raft.status', nodes: ['raft-1', 'raft-2'], label: 'ready',
      raw: { details: { nodes: [{ nodeId: 'raft-1', role: 'leader', term: 873 }, { nodeId: 'raft-2', role: 'follower', term: 873 }] } },
    };
    const segs = buildRoleSegments([statusEv], ['raft-1', 'raft-2'], [Date.parse(statusEv.at), Date.parse(statusEv.at) + 2000], {
      sampledAt: new Date(Date.parse(statusEv.at) + 1500).toISOString(),
      nodes: [
        { nodeId: 'raft-1', ok: true, observedAt: '', status: status({ nodeId: 'raft-1', role: 'leader', term: 873, ready: true }) },
        { nodeId: 'raft-2', ok: true, observedAt: '', status: status({ nodeId: 'raft-2', role: 'follower', term: 873 }) },
      ],
    });
    // 相同角色与任期的采样应合并为单条连续段，不产生右侧切块。
    expect(segs.filter(s => s.nodeId === 'raft-1')).toHaveLength(1);
    expect(segs.find(s => s.nodeId === 'raft-1')?.role).toBe('leader');
    expect(segs.filter(s => s.nodeId === 'raft-2')).toHaveLength(1);
    expect(segs.find(s => s.nodeId === 'raft-2')?.role).toBe('follower');
  });

  it('extracts WAL records and recovery report from T01 evidence runs for MVCC chains', () => {
    const extracted = extractEvidenceTransaction({
      result: { experimentId: 'T01', runId: 'r1', startedAt: '', status: 'PASS', assertionResults: [], evidencePaths: [] },
      metadata: {}, invalidLines: 0, files: [],
      events: [
        {
          id: 'e1', at: '', kind: 'http-response', nodes: [], label: '',
          raw: {
            kind: 'http-response',
            details: {
              path: '/internal/txn/wal',
              result: [
                { lsn: 1, prevLsn: null, type: 'BEGIN', txnId: 'txn-1' },
                { lsn: 2, prevLsn: 1, type: 'UPDATE', txnId: 'txn-1', key: 'x', versionId: 'txn-1:1', after: { tombstone: false, value: 'ok' } },
                { lsn: 3, prevLsn: 2, type: 'COMMIT', txnId: 'txn-1', commitSeq: 1 },
                { lsn: 4, prevLsn: null, type: 'UPDATE', txnId: 'txn-2', key: 'x', versionId: 'txn-2:1', after: { tombstone: false, value: 'bad' } },
                { lsn: 5, prevLsn: 4, type: 'CLR', txnId: 'txn-2', versionId: 'txn-2:1', undoneLsn: 4, undoNextLsn: null },
              ],
            },
          },
        },
        {
          id: 'e2', at: '', kind: 'http-response', nodes: [], label: '',
          raw: {
            kind: 'http-response',
            details: {
              path: '/internal/txn/recovery',
              result: { checkpointLsn: null, analysisStartLsn: 1, redoStartLsn: 1, redoLsns: [], undoneLsns: [4], winners: [], losers: ['txn-2'] },
            },
          },
        },
      ],
    });
    expect(extracted.wal).toHaveLength(5);
    expect(extracted.recovery?.losers).toEqual(['txn-2']);
    const chains = buildVersionChains(extracted.wal);
    expect(chains.get('x')?.map(n => n.state)).toEqual(['committed', 'undone']);
  });
});
