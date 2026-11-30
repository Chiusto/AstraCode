# checkpoint

工作区快照与回滚状态机：可见测试全绿时存档，连续失败或预算将尽时回滚。

## 接口

```ts
const controller = new WorkspaceCheckpointController({
  store: new WorkspaceStore({
    root: workspace,
    checkpointDir: join(logDir, 'checkpoints'),
    // 日志目录通常在工作区外；若在工作区内，必须排除，否则快照会吞掉自己。
    excludeRoots: [logDir],
  }),
  policy: {
    mode: 'visible_test',
    maxRollbacks: 2,
    testFailureThreshold: 2,
    editInterval: 2,
  },
})
```

`agent-loop` 只依赖 `CheckpointController` 接口：每批工具执行完调用一次 `observe()`，拿到 `{ kind: 'save' }`、`{ kind: 'rollback' }` 或 `undefined`。`rollbackPrompt(action)` 生成注入给模型的提示，`summary()` 供 `result.json` 使用。单测可以直接塞一个假 controller，不碰文件系统。

## 策略与阈值

| 常量 | 默认值 | 含义 |
|---|---|---|
| `DEFAULT_MAX_ROLLBACKS` | 2 | 单回合回滚次数上限 |
| `DEFAULT_TEST_FAILURE_THRESHOLD` | 2 | 连续红测试达到几次触发回滚 |
| `DEFAULT_CHECKPOINT_INTERVAL` | 2 | `random` 模式下每 N 个编辑步存档一次 |
| `BUDGET_RESERVE_STEPS` | 2 | 剩余步数降到 2 时补一次回滚，留 1 步重做、1 步验证 |

| 模式 | 何时存档 |
|---|---|
| `none` | 不存档、不回滚 |
| `visible_test` | `run_tests` 退出码为 0 时，`reason: tests-green` |
| `random` | 每 `editInterval` 个编辑步，不看测试结果，`reason: random-interval` |

回滚只在两种情况下触发：连续红测试达到阈值（`consecutive-test-failures`），或剩余预算进入保留区且最近一次测试仍是失败态（`budget-exhausted`）。回滚后连续失败计数清零、`lastTestOk` 复位。

## 存储布局

```text
<checkpointDir>/
├── blobs/<sha256 前两位>/<sha256>   # 内容寻址，同内容只存一份
└── ck-<seq 补零六位>.json           # 清单：seq、模式、路径、sha256、字节数、跳过项
```

保留最近 5 份清单，更早的只删清单、不删 blob（GC 不在本包范围内）。`restore()` 按清单写回，并删除「当前存在但清单里没有」的文件——不回删的话，模型误建的模块会留在工作区里干扰后续步骤。

## 边界

- 遍历排除 `.git`、`.idea`、`.lm_cache`、`.venv`、`__pycache__`、`build`、`dist`、`node_modules`、`runs`；
- `tests/private` 作为工作区相对前缀整体排除，即使它误留在沙箱里也不会进快照；
- 单文件超过 8MB 跳过，记入清单的 `skipped`；
- 回滚提示只写检查点 id、恢复与删除的文件数、剩余回滚额度和原因，不含任何用例名或断言内容；
- `run_tests` 的失败只当信号：只看退出码，不解析 TAP，也不读用例名。

## 测试

```bash
node --test harness/packages/core/checkpoint/test/*.test.ts
```

覆盖往返恢复（改 / 删 / 增）、`tests/private` 与 `node_modules` 不入选且不被删、同内容去重、log-dir 自排除、清单淘汰、绿测存档、连续红测回滚与计数清零、回滚额度用尽、`random` 间隔、预算兜底、`none` 不动作，以及脚本化 e2e（假模型 + 真实工具 + 真实 store）。
