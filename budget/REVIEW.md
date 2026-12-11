# 跨站 RedFox 成本保护审查

## 数据流与配置

六个 Pages 项目保留原有 PARSE_DB、Turnstile、下载校验及解析日志配置。在六个项目的 **Settings → Bindings** 中，分别增加名为 `REDFOX_BUDGET_DB` 的 D1 绑定，全部选择同一个专用数据库 UUID，并用同一个随机 Secret 填入 `REDFOX_NETWORK_SECRET`。核对六份部署配置中的数据库 UUID 和 Secret 版本。绑定名相同并不能证明底层数据库相同。现有 REDFOX_API_KEY 继续使用。预览使用独立的测试预算库和模拟凭证。

每个站先走原人机验证和本站准入，使用本站 rate_counter 中独立的 rf_hold: 前缀，按原始额度键对“已有成功数 + 在途数”做条件预留，再发起解析。成功写回原记录，普通失败释放预留，进程消失或结算不确定时保守保留当日预留。已有成功记录和冷却时间继续生效。YouTube 主解析每日 20 次、零冷却，其他五个入口保持每日 30 次、60 秒冷却。YouTube 的历史已扣次数继续计入当天上限。

共享传输层在每一次 fetch 前写入一条尝试记录。D1 的单条 INSERT … SELECT 同时检查网络次数、积分上限、价格、请求所有者和熔断开关。唯一约束裁决重放。业务请求使用 Idempotency-Key，重试须复用原键。跨实例重放返回 409 或先命中本站冷却；同一操作的不同候选由第一次预占的实例继续处理。未提供键的旧客户端按站点、网络、输入和北京时间日期派生身份。同日再次主动解析同一输入的客户端应使用新的操作键。每次调用手动处理重定向。确认存储故障、上游超时和响应丢失都会保留已占成本。

共享账本仅持久化网络、请求及候选的 HMAC 标识，原始 IP、URL、请求体及凭证不写入共享表。五个独立项目使用单文件 Worker，内嵌 alljiexi/budget/client.mjs 的实现；联合测试逐字校验副本。新增 RedFox 接口须经此传输层，并先登记精确路径及成本上限。原有余额查询接口也须取得许可；其原有 Bearer 鉴权和管理员响应协议保持兼容。公共解析与额度接口只报告本站额度和保护提示。

## 初始化与迁移

1. 审查通过后，在新的专用 D1 应用 schema.sql。首次建库全局开关为关闭；再次执行建表脚本保留已有开关和账本。站点 D1 不需要 DDL。
2. 先确认这把账户密钥的所有消费者都受同一预算约束。切换前暂停旧付费路径、等待在途请求结束。未受控消费者产生的成本无法由六站的数据库约束。
3. 历史失败、回退、超时及未结算成本无法可靠还原时，切换当日保持关闭，到下一北京时间自然日使用已核实的期初可用余额启用。不得用成功次数估算历史扣费，也不得按日清账或用 INSERT OR REPLACE 覆盖当日配置。恢复同一版本时重用原库、原网络密钥及同一账本。网络密钥需轮换时，在停止接单并完成核对后的北京时间日界线切换。
4. 为每个获准日期单独插入 rf_day 行。day 格式为 YYYY-MM-DD，network_limit 初始 30。daily_points 为账户当日允许支出，opening_points 为已核实且扣除了其他承诺支出的期初可用积分，reserve 为保留积分。实际允许上限取 daily_points 与 opening_points − reserve 的较小值。未获分配的新日期自动关闭。发生跨日未出账时，从新日期的期初可用额预扣全部未结算风险。避免根据未经核实的余额自动续配。
5. 在 rf_price 登记下表所列路径。points 填单次最坏计费单位；全库统一使用一种整数单位，例如百分之一积分。缺少可靠上界的路径保持未登记。不得默认使用测试中的模拟价格或零价。receipt_field 可选，仅填供应商确认表示**本次扣费**的顶层数值字段；receipt_scale 把上游单位换算为账本单位。余额字段不能作为单次扣费。缺少凭证时 actual 保持 NULL。配置字段存在时，按 JSON 数值原文换算，尾数不足一个账本单位时向上取整。负数、非数值、超出安全整数范围或无法可靠读取原文时，预占继续有效，actual 记为 NULL，并在同一 D1 批事务中关闭账户开关，等待核账。
6. 确认六站均已切换后，才为批准的日期启用 rf_day.enabled，并启用 rf_control 的唯一记录。关闭全局开关可阻止后续预占；已经取得许可的请求可能完成。改价只作用于新预占。

| 接口 | 登记路径 |
|---|---|
| 抖音、B 站、小红书、快手、YouTube | /story/api/parseWork/videoDownload/ 后分别接 douyin、bilibili、xhs、kuaishou、youtube，每条路径单独登记 |
| 小红书笔记详情 | /story/api/xhsUser/queryWorkDetail |
| 受鉴权保护的管理员余额查询 | /story/web/points/api-key/balance |

配置语句模板使用绑定参数，参数值由账户维护者提供。

```sql
INSERT INTO rf_price(path,points,receipt_field,receipt_scale) VALUES(?,?,?,?);
INSERT INTO rf_day(day,enabled,network_limit,daily_points,opening_points,reserve)
VALUES(?,0,30,?,?,?);
UPDATE rf_day SET enabled=1 WHERE day=?;
UPDATE rf_control SET enabled=1 WHERE id=1;
```

## 核账与回滚

rate_counter 原业务键的 n 表示已结算本站次数。rf_attempt 的行数是已授权尝试的保守上界；upstream_http 非空表示已收到上游响应，NULL 包括未发送和响应不确定两种情况。estimated 是预占，actual 只记录可验证账单。容量检查按每条记录的较大值累计，确认失败和低于预占的账单均不自动退款。若收到高于配置上界的实际扣费，D1 触发器会在同一语句中关闭全局开关。按供应商对账单检查差额和在途请求后由管理员决定是否重新开放。没有可信价格上界时，应用无法保证第三方最终账单。

回滚时先将 rf_control.enabled 置 0，等待已许可请求结束。旧版本忽略此开关，恢复旧代码前必须暂停旧付费入口或撤下旧实例的 RedFox 密钥。免费通道可以继续运行。保留预算 D1、当日配置、价格、网络密钥及原站点 D1。再次启用时沿用已有账本，核对未确认支出和站点剩余次数后再开放。任何迁移与回滚操作均未在生产执行。

## 离线复验

使用 Node 24。在各修改仓库运行 `node --import ./test/helpers/offline.mjs --test test/*.test.mjs`。将六个审查分支按仓库原名放在同一父目录后，在 alljiexi 运行 `node --test budget/test/cross-sites.mjs`。TikTok 回归可用相邻 alljiexi 的 offline.mjs 作 preload。默认 fetch 拒绝外部网络，测试注册模拟响应。SQLite 执行 D1 兼容 SQL；本次未使用远程 D1、真实 RedFox 或生产时钟做验证。
