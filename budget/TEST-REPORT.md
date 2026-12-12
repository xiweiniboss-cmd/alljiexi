# 离线测试报告

## 2026-12-12 六站共享预算 Retry-After

修复后 **477 项通过，0 失败，0 跳过，0 取消**。修复前，同一组 477 项中有 17 项失败，均为新增联合用例中的等待秒数断言。原有联合用例单独跑过，已包含在下表联合测试中，不重复计数。下方历史记录不计入本次结果。

### main 基线与测试数量

先用 `git ls-remote origin refs/heads/main` 对应的远端引用记录 SHA，逐仓核对检出版本，结束前再次核对远端，六仓均未变化。测试以每轮一次完整运行为统计口径。

| 仓库 | 修复前 main SHA | 前通过 / 失败 | 后通过 / 失败 | 模拟 RedFox 调用 前 / 后 |
|---|---|---:|---:|---:|
| alljiexi | `f46b77a40befe57d84c86d4bf95d42c3bc70703d` | 80 / 0 | 80 / 0 | 113 / 113 |
| douyinqushuiyintest | `eb6ec2003d790c80f1d1b327ad1ea634f64c136b` | 24 / 0 | 24 / 0 | 35 / 35 |
| bilibilishipinjiexitest | `4c790083ccc5c6f10f67ff90b359afbd6e2fa600` | 22 / 0 | 22 / 0 | 32 / 32 |
| xiaohongshuqushuiyintest | `dd23644f3e5c824597d89993508749883c734198` | 43 / 0 | 43 / 0 | 32 / 32 |
| kuaishoujiexi | `8bbbc5e6e3caf867ae0cc1fc7f2106f45ea6d86d` | 48 / 0 | 48 / 0 | 32 / 32 |
| youtubejiexisite | `8288f14bb0d39e09c03fa77410c250324774dcf4` | 232 / 0 | 232 / 0 | 7 / 7 |
| 六站联合 | 上述六仓 | 11 / 17 | 28 / 0 | 9 / 9 |
| 合计 | | 460 / 17 | 477 / 0 | 260 / 260 |

### 动态复现与复验

时间均为北京时间。除明确标注外，下表为共享日预算拒绝的 HTTP 429。测试通过公开解析入口检查状态、原错误消息和 `Cache-Control: no-store`。修复前先用未修改的处理函数复现，扩充用例后再从六个基线 SHA 导出干净源码，只替换联合测试文件，用完全相同的用例对照。

| 场景 | 修改前 Retry-After（秒） | 修改后（秒） |
|---|---:|---:|
| 12:00:00 六站立即失败 | 43200 | 43200 |
| 12:00:00 快手回退 20 秒后 404 | 43200 | 43180 |
| 23:59:50 聚合、抖音、B 站、小红书、快手立即失败 | 10 | 60 |
| 23:59:50 快手 20 秒后 404、无媒体、网络异常、超时（四例） | 10 | 40 |
| 23:59:50 YouTube 立即失败 | 10 | 10 |
| 23:59:58.500 YouTube 两次 D1 查询共 1.8 秒，已跨日 | 2 | 1 |
| 23:59:50 快手模拟迟到 61 秒，两个截止时间均已过 | 10 | 1 |
| 12:00:00.750 聚合站拒绝、查所有者各 0.9 秒，释放预留 1.1 秒 | 43200 | 43197 |
| 23:59:59.500 聚合站预占成功，但 1.25 秒后已跨日，禁止发送 | 1 | 59 |
| 23:59:50 快手本站准入 SQL 返回花 1.5 秒，免费回退再花 20 秒 | 9 | 39 |
| 模拟 RedFox 返回 HTTP 429，YouTube 立即响应 | 60 | 60 |
| 模拟 RedFox 返回 HTTP 429，快手回退 20 秒后失败 | 60 | 40 |
| 快手共享 D1 抛错，回退 20 秒后失败，HTTP 503 | 60 | 40 |
| 快手同一操作重放，HTTP 409 | 60 | 60 |

日预算截止时间取本次准入所属北京时间日期的结束时刻。最终释放本站预留后，按 `max(1, ceil((max(retryAt, cooldownUntil) - now) / 1000))` 计算 429。五站的冷却从写入本站计数器的准入时刻开始。YouTube 主解析未加入冷却。真实上游限流沿用原有 60 秒短退避，从收到模拟上游响应起计；存储异常从异常发生起计。本站日限额、在途名额不足、重复操作和结算不确定的处理分支保留。

### 账本与保护机制

- 联合测试各用例独立建库。每轮合计从 0 增至 10 条 `rf_attempt`，预占 20 个模拟计费单位，9 条有 HTTP 确认。6 条来自六站并发消耗同一 IPv6 /64 额度，2 条为上游 429，1 条为重放前的成功操作，另 1 条为已预占但跨日未发送的记录，保守保留 2 单位。联合模拟未提供实际账单，不能把预占或 HTTP 确认当作实际扣费。
- 六站共用一个预算库、各有独立本站库。网络额度用完后第二轮六站均返回 429，等待 43140 秒，随后快手免费成功。整个用例的 RedFox 请求数和账本行数均停在 6。日预算为零的用例均为 0 次付费请求、0 条新增预占。
- 五站跨日后第 59999 毫秒仍被本站拒绝，等待 1 秒。第 60000 毫秒重新进入预算检查，次日未配置即拒绝。YouTube 可立即再次申请，仍受 20 次日限额约束。五站保留每日 30 次成功额度。
- 快手四种免费失败均释放 `rf_hold`、保留准入时间。超时用例推动实际 20 秒定时器，检查 AbortSignal。已有 29 次成功时 8 个同 IP 并发请求只有 1 个进入回退，失败仍为 29；随后免费成功返回 200，计为 30，再次请求被本站日额度拒绝。503 可免费成功或原样返回错误。409 只有最初的链接解析，不进入免费网页。
- 联合测试前后分别模拟快手免费 HTML 18 / 19 次、链接解析 42 / 45 次、媒体探测 4 / 4 次、人机验证 6 / 8 次。基线在部分用例的首个等待时间断言失败，未执行后续边界请求，故非付费次数有差异。
- 独立预算测试的 16 组账单、异常账单熔断、超预占、超时、幂等和并发断言均通过。0.29、0.57、0.58 按比例 100 分别结算 29、57、58。并发测试 50 次同网络申请放行 30 次，再用不同网络申请 20 次放行 5 次，共 35 次模拟发送、预占 70 单位。各独立套件使用各自的临时库或模拟许可，不与联合账本相加。
- 以 `budget/client.mjs` 的共享实现为准，按原有边界排除仅供聚合站使用的末尾 ESM 导出语句。五份 Worker 尾部逐字节相同，均为 11372 字节，SHA-256 为 `85073ecd5f92500aeee5bd2839565db37f731b2c715da41fd162bcc9f6b42293`。

### 复验方法与范围

Node v24.22.3。六仓以原名放在同一父目录。在每个仓库运行第一条命令，在 alljiexi 另运行第二条。YouTube 初次环境检查发现缺少 yt-dlp，有一项自动跳过；在仓库外安装 yt-dlp 2026.12.06 并通过 YTDLP 指定路径后，重新运行完整基线和修复后套件，均无跳过。仅用本地格式表和 `--simulate`。

```sh
node --import ./test/helpers/offline.mjs --test --test-reporter=tap test/*.test.mjs
node --test --test-reporter=tap budget/test/cross-sites.mjs
```

联合用例使用 Node 模拟时钟、内存 SQLite 执行 D1 SQL、精确 URL 白名单 fetch。未登记的请求直接抛错，并在用例结束检查未登记列表。独立套件另用仓库外的 Node Inspector 条件断点在共享客户端发送行计数，同时拦截套接字连接，记录均为 0 次连接。统计表不累加复跑次数。未访问真实解析服务、生产 D1 或实际积分，未部署。

### 改动与边界

- alljiexi 修改 `budget/client.mjs`、`lib/admission.mjs`、`functions/api/parse.js`、`budget/test/cross-sites.mjs` 和本报告。抖音、B 站、小红书、快手各只改 `_worker.js` 的调用参数与共享副本。YouTube 只同步 `_worker.js` 的共享副本。
- 未修改准入和结算 SQL、数据库结构、快手回退路径、YouTube 高清及反馈策略。截止时间只用于提示，不授予额度。未改 TikTok 或微博。
- 单独记录的既有行为：共享客户端对上游 429 使用 60 秒默认退避，不解析供应商自定义 Retry-After。本次保留该策略。未在生产环境实测供应商响应、D1 延迟或跨实例时钟偏差。

---

## 历史记录（此前增量修复）

在六仓已合并的共享预算版本上运行独立测试及联合测试。使用 Node v24.22.3、模拟 D1、固定时钟和模拟 fetch。聚合站通过 80 项，抖音 24 项，B 站 22 项，小红书 43 项，快手 48 项，YouTube 219 项，TikTok 17 项，联合测试 1 项。合计 454 项通过，YouTube 原有 3 项失败见下文。

16 组账单输入全部通过。按每积分 100 单位换算，0.29、0.57、0.58 分别记录为 29、57、58。预占 20、收到 0.29 时，同一次账本更新将全局开关置 0，下一次申请被拒。额外小数位向上取整，非法或不可表示的已提供数值保留预占，并在确认响应的同一事务中关闭开关。

联合测试先耗尽六站共享网络额度，再让快手免费网页返回媒体。解析成功，RedFox 调用数和预占行数均维持在 6。独立测试另覆盖共享存储缺失时的免费成功、其后本站冷却，以及重复操作 409。六站共享模块逐字比对通过。

## 初版基线

Node v24.22.3，仓库默认分支基线如下。独立测试按仓库分别运行。联合测试另计 1 项，通过。

| 仓库 | 基线 | 通过 | 失败 |
|---|---|---:|---:|
| alljiexi | d58318c | 64 | 0 |
| bilibilishipinjiexitest | 08045bf | 22 | 0 |
| douyinqushuiyintest | 32f5fa9 | 24 | 0 |
| kuaishoujiexi | cd13fe3 | 46 | 0 |
| xiaohongshuqushuiyintest | b56db03 | 43 | 0 |
| youtubejiexisite | 448301e | 219 | 3 |
| Tiktokshipingjiexitest | bcbc55c | 17 | 0 |

联合测试经过六站真实解析处理函数，使用六个本站模拟 D1、一个共享模拟 D1、固定北京时间及同一 IPv6 /64 中的多个地址。首次并发的六次模拟鉴权失败均占预算；第二轮六个新操作全部收到 429 和 Retry-After，模拟上游调用仍为六次。独立预算测试覆盖网络上限、账户日上限、安全储备、跨实例所有权、候选重复、发送与确认失败、存储超时、缺失配置、北京时间日期切换、IPv4-mapped IPv6、账单超预占熔断。慢请求占用最后一个成功名额时，后来的操作在发送上游前被拒。

YouTube 三项旧失败在同一基线的独立干净工作树复现。round2.test.mjs 的两项后台鉴权断言访问已经返回 404 的反馈接口；server-status.test.mjs 的一项界面文案断言期待“详情 ▾”。此次保留原断言。预算相关断言通过。

TikTok 独立套件和聚合站微博/TikTok 跳转测试通过。另经 GitHub 检查 weibojiexiceshi 的 wrangler.toml 指向 worker.js（blob 1a0640787b5da25005218b3709ff73cfd63f683d），该文件直接访问微博访客及状态接口，未引用 RedFox。微博独立站仅做静态检查。所有结果均来自本地模拟或源码检查，未进行生产验证。

## 修改文件

### alljiexi

- budget/REVIEW.md
- budget/TEST-REPORT.md
- budget/client.mjs
- budget/schema.sql
- budget/test/cross-sites.mjs
- functions/api/parse.js
- functions/api/redfox-balance.js
- package.json
- public/app.mjs
- public/index.html
- test/budget.test.mjs
- test/helpers/budget-d1.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse.test.mjs
- test/redfox-balance.test.mjs

### bilibilishipinjiexitest

- _worker.js
- index.html
- test/daily-quota.test.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse-admission.test.mjs
- test/parse-preview.test.mjs
- test/share-domains.test.mjs
- test/shared-budget.test.mjs

### douyinqushuiyintest

- _worker.js
- index.html
- test/daily-quota.test.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse-preview.test.mjs
- test/parse-security.test.mjs
- test/share-domains.test.mjs
- test/shared-budget.test.mjs

### kuaishoujiexi

- _worker.js
- index.html
- test/daily-quota.test.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse-admission.test.mjs
- test/parse-preview.test.mjs
- test/share-domains.test.mjs
- test/shared-budget.test.mjs

### xiaohongshuqushuiyintest

- _worker.js
- index.html
- test/daily-quota.test.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse-admission.test.mjs
- test/parse-preview.test.mjs
- test/share-domains.test.mjs
- test/shared-budget.test.mjs

### youtubejiexisite

- _worker.js
- index.html
- test/cross-midnight-cooldown.test.mjs
- test/helpers/offline.mjs
- test/helpers/permit.mjs
- test/parse-admission.test.mjs
- test/parse-failure.test.mjs
- test/parse-log.test.mjs
- test/parse-preview.test.mjs
- test/shared-budget.test.mjs
- test/turnstile.test.mjs
