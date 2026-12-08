# Distributed Database

分布式数据库课程设计仓库（按三方向分批协作开发）。

- **方向 1（成员 A）**：五节点 Raft KV 共识与日志复制（`src/raft/`）
- **方向 3（成员 B）**：单节点 MVCC 事务隔离与 ARIES 崩溃恢复（`src/transaction/`）
- **方向 4（成员 C）**：离线一致性验证器与可选教学可视化台（`src/verification/`、`console/`）

```bash
pnpm install
pnpm typecheck
pnpm test
node scripts/verify-repo.mjs
```

A：陈清源
B：步星辰
C：唐浩力

本分支：唐浩力