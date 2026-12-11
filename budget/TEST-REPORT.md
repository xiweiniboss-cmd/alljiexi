# 离线测试报告

## 本次增量修复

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
