# tool-executor-native

原生工具执行器：模型给什么就按顺序执行什么，不经过代码生成或沙箱。策略判定在审批之前，被拦截的调用不会弹确认。

## 接口

```ts
const executor = new NativeToolExecutor({
  approve: async (tool, call) => boolean, // 仅 sideEffect 非 read 的工具会询问
  policy: { config, ledger },             // 省略即"每次调用只跑一次、不做守卫"
})

const { results } = await executor.execute(
  { calls, signal, cwd, traceId, stepScope, spill },
  tools,
)
executor.stats() // { recorded, replayed, blocked }
```

`describe(tools)` 返回发给模型的 schema 与已知工具名。`stepScope` 是 `turn:stepIndex`，与 `traceId` 一起构成幂等键；`spill.baseSeq` 让第 i 个调用的完整输出落在 `baseSeq + i` 对应的文件上，与 `tool/result` 的 `seq` 对齐。

## 策略路由

| 分类 | 行为 |
|---|---|
| `read` | 只对**抛出**的瞬态错误退避重试，最多 2 次（100ms / 300ms）；返回型失败一次就停 |
| `write` | 先查账本，命中直接返回记录结果并标 `replayed`；未命中执行后记账 |
| `destructive` | 不重试、不记账，只受路径与命令守卫约束 |
| 任意 | 命中 `ERR_POLICY_BLOCKED` 时不进入审批、不记账、不启动子进程 |

重试只覆盖 `ETIMEDOUT`、`ECONNRESET`、`EBUSY`、`EMFILE`、`RATE_LIMIT` 一类瞬态码；`ENOENT` 这种确定性失败重试没有意义。

## 失败如何转成结果

模型不会看到异常，只会看到一条 `tool` 消息：

| 情况 | `content` | `error.info.code` |
|---|---|---|
| 调用前已被取消 | `The tool call was cancelled before it started.` | `ABORTED_BEFORE_DISPATCH` |
| 未知工具 | `unknown tool "..."` | `UNKNOWN_TOOL` |
| 参数不是 JSON 对象 | 参数错误说明 | `INVALID_TOOL_ARGUMENTS` |
| 策略拦截 | `Blocked by policy: …` | `ERR_POLICY_BLOCKED` |
| 用户拒绝 | `The user declined this tool call.` | `APPROVAL_REJECTED` |
| 账本里记录过失败 | 原记录内容 | `REPLAYED` |
| 工具体抛错 | 错误信息（取消时换成取消说明） | `ABORTED` 或错误自身信息 |
| 工具体返回失败但没带 `error` 字段 | 原 `content` | 用 `content` 兜底补充 |

失败的 `error` 与 `ToolFailure` 同构：`{ message, info: { name, code } }`。只写 `{ name, code }` 会让上游的 `structuredToolError` 读不到 `info`，把错误码退化成 `TOOL_ERROR`——这是 A3 顺手修掉的旧缺陷。

执行严格按模型给出的顺序串行进行；一次调用失败不影响后续调用。
