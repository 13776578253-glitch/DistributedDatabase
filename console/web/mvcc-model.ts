/**
 * Pure projection models for MVCC version chains and T01–T03 evidence WAL extraction.
 */
import type { ConsoleWalRecord, RecoveryReport, RunDetail } from '../shared/types.ts';

export interface ChainNode {
  versionId: string;
  key: string;
  txnId: string;
  lsn: number;
  label: string;
  state: 'committed' | 'pending' | 'undone';
  commitSeq?: number;
}

export function buildVersionChains(records: readonly ConsoleWalRecord[]): Map<string, ChainNode[]> {
  const commitMap = new Map<string, number>();
  const aborted = new Set<string>();
  const undone = new Set<string>();
  for (const r of records) {
    if (r.type === 'COMMIT' && r.txnId && r.commitSeq !== undefined) commitMap.set(r.txnId, r.commitSeq);
    if ((r.type === 'ABORT' || (r.type === 'END' && r.outcome === 'aborted')) && r.txnId) aborted.add(r.txnId);
    if (r.type === 'CLR' && r.versionId) undone.add(r.versionId);
  }
  const byKey = new Map<string, ChainNode[]>();
  for (const r of records) {
    if (r.type !== 'UPDATE' || !r.key || !r.versionId || !r.txnId) continue;
    const commitSeq = commitMap.get(r.txnId);
    const state: ChainNode['state'] = commitSeq !== undefined ? 'committed'
      : (undone.has(r.versionId) || aborted.has(r.txnId)) ? 'undone' : 'pending';
    const label = r.after?.tombstone ? '☠ DEL' : JSON.stringify(r.after?.value ?? null);
    const list = byKey.get(r.key) ?? [];
    list.push({ versionId: r.versionId, key: r.key, txnId: r.txnId, lsn: r.lsn, label, state, commitSeq });
    byKey.set(r.key, list);
  }
  return byKey;
}

function recoveryScore(r: RecoveryReport): number {
  return r.redoLsns.length + r.undoneLsns.length * 2 + r.winners.length + r.losers.length + (r.checkpointLsn !== null ? 2 : 0);
}

/** 从 T01–T03 真实实验证据中提取完整 WAL 记录与最具信息量的 ARIES 恢复报告。 */
export function extractEvidenceTransaction(detail?: RunDetail): { wal: ConsoleWalRecord[]; recovery?: RecoveryReport } {
  if (!detail) return { wal: [] };
  let wal: ConsoleWalRecord[] = [];
  let recovery: RecoveryReport | undefined;
  let bestScore = -1;
  const histories: Array<{
    txnId: string; status?: string; commitSeq?: number;
    accesses?: Array<{ kind: string; key: string; createdVersionId?: string; data?: { tombstone: boolean; value?: unknown } }>;
  }> = [];

  for (const ev of detail.events) {
    const raw = ev.raw as { kind?: string; details?: Record<string, unknown> } | undefined;
    const d = raw?.details;
    if (!d) continue;
    if (raw.kind === 'http-response' && d.path === '/internal/txn/wal' && Array.isArray(d.result)) {
      if (d.result.length >= wal.length) wal = d.result as ConsoleWalRecord[];
    } else if (raw.kind === 'crashed-wal' && typeof d.rawWal === 'string' && wal.length === 0) {
      wal = d.rawWal.split(/\r?\n/).filter(Boolean).flatMap(line => {
        try { return [JSON.parse(line) as ConsoleWalRecord]; } catch { return []; }
      });
    } else if (raw.kind === 'http-response' && d.path === '/internal/txn/recovery' && d.result && typeof d.result === 'object') {
      const candidate = d.result as RecoveryReport;
      const score = recoveryScore(candidate);
      if (score >= bestScore) { recovery = candidate; bestScore = score; }
    } else if (raw.kind === 'http-response' && d.result && typeof d.result === 'object' && 'history' in (d.result as Record<string, unknown>)) {
      const h = (d.result as { history?: (typeof histories)[number] }).history;
      if (h?.txnId) histories.push(h);
    }
  }

  // 若无 WAL 端点快照（如 T02 隔离级别测试），按真实 txn history 投影出版本链记录。
  if (!wal.length && histories.length) {
    let lsn = 1;
    for (const h of histories) {
      wal.push({ lsn: lsn++, prevLsn: null, type: 'BEGIN', txnId: h.txnId });
      for (const a of h.accesses ?? []) {
        if (a.kind !== 'write' || !a.createdVersionId) continue;
        wal.push({
          lsn: lsn++, prevLsn: lsn - 2, type: 'UPDATE', txnId: h.txnId, key: a.key,
          versionId: a.createdVersionId, after: a.data as ConsoleWalRecord['after'],
        });
      }
      if (h.status === 'committed') wal.push({ lsn: lsn++, prevLsn: lsn - 2, type: 'COMMIT', txnId: h.txnId, commitSeq: h.commitSeq });
      else if (h.status === 'aborted') wal.push({ lsn: lsn++, prevLsn: lsn - 2, type: 'ABORT', txnId: h.txnId });
    }
  }
  return { wal, recovery };
}
