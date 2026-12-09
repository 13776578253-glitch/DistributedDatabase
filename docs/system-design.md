# 系统设计：架构、协议不变量与数据流

本文描述系统的模块划分、数据所有权、核心状态机流程及已知失效边界。实验命令与正式判定见 [实验清单](experiments.md)。

---

## 1. 设计原则与边界约束

1. **核心与外围物理隔离**：根项目零运行时第三方依赖（`package.json` 中 `dependencies` 为空），仅使用 Node.js 24 原生能力（`node:http`、`node:sqlite`、`node:crypto`）。可视化控制台下沉为独立 pnpm 子包 `console/`，不参与任何共识决策或事务提交。
2. **协议核心与 I/O 解耦**：`src/raft/core/` 和 `src/transaction/core/` 为纯同步状态机，支持可控消息调度下的确定性单元测试；SQLite、WAL 文件刷盘、HTTP 网络与 Docker 故障编排均封装在外层适配器与 `scripts/` 中。
3. **标识空间严格隔离**：Raft `term`、Raft `logIndex`、事务 `commitSeq`、WAL `lsn` 与实验 `operationId` 分属独立生命周期，互不混用。
4. **明确非目标**：不实现跨 Raft 分片的分布式两阶段提交（2PC）与通用 SQL 解析器；Raft 共识组与单节点 MVCC 事务引擎分别独立验证各自的提交与恢复边界。

---

## 2. 模块所有权

```mermaid
flowchart TB
  Contracts["src/contracts/<br/>history · raft · transaction"]
  Raft["src/raft/<br/>core · adapters · api · main"]
  Txn["src/transaction/<br/>core · storage · api · main"]
  Verify["src/verification/<br/>linearizability · dependency-graph · invariants"]
  Scripts["scripts/<br/>compose · experiment · verify-repo"]
  Console["console/ (可选独立子包)<br/>shared · server · web"]

  Raft --> Contracts
  Txn --> Contracts
  Verify --> Contracts
  Scripts --> Contracts
  Scripts --> Verify
  Console -.->|只读 HTTP / 日志 / evidence| Raft
  Console -.->|只读 HTTP| Txn
  Console -.->|复用契约| Contracts
```

| 模块 | 目录 | 拥有状态 | 核心约束 |
| --- | --- | --- | --- |
| 共享契约 | `src/contracts/` | 无状态 | 仅定义跨模块接口与纯校验函数，禁止引用实现目录 |
| Raft Core | `src/raft/core/` | `term`、`votedFor`、日志、快照元数据、`commitIndex`、成员配置 | 纯同步状态机，无异步 I/O |
| Raft 适配与入口 | `src/raft/{adapters,api,main.ts}` | SQLite 日志/快照文件、HTTP 传输、5ms 写批队列、确定性种子 `RAFT_SEED` | 持久化顺序严格早于网络应答 |
| 事务核心 | `src/transaction/core/` | 活动事务表、具名锁、MVCC 多版本链、`commitSeq` | RC 按读时水位取版本；SI 按 `begin` 快照取版本 |
| 事务存储与恢复 | `src/transaction/storage/` | 追加式 JSONL WAL、SQLite 版本表、检查点与恢复报告 | WAL 落盘先于状态物化；Undo 写 CLR 保证崩溃幂等 |
| 一致性验证 | `src/verification/` | 离线搜索状态与依赖图 | 只读消费历史；证据不足时返回 `INCONCLUSIVE` |
| 教学控制台 | `console/` | 进程内只读采样缓存与单槽作业互斥 | 物理删除 `console/` 后核心编译、单测、实验零受影响 |

---

## 3. 核心数据结构与不变量

| 数据结构 | 所在文件 | 核心不变量 |
| --- | --- | --- |
| `HardState` | `src/raft/core/types.ts` | `term` 单调不减；同任期内 `votedFor` 至多投给一名候选者；落盘成功后才回复 `RequestVote` |
| `RaftLog` | `src/raft/core/log.ts` | 同一绝对索引与同一 `term` 唯一确定日志内容；快照截断保留 `snapshotIndex/snapshotTerm` 边界 |
| `Membership` | `src/contracts/raft.ts` | 联合配置（`voters` + `next`）下选举与提交必须同时满足旧组与新组双多数派 |
| `ClientReply` | `src/raft/core/types.ts` | `NOT_LEADER` 未执行；`NO_QUORUM` 读未确认；`UNKNOWN_OUTCOME` 写结果未知，必须保留为不确定态 |
| `WalRecord` | `src/transaction/storage/wal.ts` | 全局单调 `lsn`；`prevLsn` 串联同一事务反向撤销链；`CLR` 记录 `undoneLsn` 与 `undoNextLsn` |
| `VersionData` | `src/contracts/transaction.ts` | 墓碑（`tombstone: true`）与未写入在对外读结果中均表现为 `found: false`，与 `value: null` 严格区分 |
| `ExperimentResult` | `src/contracts/history.ts` | 判定仅允许 `PASS` / `FAIL` / `INCONCLUSIVE`，所有断言附带原始证据细节 |

---

## 4. 关键协议流程

### 4.1 Raft 写提交与持久化顺序

```mermaid
sequenceDiagram
  participant C as Client
  participant L as Leader
  participant LS as Leader SQLite
  participant F as Followers
  C->>L: POST /kv/put 或 /kv/delete
  L->>LS: 同步写入本任期日志条目（事务提交）
  L->>F: AppendEntries(term, prevLogIndex, entries)
  F->>F: 校验前序匹配并落盘（截断冲突后缀）
  F-->>L: AppendReply(success=true)
  Note over L: 当前任期条目达到多数派 matchIndex
  L->>L: 推进 commitIndex 并按序 apply 到状态机
  L-->>C: 200 OK (stored / deleted)
  L->>F: 后续 AppendEntries 广播 leaderCommit
```

- **跨任期提交安全**：新 Leader 只能通过提交**当前任期**条目（含当选后的 `no-op`）间接提交旧任期日志，避免图 8 覆盖已提交条目（由 `R04` 与单元测试验证）。
- **线性一致读（ReadIndex）**：Leader 在本任期 `no-op` 应用后，通过一轮多数派心跳确认仍为有效主节点，待 `lastApplied >= readIndex` 后返回当前值，不追加日志条目。

### 4.2 MVCC 隔离与 ARIES 三阶段崩溃恢复

```mermaid
flowchart LR
  A["1. Analysis 分析<br/>自最近 CHECKPOINT 扫描 WAL<br/>识别 winners 与未提交 losers"] --> B["2. Redo 重做<br/>自 redoStartLsn 重放所有已落盘 UPDATE/CLR<br/>恢复崩溃瞬间物化状态"]
  B --> C["3. Undo / CLR 撤销<br/>沿 losers 的 prevLsn 逆序回滚<br/>每撤销一条先写 CLR 再删版本"]
```

- **RC vs SI**：RC 每次读使用当前最新 `commitSeq`；SI 在事务 `begin` 固定 `snapshotSeq`，避免不可重复读，但无锁跨键更新仍会出现写偏斜（`T02` 与 `V03` 复现，并对照具名锁串行化修复）。
- **恢复中途再次崩溃幂等**：Undo 阶段每写一条 `CLR(undoneLsn, undoNextLsn)` 即刷盘；若此时再次 `SIGKILL`，下次启动 Redo 重放该 CLR 并直接跳至 `undoNextLsn`，不产生重复回滚（由 `T03` 验证）。

### 4.3 离线一致性验证

- **线性化搜索（`V01`）**：基于单调纳秒时间戳 `[invocationNs, responseNs]` 构建并发偏序，按 Key 分片执行回溯状态搜索；允许 `unknown` 结果走“生效 / 未生效”双分支；超限或证据缺失时输出 `INCONCLUSIVE`。
- **依赖图判环（`V02`）**：由事务访问轨迹与版本序构建有向边 `WW`（写-写）、`WR`（写-读）、`RW`（读-写反依赖），执行 DFS 环检测并输出具体环路节点与冲突键。
- **业务不变量（`V03`）**：按 `commitSeq` 重放已提交版本演化，检查“任意提交边界至少 1 名值班医生在岗”约束，精准定位首次违背约束的事务与提交号。

---

## 5. 已知失效与可观测边界

- **应用层分区 vs 内核级分区**：`R02` 通过 `/internal/raft/fault/links` 双向阻断节点间 Raft RPC 模拟 3–2 分区，便于宿主机同时观测分区两侧状态；不模拟 TCP 半开或磁盘静默位翻转。
- **确定性种子**：Raft 容器默认注入 `RAFT_SEED=20261026`（按节点 ID 派生独立伪随机流），用于提升课程实验复现一致性；生产部署可通过环境变量覆盖。
- **教学控制台定位**：`console/` 采用轮询采样（默认 1.8s，故障任务期间自动切换 350ms）与容器 stdout 日志流（SSE）呈现协议过程，属于教学观测工具而非高可用运维平台。
