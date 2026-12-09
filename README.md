# Distributed Database

分布式数据库课程设计实现与实验平台。项目围绕三个可独立验收、可证伪、可追溯的核心方向构建，并配套一个物理隔离、可整目录移除的教学可视化控制台：

- **方向 1 · Raft 共识与日志复制**（`src/raft/`）：五节点 Raft KV 存储集群，完整实现任期选举、多数派日志复制、SQLite 持久化、写请求批提交、ReadIndex 线性一致读（含 `safe-follower` / `stale` 读语义对比）、日志快照压缩（`InstallSnapshot`）与联合共识成员变更。
- **方向 3 · MVCC 事务隔离与 ARIES 崩溃恢复**（`src/transaction/`）：单节点多版本事务引擎，支持 Read Committed（RC）与 Snapshot Isolation（SI）隔离级别、值班医生写偏斜（Write Skew）复现及具名锁串行修复、追加式 JSONL 预写日志（WAL）、模糊检查点与 Analysis / Redo / Undo（CLR）三阶段幂等崩溃恢复。
- **方向 4 · 离线一致性验证器**（`src/verification/`）：只读消费实验归档中的客户端历史与事务版本记录，独立执行寄存器线性化回溯搜索、事务依赖图（WW / WR / RW）建边判环与业务不变量检查，输出带可复核 Witness / Counterexample 的结构化结论。
- **可选教学可视化台**（`console/`）：独立 pnpm workspace 子包（React + Vite + 单进程只读观测），通过只读 HTTP / 容器日志 / `evidence/` 归档呈现拓扑、复制泳道、版本链与依赖图。**即使物理删除整个 `console/` 目录，核心代码仍保持零运行时依赖，可独立完成编译、单元测试与全部容器实验验收。**

---

## 团队成员与模块分工

| 角色 | 成员 | 负责方向与核心目录 | 交付成果与验收证据 |
| --- | --- | --- | --- |
| **成员 A** | **陈清源** | 工程底座、共享契约、方向 1 Raft 核心与四项扩展（`src/contracts/`、`src/raft/`、`scripts/`） | 5 节点 Raft KV 集群、SQLite 持久化、批提交 / Follower Read / 快照 / 联合共识、35 项单测与 15 组正式容器证据（`SMOKE`、`R01–R04`、`E0–E4B`） |
| **成员 B** | **步星辰** | 方向 3 MVCC 事务引擎、WAL 与 ARIES 三阶段恢复（`src/transaction/`、`compose.transaction.yaml`） | MVCC 多版本链、RC / SI 隔离与具名锁对照、JSONL WAL + 模糊检查点 + CLR 幂等续撤、21 项单测与 4 组 `SIGKILL` 原卷重启证据（`T01–T03`） |
| **成员 C** | **唐浩力** | 方向 4 离线一致性验证器、可选教学控制台与文档收束（`src/verification/`、`console/`、`docs/`） | 线性化搜索 / 依赖图判环 / 业务不变量验证器、10 项单测与 6 组正反例证据（`V01–V03`）、独立可视化台（6 项单测）及系统文档 |

---

## 系统架构与目录边界

```mermaid
flowchart LR
  CLI["CLI / 实验编排<br/>scripts/"] --> Raft["五节点 Raft KV<br/>src/raft/"]
  CLI --> Txn["单节点 MVCC 事务<br/>src/transaction/"]
  Raft --> RDB[("节点独立 SQLite")]
  Txn --> TDB[("JSONL WAL + SQLite")]
  CLI -->|只增归档| EV["evidence/<ID>/<Run>/"]
  EV --> Verify["离线一致性验证器<br/>src/verification/"]
  Raft -.->|只读状态与日志| Console["可选教学可视化台<br/>console/ (独立子包)"]
  Txn -.->|只读状态| Console
  EV -.->|只读回放| Console
```

| 路径 | 所属方向 | 职责与依赖边界 |
| --- | --- | --- |
| `src/contracts/` | 共享契约 | 纯数据类型与边界校验（`history.ts` / `raft.ts` / `transaction.ts`），严禁反向依赖任何实现层 |
| `src/raft/` | 方向 1 | 纯同步协议状态机（`core/`）、SQLite 持久化与 HTTP 传输（`adapters/`）、KV HTTP API（`api/`） |
| `src/transaction/` | 方向 3 | MVCC 事务核心（`core/`）、JSONL WAL / 检查点 / ARIES 恢复与 SQLite 物化（`storage/`）、HTTP API（`api/`） |
| `src/verification/` | 方向 4 | 寄存器线性化检查、WW / WR / RW 依赖图判环、值班医生不变量校验，绝不修改存储引擎状态 |
| `scripts/` | 实验编排 | 纯 CLI 集群启停、真实容器 `SIGKILL` 与 RPC 分区注入、证据归档与合规门禁（`verify-repo.mjs`） |
| `tests/` | 核心单测 | 68 项核心确定性与持久化恢复测试（合约 2 + Raft 35 + 事务 21 + 验证 10），不依赖 `console/` |
| `evidence/` | 形式化证据 | 25 组真实实验归档（Raft 15 组 + 事务 4 组 + 验证 6 组），只增不改、附带完整日志与判定 |
| `console/` | 可选前端 | 独立 workspace 子包，单向依赖核心契约，CI 自动验证删除 `console/` 后核心仍全部通过 |
| `docs/` | 技术文档 | 系统设计、实验清单、Raft 扩展说明与架构选型对比 |

> 2026 版课程设计完整 LaTeX 报告源码、矢量配图及编译版 PDF 存放在独立分支 [`report`](https://github.com/13776578253-glitch/DistributedDatabase/tree/report)（`report-2026/`），与 `main` 代码分支解耦，避免文档产物干扰代码 CI。

---

## 快速开始

### 1. 环境要求

| 依赖 | 版本要求 | 说明 |
| --- | --- | --- |
| Node.js | `24.21.0`（见 `.node-version`） | 直接运行 TypeScript 源码与内置 `node:sqlite`（核心零运行时依赖） |
| pnpm | `11.25.0` | 工作区依赖管理与统一脚本入口 |
| Docker | Docker Engine / Desktop（含 `docker compose`） | 运行 5 节点 Raft 容器集群、事务容器与真实故障注入实验 |

### 2. 安装与基线自检

```bash
pnpm install --frozen-lockfile
node scripts/verify-repo.mjs   # 校验目录清洁度、零运行时依赖、单向解耦与 25 组证据完整性
pnpm typecheck                 # 核心 TypeScript 严格类型检查
pnpm test                      # 运行全部 68 项核心单元测试
```

### 3. 运行核心实验（无需前端）

```bash
# 1) 构建镜像、启动 5 节点 Raft 集群并执行冒烟读写删 -> evidence/SMOKE/<Run ID>/
pnpm demo

# 2) 运行 Raft 故障注入、一致读与扩展实验
pnpm experiment R01            # SIGKILL 杀主 -> 选主耗时与旧主收敛耗时
pnpm experiment R02            # 3-2 双向 RPC 分区 -> 防脑裂与愈合后冲突截断
pnpm experiment R03            # 同进程单调时钟并发读写历史采集
pnpm experiment R04            # 跨任期提交安全与 SQLite SIGKILL 持久化探针
pnpm experiment E1             # 写批提交吞吐、P50/P95/P99 延迟与隔离杀主
pnpm experiment E2             # 3-2 分区下 Leader / safe-follower / stale 读对比

# 3) 运行单节点 MVCC / WAL 事务与 ARIES 崩溃恢复实验（自动创建隔离卷并真实 SIGKILL）
pnpm txn:experiment T01        # 8 轮启停覆盖 5 类崩溃点（loser 回滚 / winner 重做 / 中断检查点）
pnpm txn:experiment T02        # RC vs SI 隔离语义、写偏斜复现与具名锁串行对照
pnpm txn:experiment T03        # 模糊检查点 + 恢复期写出首条 CLR 后二次 SIGKILL 续撤

# 4) 运行离线一致性验证器（读取归档历史，生成 V01-V03 判定）
pnpm verify
```

### 4. 启动教学可视化台（可选）

```bash
pnpm console
```

浏览器打开 `http://127.0.0.1:5173`（可通过 `CONSOLE_PORT` 调整端口）。控制台仅以只读方式接入容器状态与 `evidence/` 归档，关闭控制台不会停止底层集群。

### 5. 单独启动事务引擎容器（可选）

```bash
docker compose -f compose.transaction.yaml up -d --build transaction
docker compose -f compose.transaction.yaml port transaction 8080
```

---

## 形式化证据归档概览（`evidence/`）

仓库内置 **25 组**真实运行产生的正式实验归档，每组均包含 `command.txt`、`metadata.json`、`events.jsonl`、`raw.log` 与 `result.json`（含最终状态 `PASS` / `FAIL` / `INCONCLUSIVE` 与逐条断言详情）：

| 方向 | 归档范围 | 数量 | 核心验证内容 |
| --- | --- | ---: | --- |
| 方向 1 · Raft 共识与扩展 | `SMOKE`、`R01–R04`、`E0`、`E1`、`E2`、`E3B`、`E4B` | 15 组 | 杀主切主与收敛、3–2 分区防脑裂、跨任期提交安全、批提交、ReadIndex 安全读、日志快照压缩、6 节点联合共识成员变更 |
| 方向 3 · MVCC 与恢复 | `T01`、`T02`、`T03` | 4 组 | 多崩溃点原卷 `SIGKILL` 恢复、RC/SI 写偏斜与具名锁修复、模糊检查点 + CLR 二次崩溃幂等续撤 |
| 方向 4 · 离线一致性验证 | `V01`、`V02`、`V03` | 6 组 | 线性化正例 Witness 与注入陈旧读反例、WW/WR/RW 判环与无锁/加锁拓扑对照、值班医生不变量违例定位 |

---

## 常用校验与运维命令

```bash
pnpm typecheck                    # 核心 TypeScript 严格类型检查
pnpm test                         # 核心 68 项单元测试
pnpm typecheck:console            # 可选控制台双端类型检查
pnpm test:console                 # 可选控制台 6 项单元测试
pnpm build:web                    # 构建可选控制台前端资源
node scripts/verify-repo.mjs      # 仓库合规、解耦边界与证据结构门禁
docker compose down               # 停止 Raft 容器（保留数据卷）
pnpm reset:destructive --confirm  # 清空 Raft 容器与持久化卷
```

GitHub Actions 工作流（`.github/workflows/ci.yml`）会在每次 `main` 分支推送与 PR 时自动执行上述全部门禁，并在隔离步骤中物理删除 `console/` 后复跑 `pnpm typecheck && pnpm test`，持续担保核心引擎独立性。

---

## 文档导航

- [系统设计：架构、协议不变量与数据流](docs/system-design.md)
- [实验清单与证据追溯](docs/experiments.md)
- [Raft 四项扩展设计](docs/raft-extensions.md)
- [一致性与架构选型（Spanner / Dynamo 对比）](docs/comparison.md)
- [AI 工具使用与工程核验说明](AI_USAGE.md)
- [2026 版课程设计报告源码与 PDF（`report` 分支）](https://github.com/13776578253-glitch/DistributedDatabase/tree/report)






