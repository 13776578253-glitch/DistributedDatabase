# AI 工具使用与工程核验说明

本文件按课程学术规范说明本项目中 AI 编程辅助工具的使用范围、人工审校决策及可复现验证方式。项目内所有协议正确性与实验结论均以源码、确定性测试、真实容器故障注入与 `evidence/` 原始归档为准，不将 AI 生成内容直接作为正确性依据。

---

## 1. AI 辅助范围与人工采纳情况

| 模块方向 | AI 辅助内容 | 采纳与人工修订情况 | 独立验证依据 |
| --- | --- | --- | --- |
| **共享契约与工程骨架**（`src/contracts/`、`scripts/`） | 目录分层草案、TypeScript 严格类型定义、Docker Compose 编排与 CLI 证据归档脚本 | 采纳骨架；人工收紧模块边界，确保根项目零运行时依赖且 `contracts` 不反向依赖协议实现 | `pnpm typecheck`、`tests/contracts.test.ts`、`node scripts/verify-repo.mjs` |
| **方向 1 · Raft 共识与复制**（`src/raft/`） | 状态机框架、SQLite 持久化适配、HTTP RPC 传输、快照截断与联合配置实现建议及单元测试用例 | 部分采纳；人工复核并修正了 `HardState` 先落盘后应答顺序、跨任期提交安全条件、快照保留后缀边界以及确定性随机种子 `RAFT_SEED` | `tests/raft/{core,log,http}.test.ts`（35 项）、`SMOKE`、`R01–R04`、`E1–E4B` 真实容器证据 |
| **方向 3 · MVCC 事务与恢复**（`src/transaction/`） | 版本链结构、RC/SI 可见性规则、JSONL WAL 编解码、检查点与 ARIES 三阶段恢复逻辑 | 部分采纳；人工修正了墓碑与 `null` 值区分、SQLite UTF-16 键编码恢复边界，以及恢复中断后 `CLR` 沿 `undoNextLsn` 续撤幂等性 | `tests/transaction/{mvcc,durable,recovery}.test.ts`（21 项）、`T01–T03` 真实 `SIGKILL` 原卷重启证据 |
| **方向 4 · 一致性验证**（`src/verification/`） | 线性化回溯搜索、事务依赖图建边与 DFS 判环、业务不变量检查器及正反例夹具 | 采纳算法实现；人工核验了 `UNKNOWN_OUTCOME` 双分支语义与证据不足时输出 `INCONCLUSIVE` 的保守原则 | `tests/verification/verification.test.ts`（10 项）、`V01–V03` 离线验证证据 |
| **可选教学可视化台**（`console/`） | 单进程只读观测服务、SSE 事件投影、React + SVG 拓扑/泳道/版本链/依赖图界面 | 部分采纳；人工抽离为独立 pnpm 子包并剔除启发式推测与后台压测噪音，改为直接消费结构化 `rpcId/accepted` 与归档证据 | `pnpm typecheck:console`、`pnpm test:console`（6 项）、`pnpm build:web` 及真实浏览器交互核验 |
| **技术文档与 CI 门禁**（`README.md`、`docs/`、`.github/`） | 文档初稿整理、Mermaid 架构/时序图与 CI 校验脚本 | 人工逐项对照源码与 `evidence/` 指标修订，剔除过时接口与未验证声明 | Git 差异审查与 CI 自动化执行 |

---

## 2. 质量与学术诚信约束

1. **禁止篡改实验证据**：所有 `evidence/<ID>/<Run ID>/` 目录由实验脚本直接写入，不通过人工或 AI 手动编辑日志、弱化断言来制造 `PASS`。
2. **禁止隐藏未知状态**：对网络超时导致的 `UNKNOWN_OUTCOME`、节点不可达、线性化搜索超界等情况，系统显式保留 `unknown` 或 `INCONCLUSIVE`，不做补全或猜测。
3. **可独立脱离前端验收**：可视化界面仅作为教学演示辅助；每次提交均在 CI 中验证核心目录与 `console/` 零耦合、核心 68 项测试与类型检查独立通过。
4. **可解释性要求**：团队成员对各自负责模块的核心状态机、持久化顺序与实验断言均已完成逐行阅读与人工验证，能够独立解释并现场修改。
