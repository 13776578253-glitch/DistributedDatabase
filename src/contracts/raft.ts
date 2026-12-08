/**
 * Shared Raft identity and configuration shapes used across the core,
 * scripts, and optional observation tooling.
 */
export type Role = 'follower' | 'candidate' | 'leader';

/** next 存在时为联合配置，旧组与新组独立计算多数派。 */
export type Configuration = {
  voters: readonly string[];
  next?: readonly string[];
};

export type Membership = {
  index: number;
  configuration: Configuration;
};

/** 节点对外暴露的只读状态快照形状。 */
export interface RaftStatus {
  nodeId: string;
  role: Role;
  term: number;
  leader: string | null;
  commitIndex: number;
  lastApplied: number;
  logLength: number;
  ready: boolean;
  committedDigest: string;
  appliedDigest?: string;
  committedTerm?: number;
  snapshotIndex?: number;
  snapshotTerm?: number;
  retainedEntries?: number;
  voter?: boolean;
  membership?: Membership;
  appliedMembership?: Membership;
}
