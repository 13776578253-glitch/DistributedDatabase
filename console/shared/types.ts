/**
 * Shared typed contracts for the optional teaching console (server + web).
 * Lives strictly inside console/ so removing console/ leaves core unaffected.
 */
import type { ExperimentId, ExperimentResult, RunnableExperiment, Scalar } from '../../src/contracts/history.ts';
import type { RaftStatus, Role } from '../../src/contracts/raft.ts';
import type { VersionData } from '../../src/contracts/transaction.ts';

export type { ExperimentId, ExperimentResult, RaftStatus, Role, RunnableExperiment, Scalar };

export type NodeFailure = 'unconfigured' | 'timeout' | 'unreachable' | 'http' | 'invalid-response';

export type NodeObservation = { nodeId: string; observedAt: string } & (
  | { ok: true; status: RaftStatus }
  | { ok: false; reason: NodeFailure; httpStatus?: number }
);

export interface RpcObservation {
  at: string;
  rpcId?: string;
  from: string;
  to: string;
  kind: 'vote' | 'append' | 'snapshot' | 'read-index';
  term: number;
  accepted: boolean;
  entriesCount?: number;
  op?: string;
}

export interface ClusterObservation {
  sampledAt: string;
  project?: string;
  nodes: NodeObservation[];
  startupWarning?: string;
  recentRpc?: RpcObservation[] | null;
}

export interface TimelineEntry {
  index: number;
  key?: string;
  value?: Scalar;
  type?: string;
}

export interface TimelineEvent {
  id: string;
  at: string;
  kind: string;
  nodes: string[];
  term?: number;
  accepted?: boolean;
  rpcId?: string;
  indexes?: [number, number];
  entries?: TimelineEntry[];
  key?: string;
  op?: string;
  commitIndex?: number;
  lastApplied?: number;
  label: string;
  raw?: unknown;
}

export interface RunSummary {
  experimentId: ExperimentId;
  runId: string;
  startedAt: string;
  status: ExperimentResult['status'];
}

export interface RunDetail {
  result: ExperimentResult;
  metadata: unknown;
  events: TimelineEvent[];
  invalidLines: number;
  files: string[];
}

export type TeachingAction =
  | { kind: 'put'; key: string; value: Scalar }
  | { kind: 'get'; key: string }
  | { kind: 'delete'; key: string }
  | { kind: 'batch'; prefix?: string; count?: number };

export interface TeachingActionResult {
  ok: boolean;
  kind: TeachingAction['kind'];
  leader?: string;
  term?: number;
  commitIndex?: number;
  lastApplied?: number;
  latencyMs: number;
  key?: string;
  count?: number;
  outcome: string;
  value?: Scalar;
  found?: boolean;
}

export type ConsoleJobAction =
  | { kind: 'experiment'; experimentId: RunnableExperiment }
  | { kind: 'restart-node'; nodeId: string };

export interface ConsoleJob {
  id: string;
  action: ConsoleJobAction;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  runId?: string;
  verdict?: ExperimentResult['status'];
  error?: string;
}

export interface TransactionStatus {
  commitSeq: number;
  active: string[];
  pending: number;
  committed: number;
  appliedLsn: number;
  lastLsn: number;
}

export interface ConsoleWalRecord {
  lsn: number;
  prevLsn: number | null;
  type: string;
  txnId?: string;
  key?: string;
  versionId?: string;
  commitSeq?: number;
  after?: VersionData;
  outcome?: 'committed' | 'aborted';
  undoneLsn?: number;
  undoNextLsn?: number | null;
  beginLsn?: number;
  appliedLsn?: number;
}

export interface RecoveryReport {
  checkpointLsn: number | null;
  analysisStartLsn: number;
  redoStartLsn: number;
  redoLsns: number[];
  undoneLsns: number[];
  winners: string[];
  losers: string[];
}

export interface VerificationEdge {
  kind: 'WW' | 'WR' | 'RW';
  from: string;
  to: string;
  key: string;
  priorVersionId?: string;
  observedVersionId?: string | null;
  nextVersionId?: string;
}

export interface VerificationDetails {
  status?: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reason?: string;
  states?: number;
  checked?: number;
  witnesses?: { key: string; order: string[]; omitted?: string[] }[];
  counterexample?: {
    key: string;
    prefix?: string[];
    mismatches?: { operationId: string; expected: unknown; observed: unknown }[];
  };
  nodes?: string[];
  edges?: VerificationEdge[];
  cycle?: VerificationEdge[];
  violation?: { txnId: string; commitSeq: number; actual: number; required: number };
}
