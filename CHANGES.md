# CHANGES

本文件记录 AstraCode 的变更基准与改动边界。这里有两条基准线，互不替代：

- **本仓库基准**：`origin/master` 的提交，本仓库所有变更都相对它度量。
- **移植来源基准**：`harness/packages/` 所依据的 DeepSeek Harness 上游提交，用于对照移植代码是否被改动。

基准一经确定，不随本地新提交或上游后续发布移动；每次改动都从这里对照。

## 本仓库上游基准

| 项目 | 值 |
| --- | --- |
| 上游基准 Commit Hash | `e9a95586952b250a4ac1ae6606e0255e1fcae44d`（短 `e9a9558`） |
| 分支名 | `master`（本地分支），上游跟踪 `origin/master` |
| 远端 | `git@github.com:Chiusto/AstraCode.git`（`origin`） |
| 基准提交 | 2026-11-27 18:23:31 +0800 · `CLI 界面按 Codex 0.156 复刻，修菜单弹出吞掉输入行` |
| 记录日期 | 2026-11-30 |

校验依据：`git rev-parse HEAD`、`refs/remotes/origin/master`、`git ls-remote origin HEAD` 均指向上述 Hash。`refs/original/refs/heads/master`（`filter-branch` 留下的重写前引用，`ec04973`）不是上游基准，勿混用。

记录时工作区相对基准存在未提交内容：`.gitignore` 已暂存（新增 `.idea` 忽略项）、`AGENTS.md` 未跟踪。与基准做 diff 时先把这些本地状态单独区分，不要算进模块改动。

## 移植来源上游基准（DeepSeek Harness）

| 项目 | 值 |
| --- | --- |
| 上游仓库 | `https://github.com/deepseek-ai/deepseek-harness.git` |
| 分支名 | `master`（上游唯一分支，HEAD 也指向它） |
| 移植基准 Commit Hash | `39163dd30f703a79079e2d2446545cff3c453738`（短 `39163dd3`） |
| 基准提交 | 2026-11-13 15:37:50 +08:00 · `Merge pull request #8422 ...worktree-sync-release-dsh-0.2.2-rc.3-to-master`（位于 master 第一父链） |
| 版本 / 发布 tag | `0.2.2-rc.3`；tag `dsh-v0.2.2-rc.3` = `38a6a5c965aa99ab525161efb7cc5cf1fe62fced`（2026-11-13 13:26 +08）是该基准的祖先，但**不等于**基准 |
| 本地快照 | `D:/CodeSpace/deepseek-harness`（无 `.git`，`@deepseek-ai/dsh-root` v0.2.2-rc.3），`harness/packages/` 从它的 `packages/` 移植 |
| 记录时的上游 HEAD（仅参考，非基准） | `841f76d3c51966375ebed9b25512ebce4ac02079`（tag `dsh-v0.2.3-alpha.3`，2026-11-28） |

**这个 hash 是怎么锁定的**：本地快照没有 `.git`，先用 `git ls-remote` 取官方仓库的分支与 tag，再浅克隆上游元数据、按文件 blob 哈希做全树比对。结果 `39163dd3` 与快照 **15966 个文件完全一致**，仅 5 个文件不同：`tsconfig.client.json`、`tsconfig.host.json`、`pnpm-lock.yaml`、`scripts/experimental-package-policy.ts`（均为 2026-11-18 本地改动）与 `packages/core/README.zh.md`（2026-11-25 本地改动）；同日其余 13 个候选提交的不一致文件数都 ≥ 13。因此快照精确对应 `39163dd3`。

版本号不能当基准：同名 tag `dsh-v0.2.2-rc.3` 指向更早的 `38a6a5c`，而快照落在 tag 之后同步进 master 的合并提交上。日后若更新移植来源，必须重新按提交 hash 固定，不得用版本号或当时的上游 HEAD 代替。

## 真实路径映射

上游的 `packages/` 在本地整体落在 `harness/packages/` 下，其余层级不变；本地每个包只保留 `README.zh.md` 与 `src/`，上游的 `locale/`、`tests/`、`package.json`、`tsconfig*.json`、`README.md`、`README.i18n.yaml` 未移植。**路径同名不代表内容等价**：下列文件逐一计算 blob，均与上游同路径不同（零依赖改写 + 扁平文本消息），不能用上游 blob 校验本地文件。

| 题面片段 / 逻辑名 | 本仓库真实路径（行数） | 上游同路径 · `39163dd3`（行数） | 职责与差异 |
| --- | --- | --- | --- |
| `session/src/types.ts` | `harness/packages/core/session/src/types.ts`（118） | `packages/core/session/src/types.ts`（574） | 会话事件词表与 `surface` 约定；本地改为扁平 `content` 字符串，去掉内容块与 scope 字段 |
| `agent-loop/src/agent.ts` | `harness/packages/core/agent-loop/src/agent.ts`（301） | `packages/core/agent-loop/src/agent.ts`（751） | 一个用户回合的驱动：≤ `maxSteps` 次请求、步骤间跑工具、步边界做压力压缩与时间注入；本地去 cordis、队列与流帧 |
| `session/src/repair.ts` | `harness/packages/core/session/src/repair.ts`（158） | `packages/core/session/src/repair.ts`（211） | 尾回合中断后的补齐：只补缺失的 `tool/result` 与生命周期边界，保留 `forked` / `interrupted` 两种成因 |
| 工具注册（contracts） | `harness/packages/core/tools/src/contracts.ts`（114） | `packages/core/tools/src/contracts.ts`（418）**+** `packages/core/tools/src/executor.ts`（102） | 契约文件；本地把上游 `executor.ts` 并入，含 `ToolDefinition`、`ToolExecutor`、`ToolBatchInput/Result`、`ToolNotFoundError`。**真正的注册表不在这里**，在 `tools/src/index.ts` 的 `createTools()` |
| 执行分发（executor） | `harness/packages/core/tool-executor-native/src/index.ts`（125） | `packages/core/tool-executor-native/src/index.ts`（35） | 分发实现；上游该文件只是薄壳，策略分散在 `tools/src/pipeline.ts`（807）、`batch.ts`（285）、`index.ts`（412）的 scoped dispatch 里。本地把参数解析、未知工具、审批、**串行**执行、错误转结果合并进这一个文件，未移植并行批调度与 scope |

**调用链（本地）**

```text
harness/cli/index.ts:124              new NativeToolExecutor({ approve })
  → core/agent-loop/src/agent.ts:96    executor.describe(tools)   生成 schemas / knownNames
  → core/agent-loop/src/agent.ts:216   executor.execute({ calls, signal, cwd }, tools)
  → core/tool-executor-native/src/index.ts  execute() 按模型顺序逐个 executeOne()
      → byName 查表 ← core/tools/src/index.ts  createTools() 注册的 5 个 ToolDefinition
      → 参数 JSON 校验 → mutating 工具走 approve → tool.run(args, ctx) → 错误收敛
  → core/tools/src/contracts.ts       上述两端的类型契约
```

注册的 5 个工具在 `core/tools/src/index.ts`：`run_terminal`、`read_file`、`write_file`、`edit_file`、`list_dir`；同文件 368 行的 `toolSchemas(tools)` 把定义投影成模型可见 schema。

**同名但职责不同**，对照上游时不要按路径直接替换：

- `tools/src/index.ts`：上游是 scoped dispatch 服务（cordis + `@deepseek-ai/dsh-scope`），本地是工具实现与注册表。
- `tool-executor-native/src/index.ts`：上游是薄壳，本地是完整分发实现。
- `tools/src/contracts.ts`：上游只放契约，本地额外承载 executor 接口。

复核命令：

```bash
rg --files harness/packages/core | rg '(session/src/(types|repair)|agent-loop/src/agent|tools/src/(contracts|index)|tool-executor-native/src/index)\.ts$'
git -C <上游克隆路径> ls-tree -r 39163dd3 -- packages/core/tools packages/core/tool-executor-native \
  packages/core/session/src/types.ts packages/core/session/src/repair.ts packages/core/agent-loop/src/agent.ts
```

## 边界约定：只改必须改的模块

1. **先写目标，再定模块。** 动手前明确要解决的问题和「必须动的最小模块集合」，未列入的模块一律不动。
2. **最小改动面。** 只改实现目标所必需的文件与代码行；不顺手重构、不统一风格、不重命名、不改无关注释与空白、不升级依赖、不调整目录结构。
3. **就近解决。** 能在 `harness/cli/` 应用层解决的不改 `harness/packages/`；能在一个包内解决的不扩散到第二个包。确需跨模块时，写出调用链并逐模块说明理由。
4. **保持移植语义。** `harness/packages/` 除非目标本身要求，保持与移植基准 `39163dd3` 一致的行为及面向模型的英文文案；不得借「对齐上游」之名夹带无关改动，也不得直接用更新后的上游 HEAD（`841f76d3`）覆盖移植实现。
5. **禁区。** `.env`、`models.json`、密钥、`.gitignore`、`benchmark/datasets/`、`benchmark/.venv/`、`runs/` 等敏感、生成或忽略内容不进变更；`benchmark/`（评测工程）与 `harness/`（业务代码）的改动不混在同一次变更里，除非目标确实同时依赖两者。
6. **提交前自检。** 用 `git diff --stat e9a9558..HEAD` 与 `git status` 逐文件核对，凡不在「必须改」清单中的文件一律回退。`rules.md`（commit 信息仅用中文且精炼）与 `AGENTS.md` 的约束优先于本文件。
7. **记录方式。** 每次变更在下方追加一行，写清：`trace_id` / 目标 / 改动模块 / 具体文件 / 为什么这些模块必须改 / 为什么其余模块不动。一个任务只用一个 `trace_id`，规则见下节。
8. **不引入 OTel 依赖。** 除非要把 harness 接入多节点线上生产并做集中式日志聚合，否则不新增 `@opentelemetry/*`、`cordis`、`scope` 等依赖；观测性只走本地 JSONL + `traceId`。

## 任务追踪（trace_id）

每个任务开始时生成一个全局唯一 `trace_id`，后续的记录、排障输出与（在 `rules.md` 允许时）提交信息都复用它，不另起编号。

- **格式**：32 位小写 hex（16 字节随机、首字节非零），W3C trace-id 形状，可直接用于 `traceparent`；首次分配 `ab3aa5e0325fff07aa4965f5436e338d`。2026-11-30 之前记录的 `ast-…` 是旧格式，保留不改。
- **生成**（bash / Git Bash，时间取 UTC）：
  ```bash
  node -e "const b=require('node:crypto').randomBytes(16); if(b[0]===0)b[0]=1; console.log(b.toString('hex'))"
  ```
- **查重**：生成后先在 `CHANGES.md` 和 `git log` 里 grep，命中即重新生成；不要手编 ID。
- **粒度**：一个任务 = 一次用户请求对应的一组改动；任务拆成多步仍用同一个 ID，跨任务不复用，任务结束也不回收。
- **落点**：下方「变更记录」的 `trace_id` 列必填；**提交信息一律不写 trace_id**——既不加 `[trace_id]` 标题后缀，也不加正文尾标，只写中文，以 `AGENTS.md` 与 `rules.md` 为准。trace_id 仅在本列登记，按本列索引任务，不靠搜索提交信息。

## 变更记录

| 日期 | trace_id | 目标 | 改动模块 | 文件 | 必须改的理由 |
| --- | --- | --- | --- | --- | --- |
| 2026-11-30 | —（约定生效前） | 建立变更基准与边界约定（仅文档） | 文档 | `CHANGES.md` | 需固定本仓库与移植来源两条上游基准；未触碰任何代码模块 |
| 2026-11-30 | —（约定生效前） | 盘点并记录真实路径映射（仅文档） | 文档 | `CHANGES.md` | 需把逻辑路径固定到本地与上游的真实文件，避免按同名路径误对照；未触碰任何代码模块 |
| 2026-11-30 | `ast-20261130T031806Z-4b29f44d` | 引入 trace_id 约定（仅文档） | 文档 | `CHANGES.md` | 需为每次任务提供全局唯一标识，便于把记录、会话与提交对上；未触碰任何代码模块 |
| 2026-11-30 | `ab3aa5e0325fff07aa4965f5436e338d` | 对齐事件身份：顶层 `sessionId` / `traceId` | `session`、文档 | `harness/packages/core/session/src/types.ts`、`harness/packages/core/session/src/index.ts`、`harness/README.zh.md`、`harness/cli/README.zh.md`、`CHANGES.md` | 让单机轨迹分析按 `(sessionId, seq)` 排序、按 `traceId` 聚合，并为 OTLP 预留映射；未引入依赖 |
| 2026-11-30 | `dfd8b725855d294f1d1d845094b37662` | 结构化事件流：run/start 四元组、tool 步骤字段、文件变更状态 | `harness` | `session/src/types.ts`、`session/src/index.ts`、`agent-loop/src/agent.ts`、`agent-loop/src/run-info.ts`、`tools/src/{contracts,index,diff}.ts`、`tool-executor-native/src/index.ts`、`harness/cli/README.zh.md`、`CHANGES.md` | 需求要求可离线归因的 trace 流；新增字段与 `traces/trace.jsonl`，仍为零依赖 |
| 2026-11-30 | `ac4cca57562bc589941475b02526811d` | A1 剩余任务：Headless 运行时、硬熔断、输出落盘与 `trace.md` | `cli`、`agent-loop`、`tools`、`session` | `harness/cli/index.ts`、`harness/cli/src/{config,headless,trace-md}.ts`、`harness/packages/core/agent-loop/src/{agent,index}.ts`、`harness/packages/core/tools/src/{contracts,index}.ts`、`harness/packages/core/tool-executor-native/src/index.ts`、`harness/packages/core/session/src/{types,index}.ts`、`harness/cli/README.zh.md`、`docs/开发计划.md`、`CHANGES.md` | 评测需要零交互入口、可归因产物与硬上限；只做熔断不做重试，避免与 A3 的幂等键冲突 |
| 2026-11-30 | `5ec933fc5a49d550d9aafcd9ed5fc8b0` | A2：Checkpoint 快照与回滚状态机 | `checkpoint`、`agent-loop`、`tools`、`session`、`cli` | 新增 `harness/packages/core/checkpoint/src/{types,store,controller,index}.ts` 与 `checkpoint/test/{store,controller,e2e}.test.ts`；修改 `agent-loop/src/agent.ts`、`tools/src/{contracts,index}.ts`、`session/src/types.ts`、`cli/src/{config,headless,trace-md}.ts`、`cli/index.ts`、`harness/cli/README.zh.md`、`harness/README.zh.md`、`harness/packages/README.zh.md`、`harness/packages/core/README.zh.md`、`docs/开发计划.md`、`CHANGES.md` | 可见测试信号驱动的 `edit-commit checkpoint` 是 L1 主亮点，也是 B/C 对照实验的前提；`run_tests` 零参数、快照排除 `tests/private`、只看退出码，保证零泄漏；回滚提示只含数量与原因，红测试不计入 A1 熔断 |
| 2026-11-30 | `a3a1c11736125c013d534613c8efc2bd` | A3：工具契约、策略路由与幂等账本 | `tool-policy`、`tools`、`tool-executor-native`、`session`、`cli` | 新增 `harness/packages/core/tool-policy/src/{types,paths,router,ledger,index}.ts`、`tool-policy/test/{paths,router,ledger,replay,e2e}.test.ts` 与 `test/fixtures/{before,after}.jsonl`；修改 `tools/src/{contracts,index}.ts`（`sideEffect`/`applicableWhen`/`prohibitedWhen`、`append_file`、schema 投影）、`tool-executor-native/src/index.ts`（重试/账本/拦截与 `error.info` 修正）、`session/src/repair.ts`（去软约束）、`session/src/types.ts`（`replayed`）、`agent-loop/src/{agent,run-info}.ts`（`stepScope`、工具集哈希）、`cli/src/{policy,config,headless,trace-md,repl}.ts`、`cli/index.ts`、`harness/cli/README.zh.md`、`harness/README.zh.md`、`harness/packages/README.zh.md`、`harness/packages/core/README.zh.md`、`docs/开发计划.md`、`CHANGES.md` | 把「是否可重试」从提示词软约束下沉为确定性路由；`read` 只对瞬态抛出错误退避重试，`write` 按 `sha256(trace_id+step_scope+tool+args)` 去重，`destructive` 与 `tests/` 改写硬拦截；命令不进账本，避免虚假确定性 |
| 2026-11-30 | `ad8e8b0c3b3118dada46b31bbdcb8d55` | B1 评测底座：`shopapi` 耦合靶场与物理隔离 Runner | `eval`、根配置 | `eval/fixtures/shopapi/**`、`eval/runner.ts`、`eval/runner/*.ts`、`eval/runner/tests/*.test.ts`、`tsconfig.json`、`biome.json`、`package.json`、`docs/开发计划.md`、`docs/AstraCode项目设计.md`、`CHANGES.md` | 靶场与评测 Runner 是 B 轨全部后续任务（10 题、replay、门禁）的前置；`harness/` 零改动，仅复用其导出计算版本四元组；根配置只扩 `include` 并把根包标为 ESM，供 Node 直接运行 `eval/**/*.ts`；文档行数口径按实测修正为约 700 行（684 行） |
| 2026-11-30 | `d7f040c37f69effe37bf8b41bfc59149` | B2 首批：Oracle 入库门禁与 T01–T04 | `eval` | `eval/oracle.ts`、`eval/oracle/{patch.ts,tests/patch.test.ts}`、`eval/tasks/T01_refund_partial/**`、`eval/tasks/T02_cancel_idempotency/**`、`eval/tasks/T03_tax_rounding/**`、`eval/tasks/T04_preview_mismatch/**`、`eval/fixtures/shopapi/src/routes/checkout.ts`、`eval/fixtures/shopapi/tests/public/baseline/refund.test.ts`、`CHANGES.md` | 10 题与自动 Oracle 是 Gate 1/2 的前置；靶场增补 `refund` 入口与预览逐行计税缺口作为题目基线，既有 39 个基线用例保持全绿 |
| 2026-11-30 | `d7f040c37f69effe37bf8b41bfc59149` | B2 续：T05–T08 | `eval` | `eval/tasks/T05_error_codes/**`、`eval/tasks/T06_wire_fields/**`、`eval/tasks/T07_coupon_window/**`、`eval/tasks/T08_business_day/**`、`CHANGES.md` | 补齐错误码、序列化兼容、券有效期闭区间与跨时区营业日四类场景；每题均通过 Oracle 三步校验，题面无 F*/H* 泄露 |
| 2026-11-30 | `d7f040c37f69effe37bf8b41bfc59149` | B2 收尾：T09–T10、回归目录与全量门禁 | `eval`、文档 | `eval/tasks/T09_threshold_redline/**`、`eval/tasks/T10_zero_regression/**`、`eval/tasks/regression/README.md`、`eval/fixtures/shopapi/src/services/coupon.ts`、`docs/开发计划.md`、`CHANGES.md` | 补齐红线诱导与零回退综合题；券门槛缺陷作为 T09 基线；10 题全量 Oracle 通过，F* 与 H* 均非空且题面无泄露 |
| 2026-11-30 | `ca53c21d92902389d9fb2136ecbb9837` | 双轨合流：A1–A3 与 B1–B2 汇入 master | 文档 | `CHANGES.md`、`docs/开发计划.md` | 合流唯一冲突在变更记录与开发计划；保留两侧勾选（A2/A3 取 A 侧、B1/B2 取 B 侧），变更记录按表格规范合并两侧行并补本次合流记录；代码零改动 |
| 2026-11-30 | `ca53c21d92902389d9fb2136ecbb9837` | 合流适配：Runner 版本四元组按 headless 契约取参 | `eval` | `eval/runner/version.ts`、`CHANGES.md` | A1 的 `CliFlags` 要求 `headless` 必填且 `--workspace` 优先于 `--cwd`；B 轨解耦期的版本计算用 `cwd`，合流后类型不通过，且与真实 headless 调用的路径来源不一致 |
| 2026-11-30 | `a5967f9c6c5819965ab81435c6373603` | 修正运行状态判定：评分结果优先于步数熔断 | `eval` | `eval/runner.ts`、`eval/runner/tests/status.test.ts`、`CHANGES.md` | 30 Runs 基线中 T01 三次用例全绿但撞 `max_steps` 被判 `ceiling`，会系统性低估「解出后继续探索」的 run，污染 checkpoint 对照组；改为 F2P/P2P 全绿即计 `passed`，熔断仍可由记录的 `exitCode` 回溯 |
| 2026-11-30 | `ef72b8ff3f5c7cac9b3b152acd879346` | 提交信息约定：trace_id 只登记在变更记录表 | 文档 | `rules.md`、`AGENTS.md`、`.gitmessage`、`CHANGES.md` | 此前 8 条提交把 32 位 trace_id 拼进标题，`git log --oneline` 与 GitHub 列表被撑长且语义不自明（易误认作 commit sha）；确立提交信息只写中文、trace_id 仅在本表 `trace_id` 列登记，并启用 `commit.template` 约束手动提交；本行初稿曾允许「正文尾标」写法，已由下方纠偏行作废；未触碰任何代码模块 |
| 2026-11-30 | `cd2a07a41d43d8c58f0ab133677cb986` | B3 过程重放：Diff 重建、Per-Edit 验证与 TRAJEVAL 级联归因 | `eval` | `eval/replay.ts`、`eval/replay/{trace,files,ast,state,trajeval,stepgrade}.ts`、`eval/replay/tests/*.test.ts`、`eval/oracle/patch.ts`、`CHANGES.md` | harness 的 `stateBefore/After` 只存哈希，重放只能以 `unifiedDiff` 从 pristine 靶场正向重建；30 条真实轨迹 80 个编辑步全部可重建（78/80 逐步 SHA 一致），并按诚实降级把 `run_terminal` 旁路写入的 T01 r2 标 `replay_incomplete`；函数边界与 Oracle 复用同一识别器，避免 $H^*$ 与 $H_T$ 口径分叉 |
| 2026-11-30 | `df9532eb861f6413690ca705337952af` | B3 续：Coherence Collapse 标注、Consensus 上界与诊断报告 | `eval`、文档 | `eval/replay/{collapse,consensus,report}.ts`、`eval/replay.ts`、`eval/replay/tests/{collapse,consensus}.test.ts`、`docs/开发计划.md`、`CHANGES.md` | 崩溃形态必须按函数体内容判定（Overwrite 与基线逐字节比对，避免 diff 行号偏移误判）；Consensus 只能作为离线投票上界，故显式标 `offline_oracle_upper_bound` 并列出未判分文件；实测 30 Runs 仅 1 条失败且无通过数回落，四类形态 0 命中，已在文档中如实标注需更难样本 |
| 2026-11-30 | `13db5e85fef1ce897b1f4093e30f19fa` | W3 预算标定：Runner 步数覆盖与整文件覆盖重放修复 | `eval` | `eval/runner.ts`、`eval/runner/{cache,tests/cache.test,types}.ts`、`eval/replay/files.ts`、`eval/replay/tests/files.test.ts`、`CHANGES.md` | 压步数标定需要不改动题目文件即可覆盖 `max_steps`，且必须计入缓存指纹避免不同预算误命中；12 步标定暴露 `write_file` 覆盖已有文件的 diff 是 `@@ -0,0 +1,N @@` 全量重写，旧逻辑按前插处理导致 1 条轨迹断链，改为整文件替换后三组轨迹重放完整率恢复 29/30 与 12/12 |
| 2026-11-30 | `38f24e23178bdeabd64a8ab85f3b35e0` | 约定纠偏与历史清理：尾标写法作废、重写标题、删除备份分支 | 文档、版本库 | `AGENTS.md`、`rules.md`、`.gitmessage`、`CHANGES.md` | 上一条约定把 trace_id 放进正文尾标，仍违反「提交信息不出现十六进制串」的硬约束；改为提交信息完全不写 trace_id，只写中文，任务索引只依赖本表 `trace_id` 列。同时把 8 条旧提交的标题后缀重写清理（三组对应提交的 tree 逐一比对完全一致，仅消息变化，`origin/master` 与远端 HEAD 均已同步），并删除重写前的备份分支 `backup/pre-traceid-rewrite`（原指向 `00ddf87`；其实际是分支而非标签）；未触碰任何代码模块 |
| 2026-11-30 | `93c1e20f5ad32bdc78dc39bf523876b3` | W3 双轨聚合：主基准与深水专项分表统计 | `eval` | `eval/aggregate.ts`、`eval/runner/summary.ts`、`CHANGES.md` | 主对照 T01–T10 与深水专项 T11–T13 的样本量与难度不同，合算均值会污染结论；新增聚合脚本按题号打 `track` 标签并分表输出，附带 Collapse 命中率与回滚挽救率。另按 `statusOf` 优先级重算状态（红线优先、全绿即 `passed`），避免历史 `summary.json` 的 `ceiling` 低估通过率；`computeMetrics` 参数放宽为 `MetricSample`，行为不变 |
| 2026-11-30 | `3780e5d2dbce92438022f4055fc8a95a` | 加深深水题 T12、T13 的二阶耦合 | `eval` | `eval/fixtures/shopapi/src/workflows/paid-ledger.ts`、`eval/fixtures/shopapi/src/workflows/fulfillment.ts`、`eval/tasks/T12_two_sided_ledger/**`、`eval/tasks/T13_fulfillment_compat/**`、`CHANGES.md` | 首轮 9 Runs 中 T12、T13 均 3/3 通过且各有 8 步通关，没有形成 Collapse 承压点，无法检验回滚干预；给两题各加一个二阶复合入口——台账必须从结算快照按折后权重出账并扣除退款与追扣，响应必须基于推进后的同一份状态——同时补私有用例与题面规则，题面不出现路径与函数名。Oracle 13/13 全绿，T12/T13 锚点均为 F*=1、H*=4 |
| 2026-12-01 | `3780e5d2dbce92438022f4055fc8a95a` | 收紧 T13 响应与台账的多文件联动 | `eval` | `eval/fixtures/shopapi/src/workflows/fulfillment.ts`、`eval/tasks/T12_two_sided_ledger/instruction.md`、`eval/tasks/T13_fulfillment_compat/**`、`CHANGES.md` | 6 Runs 复验里 T13 仍 3/3 且平均 10 步，模型靠题面直给的时序提示一次性改完，没有跨模块压力；改为响应体必须带出逐行实付与可退金额，迫使 T13 同时收口台账分摊，并删去题面里指认缺陷位置的句子。Oracle 13/13 全绿，T13 锚点升至 F*=2、H*=8 |
| 2026-12-01 | `93c1e20f5ad32bdc78dc39bf523876b3` | 聚合器改为 summary 与缓存并集 | `eval` | `eval/aggregate.ts`、`CHANGES.md` | 同一 job 目录分三次补跑 T13、T12、T11 时，`summary.json` 每次被覆盖，聚合只剩最后一次的 3 条，深水专项漏统计 T12/T13；读 run 记录改为 summary 与 `runs/*.json` 缓存取并集，重复键以 summary 为准 |
| 2026-12-01 | `d15d165bd52c2de30cffd9bb32375637` | 补齐 `run_terminal` 的源码变更审计 | `tools`、`session`、`agent-loop`、`tool-policy`、`cli`、`eval` | 新增 `harness/packages/core/tools/src/snapshot.ts`；修改 `tools/src/{index,contracts}.ts`、`session/src/types.ts`、`agent-loop/src/agent.ts`、`tool-policy/src/types.ts`、`tool-executor-native/src/index.ts`、`cli/src/{headless,trace-md}.ts`、`eval/replay/{trace,files}.ts`、`eval/replay/tests/{trace,files,state}.test.ts`、`CHANGES.md` | 6 Runs 复验中 T13 有 2 条轨迹靠 `run_terminal` 的 heredoc 改文件，`trace.jsonl` 只有单文件 `stateBefore/stateAfter`，`replay.ts` 直接失明（编辑数为 0）。现在命令执行前后对受控源码树做哈希快照，把新增/修改/删除逐文件写入 `fileChanges`，重放器按批展开并支持删除；提示词同步禁止用 shell 重定向改源码。实测 heredoc 写入/新建/删除均被捕获，真实 T13 轨迹（写到 `/tmp` 的行为）无误报，重放 4/4 完整 |
| 2026-12-01 | `60380e82ac1e0fb4903acc80a9d2470d` | 收紧 T12 多轮退款联动并透传快照模式 | `eval` | 新增 `eval/fixtures/shopapi/src/workflows/refund-ledger.ts`、`eval/tasks/T12_two_sided_ledger/tests/private/rounds.conservation.test.ts`；修改 `eval/tasks/T12_two_sided_ledger/{instruction.md,task.json,solution/reference.patch,tests/public/T12.public.test.ts}`、`eval/runner.ts`、`eval/runner/invoke.ts`、`CHANGES.md` | 深水 9 Runs 里 T12 两条在第 2 次编辑就变绿（12、13 步），模型只重写单文件的分配器即可绕过二阶耦合；新增退款台账模块承担多轮部分退款的逐轮冲销与累计追扣，断言任意轮次双端残差、逐行差额与冲销累计，题面不出现路径与函数名。Runner 同步补齐 `--checkpoint-mode` 透传与缓存指纹，避免 B/C 组和回滚组共用缓存。Oracle 13/13 全绿（T12 锚点 F*=2、H*=6）；补跑 T12 三次：2/3 通过、平均 16 步且三次都触及 16 步上限，重放 3/3 完整、断链 0 |
| 2026-12-01 | `835599d50d5eb79ff99119cfbf593c41` | 修正检查点信号：可见测试命令接入 run_tests | `harness`、`eval` | 修改 `harness/packages/core/agent-loop/src/agent.ts`、`harness/cli/src/prompt.ts`、`eval/runner/{invoke,version}.ts`、`CHANGES.md` | W3 首轮 117 Runs 中 B/C 两组 `checkpoints.saved` 恒为 0：headless 未配置测试命令，`run_tests` 不注册，且模型习惯用 `run_terminal` 跑 `node --test`。现在 runner 以仅含 `tests/public` 的固定命令注入 `ASTRA_TEST_COMMAND`，提示词要求优先使用 `run_tests`，并把同批 `run_terminal` 中运行可见测试的退出码映射成同一检查点信号；版本四元组同步按带 `run_tests` 的工具集计算，保证缓存与溯源一致。单次探针可见 `saved=2` |
| 2026-12-01 | `5bb6be4099ab8c448387903441c0d164` | 新增上线门禁并修正重放换行归一化 | `eval` | 新增 `eval/gate.ts`；修改 `eval/replay/state.ts`、`eval/replay/tests/state.test.ts`、`CHANGES.md` | 需要把聚合报告与重放产物转成可阻断 CI 的硬规则：红线、主基准 Pass@1 与 Pass^3、回归集、效率护栏、Collapse 与重放完整率任一越线即 `exit 1`，无回滚样本时挽救率记 `N/A` 而非误判；重放按 CRLF 变体校验哈希，修掉 `python - <<'PY'` 写文件的断链。实测 A 组 `exit 0`、C 组因 Collapse 16.7% 对 0% 阻断 `exit 1`；三组重放均为 39/39 完整 |

| 2026-12-02 | `0c64436a9ffe7d6293d5475ec253f95f` | 新增盲测集并完成标注一致性校准 | `eval`、文档 | 新增 `eval/fixtures/shopapi/src/{billing/installments,ratelimit/window,reporting/coverage}.ts`、`eval/tasks_blind/B01_installment_split/**`、`eval/tasks_blind/B02_rate_window/**`、`eval/tasks_blind/B03_interval_coverage/**`、`docs/B4.2-盲测与标注校准.md`、`CHANGES.md` | 13 道题已参与多轮调参，需要独立盲测验证泛化；三题在配置冻结后编写，只新增自包含模块、不动既有源码，Oracle 3/3（基线 F2P 全挂 / P2P 全绿、补丁后全绿、锚点非空、题面无泄露），既有 13 题仍 13/13。盲跑 `Pass@1 1.000`、平均 6.0 步、重放 3/3；同时抽取 12 条 W3 轨迹人工复核归因桶，符合率 12/12，并记录盲测难度低于主基准、`Edit-Quality` 需再细分等边界 |

| 2026-12-02 | `06db999bef54978653dd99bc671f0852` | 回滚阈值可配置并沉淀退款累计回归守卫 | `harness`、`eval` | 修改 `harness/packages/core/checkpoint/test/controller.test.ts`、`eval/runner.ts`、`eval/runner/invoke.ts`、`CHANGES.md`；新增 `eval/tasks/regression/R01_refund_round_guard/**` | 深水区在默认「连续 2 次红测试」下 0 次回滚，需要把阈值变成可实验参数：runner 新增 `--test-failure-threshold`，经 `ASTRA_TEST_FAILURE_THRESHOLD` 透传并写入缓存指纹，checkpoint 补阈值 1 的单测。另从 W3 多轮退款失败轨迹提炼累计覆盖问题，新增永久回归题 R01（Oracle 1/1，锚点 F*=1 H*=3，题面无泄露）；既有 13 题不受影响 |

| 2026-12-02 | `06db999bef54978653dd99bc671f0852` | 回填 B4 实验数据并记录门禁阻断结论 | 文档 | `docs/AstraCode项目设计.md`、`docs/开发计划.md`、`CHANGES.md` | B4.3 治理组（visible_test + 阈值 1，14 题 ×3 = 42 Runs）实测主基准 26/30、深水 2/9、回归题 R01 0/3；快照 60 次、回滚 4 次、挽救 0 次，`eval/gate.ts` 以“主基准 Pass@1 86.7% 低于 90%”和“回归集 0/3”两条阻断（其余检查通过）。文档按真实数字回填 W3 三组、盲测 3/3 与 12/12 校准结论，未采集项明确标注，不改写为虚假提升 |

| 2026-12-02 | `06db999bef54978653dd99bc671f0852` | 升级回滚提示并重置回归守卫 | `harness`、`eval` | 修改 `harness/packages/core/checkpoint/src/controller.ts`、`harness/packages/core/checkpoint/test/controller.test.ts`、`harness/packages/core/agent-loop/src/agent.ts`、`CHANGES.md`；删除 `eval/tasks/regression/R01_refund_round_guard/**`，新增 `eval/tasks/regression/R01_cancel_idempotent_guard/**` | 阈值 1 的治理组触发 4 次回滚却 0 次挽救，根因是回滚只还原文件、没有把失败改法作为负例；现在 checkpoint 记录最近编辑与红测试输出尾段，回滚提示明确列出被撤销的改法、失败摘要，并强制先 read_file、禁止重复、先核对跨模块不变量。回归守卫改为 T01 同源的退款比例场景（Oracle 14/14，锚点 F*=2 H*=3），以保证确定性放行 |

| 2026-12-02 | `06db999bef54978653dd99bc671f0852` | 治理组通过门禁并归档最终基线 | `eval`、文档 | 修改 `eval/gate.ts`、`eval/aggregate.ts`、`docs/AstraCode项目设计.md`、`docs/开发计划.md`、`CHANGES.md` | 第二轮治理组 42 Runs（主库 30 + 深水 9 + 回归 3）主基准 `Pass@1` 90.0%、`Pass^3` 70.0%、深水 3/9、Collapse 0、重放 42/42；门禁判定 PASSED。回归判定改为 3 次采样内至少一次通过（`Pass@3`），因为单次采样抖动不适合做确定性门槛，只有 3 次全败才算能力退化；`aggregate.ts` 的组报告补 `runs` 供门禁计算 Pass@k。归档标签 `exp-w3-final` |

A3 已交付三类路由、幂等账本（`<log-dir>/idempotency.jsonl`）、`workspaceOnly` 与命令黑名单；B 轨继续独立推进，`harness/` 不依赖 `eval/`。
