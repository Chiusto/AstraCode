# tool-policy

把工具契约里的 `sideEffect` 落成执行器能直接执行的确定性策略：重试、幂等账本、路径与命令拦截。

## 分类与路由

| `sideEffect` | 自动重试 | 进账本 | 守卫 |
|---|---|---|---|
| `read` | 是，最多 2 次，退避 100ms / 300ms | 否 | 路径必须落在工作区内 |
| `write` | 否 | 是 | 路径必须落在工作区内；`tests/**` 直接拦截 |
| `destructive` | 否 | 否 | 命令黑名单；`tests/` 写入模式 |

两条硬规则：

- **返回 `isError` 一律不重试。** 读不到文件是确定性结果，重试只会白烧步数；只有抛出瞬态错误（超时、连接重置、`EBUSY` 一类）才退避重试。
- **命令不进账本。** 同一行命令在不同 cwd、环境变量和后台进程下效果不同，按参数哈希声称幂等是假的；`run_terminal` 只做拦截。

## 接口

```ts
const verdict = evaluateCall(tool, args, {
  cwd,
  workspaceOnly: true,
  stepScope: '3:0',   // turn:stepIndex
  traceId,
})
// { effect, retryable, blocked?, blockedReason?, key? }
```

`key` 只在 `write` 类工具上产生；`blocked === true` 时执行器直接返回 `ERR_POLICY_BLOCKED`，不启动子进程、不写账本。

## 幂等键

```text
key = sha256(traceId + stepScope + tool.name + normalizedArgs)
```

- `stepScope` 是 `turn:stepIndex`，**不含 `callId`**：模型重发同参调用时 `callId` 会变，含进去就永远命不中。
- `normalizedArgs` 先解析，再按键名排序递归序列化，避免键序不同算出不同键。

## 账本

`<log-dir>/idempotency.jsonl`，append-only，一行一条：

```json
{"key":"…","tool":"append_file","step":"2:0","at":"2026-11-30T08:00:00.000Z","outcome":"ok","content":"…","summary":"追加 12 字节","fileChange":{…}}
```

- 首写胜出；进程启动时全量读入内存，命中即返回记录结果，并给 `tool/result` 打 `replayed: true`；
- 单条 `content` 上限 32KB，超出截断并标注，完整输出在 `tool-output/`；
- 只记 `write` 的成功结果与确定性失败，瞬态失败不记，允许下次真正重试。

**覆盖范围**：键含 per-turn `traceId`，所以只保证「同一回合、同一步、同参」的重复派发只落一次盘（执行器重试、崩溃后重放同一 step）。跨回合的主动重发会被视为新调用，真的执行——不假装幂等。

## 守卫

- 路径先 `resolve` 再 `relative`，跳出工作区即拦截；`workspaceOnly` 由 CLI 决定（headless 默认开、交互默认关），可被配置或环境变量覆盖；
- 所有路径在比较前先 `replace(/\\/g, '/')`，Windows 反斜杠不会绕过 `tests/` 判定；
- 默认黑名单覆盖 `rm -rf /`、`git checkout -- tests/`、`git reset --hard`、`git clean -fd`、`chmod -R`、`chown -R`、`sed -i … tests/`、重定向写入 `tests/`、`mv … tests/`、`truncate … tests/`；`blocked_commands` 可追加正则，坏正则不影响默认表；
- **黑名单是防误操作层，不是隔离层**，真正的隔离依赖外部沙箱权限。

## 测试

```bash
node --test harness/packages/core/tool-policy/test/*.test.ts
```

`test/fixtures/{before,after}.jsonl` 是同参重放两次的实测基线：关闭账本时执行 2 次、文件 2 行；开启后执行 1 次、文件 1 行、第二次 `replayed: true`。测试会重算并与夹具逐字段比对。
