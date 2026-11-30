# 回归题目（一错一题）

真实 Badcase 的沉淀目录：在 Agent 使用或评测中发现 Harness / Tool 边界 Bug 时，按 B2 的题目契约固化一道最小回归题，目录命名 `R<序号>_<现象>/`。

要求：

- 目录结构与 `T01` 保持一致：`task.json`、`instruction.md`、`solution/`、`tests/`；
- `instruction.md` 只描述业务现象与验收标准，不出现目标文件路径或函数名；
- 入库前必须通过 `node eval/oracle.ts --task eval/tasks/regression/R<序号>_<现象>`；
- 回归题同样受 `tests/public` SHA-256 锁定与红线规则约束；
- 一题只覆盖一个根因，避免把多个 Bug 混在同一道题里。

新增后把题目加入对应的评测 job 配置，保证门禁能持续覆盖。
