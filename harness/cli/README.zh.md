# Astra CLI

终端里的对话式入口：一个能读写文件、跑命令、连续多轮调用工具的 agent 循环，直接跑在这个仓库上。

```text
› 看一下 harness/cli/src 里有哪些文件，说明各自职责

• Listed harness/cli/src
  └ 8 项
• src 目录下共 8 个文件：config 负责配置与 .env，models 管理 models.json，prompt 组装系统提示词……

  用时 2.1s
```

## 与上游的关系

`harness/packages/` 是从 deepseek-harness 的上游 `packages/` 移植的零依赖实现，按上游包名摆放：`llm`、`llm-deepseek`、`llm-retry`、`token-meter`、`session`、`agent`、`agent-loop`、`tools`、`tool-executor-native`、`system-prompt`、`compaction`、`compaction-basic`、`compaction-tool-result-pruner`、`command-compact`、`time-context`、`output-retention`。

`cli/` 只是应用层：

| CLI 文件 | 职责 |
|---|---|
| `index.ts` | 组合根：解析参数，构造适配器、压缩引擎、工具执行器与会话，分派交互/单次模式 |
| `src/config.ts` | `.env` 解析、选项、默认值 |
| `src/models.ts` | `models.json`：别名、地址、密钥引用 |
| `src/prompt.ts` | 系统提示词的段落组装（`assembleSystemPrompt` / `renderPrompt`） |
| `src/repl.ts` | readline 交互、斜杠命令、工具/回复渲染 |
| `src/render.ts` `select.ts` `waiting.ts` `secret.ts` | 纯终端表现层 |

核心逻辑都在 `packages/`：会话日志、轮次循环、重试、压缩、时间上下文。PTC 执行器（`tool-executor-ptc` / `run_code`）未移植，只提供原生工具调用。

## 运行

要求 Node.js ≥ 22.18（直接执行 `.ts`，无需编译）。

```bash
cd harness/cli

node index.ts                 # 交互式对话
node index.ts -p "解释这个仓库的结构"   # 单次问答，回答写到 stdout
node index.ts --session <id>  # 恢复历史会话
node index.ts --headless --task-file task.md --log-dir run-1   # 无交互运行，产物落盘
```

API Key 从 `AstraCode/.env` 的 `DEEPSEEK_API_KEY` 读取（也接受同名环境变量），无需额外配置。

## 交互命令

提示符下敲 `/` 就会**立刻弹出命令菜单**，不用先记住命令名：输入即筛选（前缀 / 包含 / 模糊三档排序），`↑↓` 选择，`Enter` 确认，`Esc` 取消。选中带参数的命令会继续弹出候选列表，例如 `/model`、`/key`、`/resume`、`/cd`。完整命令仍然可以直接手敲。

| 命令 | 作用 |
|---|---|
| `/help` | 帮助 |
| `/new` | 开新会话，旧会话已自动落盘 |
| `/model` | 弹菜单：切换模型 / 添加 / 删除 / 手动输入 model id |
| `/model remote` | 查询服务端可用模型列表 |
| `/key [别名]` | 设置某个模型的 API Key（不带别名时弹选择） |
| `/cd [dir]` | 切换工作目录（不带参数时弹目录菜单，可逐级向下） |
| `/compact` | 把较早的对话压缩成摘要（手动压缩，自动压缩见下文） |
| `/tools` | 列出工具 |
| `/session` `/sessions` `/resume <id>` | 当前会话 / 历史列表 / 恢复（弹会话选择） |
| `/usage` | 本会话累计 token |
| `/exit` | 退出（等同 Ctrl+D） |

`Esc` 或 `Ctrl+C` 在回答过程中中断本轮（已产生的文本会保留）；提示符下 `Ctrl+C` 有输入时先清空、空行时退出。

## 界面

启动后是照 Codex CLI 0.156 复刻的终端界面：

```text
╭───────────────────────────────────────────────╮
│ >_ Astra CLI (v0.1.0)                         │
│                                               │
│ model:     deepseek-chat   /model to change   │
│ directory: D:\CodeSpace\AstraCode             │
╰───────────────────────────────────────────────╯

  描述一个任务开始，或试试这些命令：

  /model - 切换或添加模型
  /compact - 把较早的对话压缩成摘要
  /resume - 恢复历史会话
  /cd - 切换工作目录
  /help - 查看全部命令

› 问问 Astra，或描述一个任务

  deepseek-chat default · D:\CodeSpace\AstraCode
  ? 查看命令                                                     100% 上下文剩余
```

一轮对话：

```text
› 用 run_terminal 执行 echo hi，然后汇报

• Ran echo hi
  └ exit 0 · hi
    hi
• 已执行 `echo hi`，输出 `hi`，退出码 0。

  用时 1.5s

  deepseek-chat default · D:\CodeSpace\AstraCode
  ? 查看命令                                                     100% 上下文剩余
```

- 启动头是圆角卡片：内容宽 `min(终端−4, 56)`，边框在内容外各留一格；里面依次是 `>_ 标题 (v版本)`、空行、`model:` 与 `directory:` 两行，标签按 `directory:` 的宽度对齐，`/model` 用天蓝色标出。路径过长时中间省略，保持结尾可见。
- 空输入框显示灰色占位符，首个字符落下即消失；光标始终停在占位符之前，`›` 用天蓝色。
- 输入框上方两行是页脚：`模型 default · 目录` 与 `? 快捷键`，右侧按上一次请求的 token 估算剩余上下文（`ASTRA_CONTEXT_WINDOW`）。readline 无法在输入行下方维护常驻页脚，所以这两行放在上方，每次回到提示符时重画。
- 等待模型时显示 `• 思考中 (1s · esc 中断)`，每秒更新计时，首个字到达即清除。
- 模型回复每条以灰色 `•` 开头，续行缩进 2 格；不渲染 Markdown，原样输出。回合结束是一行 `用时 Ns`（token 用量看 `/usage`）。
- 工具调用用 `• 动词 参数` + `└ 结果` 两行结构（动词：Ran / Read / Wrote / Edited / Listed）；`write_file` / `edit_file` 直接渲染红绿 diff（最多 14 行，超出折叠）。
- 普通输出只展示前 4 行，超出折叠为 `… 还有 N 行`，完整内容仍会发给模型。出错用红色 `■`。
- `Esc` 中断本轮，`Ctrl+C` 在空行退出、有输入时先清空当前行。
- 敲 `/` 直接进命令菜单（输入即筛选），`Tab` 仍可补全斜杠命令；上下键翻阅历史，历史跨会话保存在 `sessions/.history`。
- 菜单标题以 `›` 开头、选中项用 `❯` 标出；`Esc` 取消后回到普通输入，不会留下残影；无匹配项时 `Enter` 不确认，退格继续修改。
- 敲 `/` 后输入行本身不动：`› /` 钉在原位并随筛选词就地增长（`› /mo`），菜单只在这行**下方**展开，光标始终回到输入行末尾；`Esc` 收起菜单后只重画输入行，不会把页脚再叠一遍。

## 模型与密钥

模型配置存在 `models.json`（已在 `.gitignore` 中，可放心写密钥）：

```json
{
  "default": "deepseek-chat",
  "models": [
    {
      "alias": "deepseek-chat",
      "model": "deepseek-chat",
      "baseUrl": "https://api.deepseek.com",
      "apiKey": "env:DEEPSEEK_API_KEY"
    },
    {
      "alias": "v4-pro",
      "model": "deepseek-v4-pro",
      "baseUrl": "https://api.deepseek.com",
      "apiKey": "sk-..."
    }
  ]
}
```

- `apiKey` 写 `env:名称` 表示运行时从环境变量或 `AstraCode/.env` 读取；写 `sk-...` 则直接存明文（文件权限 0600，且不会进版本库）。
- 首次启动会自动生成一份指向 `env:DEEPSEEK_API_KEY` 的默认条目，不需要手写。
- 新增模型直接 `/model add` 走一遍向导；只换密钥用 `/key <别名>`，只改配置直接编辑文件后 `/model` 重新加载即可。
- 切换模型会写回 `default`，下次启动沿用；`-m` 或 `ASTRA_AGENT_MODEL` 优先于它。
- 没配密钥时仍能进交互界面，发消息会被拦下并提示 `/key`；单次模式（`-p`）则直接报错退出。

## 工具与确认

| 工具 | 说明 | 需要确认 |
|---|---|---|
| `run_terminal` | 在工作目录执行 shell 命令（Windows 上优先用 bash），可设 `timeout_ms` | 是 |
| `read_file` | 带行号读取文本文件，支持 `offset` / `limit` | 否 |
| `write_file` | 新建或整体覆盖文件，自动建目录 | 是 |
| `edit_file` | 精确替换片段，多处匹配时会拒绝 | 是 |
| `append_file` | 追加文本（非幂等：同参调用两次就追加两次） | 是 |
| `list_dir` | 列目录，目录优先 | 否 |

`run_tests` 只在配置了 `test_command` 时注册：它不接受任何参数，命令由 harness 固定，模型无法指定目录或参数，因此碰不到隐藏测试。它只看退出码，不解析用例名。

每个工具在注册表里都带确定性契约：`sideEffect`（`read` / `write` / `destructive`）、`applicableWhen`、`prohibitedWhen`。后两者会拼进发给模型的 `description` 末尾两行（`Applicable when:` / `Do not use when:`），`sideEffect` 只用于本地策略路由，不进 prompt。`mutating` 字段已删除，审批改为「非 `read` 即询问」。

交互模式下每次写操作都会询问 `y/N/a`（`a` 表示本会话剩余调用全部允许）。加 `-y` 全部自动执行；`-p` 单次模式因没有交互界面，默认自动执行。

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `-p, --print <text>` | — | 单次问答 |
| `-m, --model <id>` | `models.json` 的 default | 别名或原始 model id |
| `-C, --cwd <dir>` | 当前目录 | 工作目录 |
| `--session <id>` | — | 恢复会话（id 或前缀） |
| `--system <text>` | — | 追加系统提示词 |
| `--max-tokens <n>` | 8192 | 单次回复上限 |
| `--max-steps <n>` | 24 | 单轮工具步数上限 |
| `-y, --yes` | 交互模式关闭 | 自动执行所有工具 |
| `--ask` | — | 强制每次写操作都确认 |
| `--no-color` | 自动检测 | 关闭颜色 |
| `--repl` | — | 强制交互界面（stdin 不是终端时便于测试） |
| `--headless` | — | 结构化无交互运行：产出 `result.json` / `trace.md`，按退出码返回 |
| `--task-file <file>` | — | 从文件读取任务说明，作为唯一用户消息 |
| `--workspace <dir>` | 同 `-C` | 工作目录别名；与 `-C` 同时出现时以它为准 |
| `--log-dir <dir>` | `cli/runs/<时间戳-随机>` | 本次运行的产物目录 |
| `--config <file>` | — | `eval.config.json`，优先级低于环境变量与命令行 |
| `--checkpoint-mode <mode>` | `none` | `none` / `visible_test` / `random`；A1 只记录，行为留给 A2 |

环境变量：`DEEPSEEK_API_KEY`（可被 `env:` 引用）、`DEEPSEEK_BASE_URL`、`ASTRA_AGENT_MODEL`、`ASTRA_MAX_TOKENS`、`ASTRA_MAX_STEPS`、`ASTRA_TEMPERATURE`、`ASTRA_SESSION_DIR`、`ASTRA_SYSTEM_EXTRA`、`ASTRA_MODELS_FILE`（默认 `cli/models.json`）、`ASTRA_LOG_DIR`、`ASTRA_TIMEOUT_MS`（默认 180000）、`ASTRA_MAX_TOOL_FAILURES`（默认 3）、`ASTRA_CHECKPOINT_MODE`（默认 `none`）、`ASTRA_CONTEXT_WINDOW`（默认 131072）、`ASTRA_AUTO_COMPACT`（`0` 关闭自动压缩）、`ASTRA_COMPACT_THRESHOLD`（默认 0.8）、`ASTRA_COMPACT_RETAIN`（默认 0.16）、`ASTRA_COMPACT_HEADROOM`（默认 65536）、`ASTRA_COMPACT_MAX_TOKENS`（摘要请求上限）、`ASTRA_TIME_CONTEXT`（`0` 关闭每步时间提示）。

## Headless 运行

`--headless`（或任意一个结构化选项：`--task-file`、`--log-dir`、`--config`）进入无交互模式：不创建 readline，不做任何确认，回答写 stdout，进度与工具事件写 stderr，审计文件写 `--log-dir`。

```bash
node harness/cli/index.ts --headless \
  --task-file tasks/T01.md \
  --workspace /path/to/sandbox \
  --log-dir results/T01/run-1 \
  --config eval.config.json \
  --checkpoint-mode none
```

产物平铺在 `--log-dir` 下，CLI 内部不再套一层 `run_id/`，外层编排器可以用固定路径读取 `result.json`：

```text
results/T01/run-1/
├── sessions/<会话 id>.jsonl     # 权威事件日志
├── traces/trace.jsonl           # 跨会话镜像
├── trace.md                     # 5 分钟排障视图
├── result.json                  # 机器可读结论
├── checkpoints/                 # 快照清单 + blobs/（A2，仅在启用 checkpoint 时）
├── idempotency.jsonl            # 写工具幂等账本（A3）
└── tool-output/<seq>-<工具>-stdout.txt / -stderr.txt
```

`result.json` 字段：`schema_version`、`task_file`、`workspace`、`session_id`、`trace_id`、`model`、`harness_git_commit`、`checkpoint_mode`、`status`、`reason`、`exit_code`、`duration_ms`、`steps`、`usage`、`files_changed`、`limits`、`checkpoints`、`idempotency`、`error`。

上限与退出码：

| 上限 | 默认 | 说明 |
|---|---|---|
| `max_steps` | 18 | 只可调低；`--max-steps 30` 会被钳到 18 |
| `timeout_ms` | 180000 | 从本轮第一次模型请求开始计时，不含启动与读配置 |
| `max_tool_failures` | 3 | 连续失败的 `tool/result` 达到阈值即熔断；任意一次成功清零，计数不分工具 |

| 退出码 | 含义 |
|---|---|
| 0 | 运行到结论（任务未解也算；`max-tokens` 同此） |
| 1 | harness 自身或模型调用失败 |
| 2 | 参数或配置错误（含 `--headless` 与 `--ask` 同用、非法的 `--checkpoint-mode`） |
| 3 | 触发上限：步数耗尽、总超时、连续工具失败 |

熔断只终止本轮，不做自动重放或自动重试：幂等键与重试路由属于 A3，提前做会与其冲突。`result.json` 与 `trace.md` 在 `finally` 中同步写入，写完才返回退出码，异常与熔断同样落盘。

`eval.config.json` 示例：

```json
{
  "model": "deepseek-chat",
  "max_steps": 18,
  "timeout_ms": 180000,
  "max_tool_failures": 3,
  "checkpoint_mode": "none",
  "auto_approve": true
}
```

优先级：默认值 ← `eval.config.json` ← 环境变量 ← 命令行。

## Checkpoint 与回滚（A2）

`--checkpoint-mode` 控制是否在运行中保存工作区快照、以及失败后是否自动回滚。

| 模式 | 何时存档 | 何时回滚 |
|---|---|---|
| `none` | 不存档 | 不回滚（默认） |
| `visible_test` | 仅在 Agent 主动调用 `run_tests` 且**退出码为 0** 时 | 连续 `test_failure_threshold`（默认 2）次 `run_tests` 非 0，或剩余步数只剩 2 时测试仍为红 |
| `random` | 每 `random_checkpoint_interval`（默认 2）个编辑步（`write_file` / `edit_file` / `run_terminal`） | 同 `visible_test` |

回滚次数上限 `max_rollbacks = 2`，用完不再恢复。回滚后连续失败计数清零，避免一次误尝试立刻吃掉第二次额度。预算兜底在**剩余 2 步**时触发：留 1 步重做修改、1 步验证，不会刚回滚就撞上 `max_steps`。

存档是内容寻址的：`<log-dir>/checkpoints/blobs/<sha 前两位>/<sha>` 只存一份相同内容，清单 `<checkpointId>.json` 记录路径与 SHA-256。回滚按清单写回，并删除清单之外的新文件——否则 Agent 误建的模块会留下来干扰后续执行。快照排除 `.git`、`node_modules`、`.venv`、`dist`、`build`、`runs` 以及**任何 `tests/private` 路径**。

四条不泄漏约束：

1. `run_tests` 零参数，命令只来自 harness 配置；
2. 遍历时显式排除 `tests/private`，即使它误留在沙箱也不进 blob；
3. 回滚提示只写恢复/删除的文件数与触发原因，不写用例名与断言；
4. 系统提示词不出现任何靶场文件名或题目提示。

一次回滚会写 `checkpoint/rollback`，随后追加一条 `user/message`（`source.kind = "checkpoint-rollback"`）告诉模型「已回到哪个检查点、恢复了多少文件、还剩几次额度，请先 `read_file` 再改」。历史里的失败轨迹保留，不做重写。

相关配置：

```json
{
  "checkpoint_mode": "visible_test",
  "test_command": "node --test tests/public",
  "max_rollbacks": 2,
  "test_failure_threshold": 2,
  "random_checkpoint_interval": 2
}
```

对应环境变量：`ASTRA_TEST_COMMAND`、`ASTRA_MAX_ROLLBACKS`、`ASTRA_TEST_FAILURE_THRESHOLD`、`ASTRA_CHECKPOINT_INTERVAL`。`result.json.checkpoints` 汇总 `saved` / `rolled_back` / `last_id`，`trace.md` 有独立的「Checkpoint」时间线。

`run_tests` 的红色结果记 `error.code = "TEST_FAILED"`，并且**不计入** A1 的「连续工具失败」熔断——测试失败是待消费的信号，不是工具坏了。

单测与脚本化 e2e（不调模型）在 `harness/packages/core/checkpoint/test/`：

```bash
node --test harness/packages/core/checkpoint/test/*.test.ts
```

## 工具策略与幂等（A3）

执行器在执行前先按 `sideEffect` 路由，判定与执行分离：

| 分类 | 重试 | 账本 | 守卫 |
|---|---|---|---|
| `read` | 最多 2 次指数退避（100ms / 300ms），且只对 `ETIMEDOUT`、`ECONNRESET`、`EBUSY` 这类瞬态**抛出**错误 | 不记 | 路径须在工作区内 |
| `write` | 不自动重试 | 记；同键重放直接返回记录结果 | 路径须在工作区内；`tests/**` 直接拦截 |
| `destructive` | 不重试（`retryable: false`） | 不记（命令行效果无法按参数判定） | 命令黑名单 + `tests/` 写入模式扫描 |

两条硬规则：**返回型 `isError` 一律不重试**（读不到文件是确定性结果，重试只浪费步数）；**命令不进账本**（同一行命令在不同 cwd / 环境下效果不同，按参数哈希声称幂等是假的）。

幂等键：

```text
sha256(trace_id + step_scope + tool + normalized_args)     # step_scope = "turn:stepIndex"
```

调用 id 被**故意排除**：模型重发同参调用时 id 会变，含进去就永远命不中。参数先按键名排序再序列化，避免键序分叉。账本 `<log-dir>/idempotency.jsonl`（交互模式为 `<session-dir>/idempotency.jsonl`），一行一条，首次记录胜出；命中时 `tool/result.replayed = true`，模型看到的是记录下来的结果，底层不再执行。

范围要说清：键里带 per-turn 的 `trace_id`，所以保证的是「同一回合、同一步、同参」的重复派发（执行器重试、崩溃后重放同一 step）只落一次盘；**跨回合的主动重发不视为重复**，会真的执行。

守卫与错误码：

```json
{"isError":true,"content":"Blocked by policy: 路径不在工作区内：../escape.txt","summary":"策略拦截",
 "error":{"name":"PolicyBlockedError","code":"ERR_POLICY_BLOCKED","retryable":false}}
```

- `workspaceOnly`：headless（或带 `--log-dir`）默认开，交互默认关；`ASTRA_WORKSPACE_ONLY=0` 或配置 `"workspace_only": false` 可关。判定前统一把 `\` 归一成 `/`，因此 `tests\public\x.ts` 不会被漏掉。
- 命令黑名单默认拦截 `rm -rf /`、`git checkout -- tests/`、`git reset --hard`、`git clean -fd`、`chmod -R`、`sed -i … tests/`、`> tests/…`、`mv … tests/` 等；配置 `blocked_commands` 可追加正则。这是**防误操作层**，真正的隔离仍靠评测沙箱的文件系统权限。

`session/src/repair.ts` 不再让模型「按工具语义自己判断能否重试」，只陈述事实：若该调用已执行，harness 会用账本重放记录结果；否则视为效果未知、先核对工作区。

相关配置：

```json
{
  "workspace_only": true,
  "blocked_commands": ["npm\\s+publish"]
}
```

`result.json.idempotency` 汇总 `recorded` / `replayed` / `blocked`；`trace.md` 时间线的状态列会出现「重放」「拦截」。

测试（含 Before/After 夹具 `test/fixtures/{before,after}.jsonl`）：

```bash
node --test harness/packages/core/tool-policy/test/*.test.ts
```

## 压缩与重试

- 每次请求前测量上一条请求的体积（启发式 chars/4，中文会低估），超过阈值（`min(窗口×0.8, 窗口−输出上限−headroom)`）先裁剪超长工具结果，再摘要较早历史：保留最近约 16% 的消息预算，其余替换为一条 checkpoint 消息。整个过程写在会话日志里（`compaction/start|summary|end`），可回放。
- 服务端返回上下文溢出（HTTP 400 且文案匹配）时，先压缩再原样重发一次；仍失败才报错。
- 传输失败、限流、5xx、超时、空回复按指数退避重试（0.5s 起，上限 10s，最多 5 次；尊重 `Retry-After`），每次重试先写 `llm/retry` 再写 `llm/retry-started`。
- 每步开始前注入一条 `time-context` 用户消息（默认 10 分钟刷新一次），让模型知道当前时间，又不会污染可缓存的系统提示词。

## 会话文件

每次对话写入 `sessions/<时间戳>-<随机>.jsonl`，一行一个事件：`cwd`、`model/selection`、`user/message`、`assistant/message`、`tool/call`、`tool/result`、`turn/start|end`、`step/start|end`、`request/header`、`llm/retry`、`compaction/*`。带 `surfaceOp: "append"` 或 `replace` 的事件进入模型可见历史；恢复时按事件重放，若尾部停在未闭合的回合（崩溃、被杀），会补上 `tool/result`、`step/end`、`turn/end {reason: interrupted}` 后再继续。

每条事件顶层带 `sessionId`、`seq`（会话内单调递增）与 `time`；`turn/start` 之后的事件还带 `traceId`（32 位 hex，W3C trace-id 形状），同一回合的请求头、工具调用与结束事件共用它。轨迹分析按 `(sessionId, seq)` 排序、按 `traceId` 聚合；将来接 OTLP 时分别映射为 `session.id`、`event.seq`、`trace_id`，日志字段不用改。

`run/start` 紧跟 `turn/start`，写入版本四元组：`model`、`promptHash`（系统提示词 SHA-256）、`toolsetHash`（工具名、描述与 schema 的稳定 SHA-256）、`harnessGitCommit`（本仓库 HEAD，取不到时为 `unknown`），启用时还记录 `checkpointMode`。`tool/call` 与 `tool/result` 都带 `stepIndex`（0 基）、`timestamp`（ISO-8601）、`promptTokens` / `completionTokens`；`tool/result` 另有 `durationMs`、工具名 `name`、命令类工具的 `exitCode` 与结构化 `error: { code, retryable, message }`。`write_file` / `edit_file` 的结果还带 `stateBefore` / `stateAfter`（路径、SHA-256、字节数）与 `unifiedDiff`。

启用 checkpoint 后，事件流里还会出现 `checkpoint/save`（检查点 id、模式、原因、文件数、字节数）与 `checkpoint/rollback`（检查点 id、触发原因、恢复/删除数、第几次回滚）；回滚随后追加一条 `source.kind = "checkpoint-rollback"` 的 `user/message`。写工具命中幂等账本时，`tool/result` 带 `replayed: true`；被策略拦截时 `error.code = "ERR_POLICY_BLOCKED"`。

同一目录下的 `traces/trace.jsonl` 是跨会话的事件镜像，每行与会话日志一致，靠 `sessionId` 区分；单机轨迹分析直接读它即可，不必逐个会话文件扫。

`run_terminal` 的输出在进入历史前做头 32KB + 尾 8KB 截断；headless 模式下完整 stdout/stderr 另写到 `<log-dir>/tool-output/<seq>-run_terminal-<stream>.txt`，文件名里的 `seq` 就是对应 `tool/result` 事件在 `trace.jsonl` 中的 `seq`（不另起计数器），`tool/result.spill` 记录路径、字节数与是否因超过 8 MiB 丢尾。`read_file` 不复制大文件，只记录原始路径与 `offset` / `limit`，原文仍在工作区。

## 目录

```text
cli/
├── index.ts          # 入口：参数解析 + 组合根 + 单次/Headless 分派
├── package.json
└── src/
    ├── config.ts     # .env 解析、选项、eval 配置、默认值
    ├── headless.ts   # 无交互运行：退出码、result.json、超时与熔断
    ├── trace-md.ts   # trace.md：时间线 / 文件变更 / 错误
    ├── policy.ts     # 工具策略：账本路径与路由开关装配
    ├── models.ts     # models.json：别名、地址、密钥引用
    ├── prompt.ts     # 系统提示词段落
    ├── render.ts     # 颜色、工具块、用量行
    ├── repl.ts       # readline 交互与斜杠命令
    ├── select.ts     # 菜单选择器
    ├── secret.ts     # 密钥输入（不回显）
    └── waiting.ts    # 等待指示器（圆点 + 计时）
```
