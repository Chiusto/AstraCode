# 接口字段统一为 total_cents

前端团队在对接 API v2，要求所有返回金额的接口统一使用 `total_cents` 作为应付总额字段。

现状：

- 下单接口返回的是 `amount_cents`；
- 结算预览接口返回的是 `totalCents`。

要求：

- 下单与结算预览都必须新增 `total_cents`，数值与原来的应付总额一致；
- 旧字段 `amount_cents` / `totalCents` 至少保留一个版本，不能直接删除，否则老客户端会崩；
- 其余字段（items、tax_cents、discount_cents、status）保持不变；
- 不要改动金额计算逻辑。

完成后在项目根目录运行 `node --test`。
