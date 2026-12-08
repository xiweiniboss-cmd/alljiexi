# alljiexi

粘贴分享文字后，浏览器会识别平台。提交时，抖音、快手、小红书、B站和 YouTube 的作品链接会交给 RedFox 解析，在当前页展示媒体链接。微博和 TikTok 通过 `#url=` 跳转并预填原链接。本站解析失败时也可手动前往分站。

## 部署

Cloudflare Pages 使用仓库根目录，输出目录为 `public/`，无需构建命令。根目录下的 `functions/api/parse.js` 提供解析接口。在 Pages 项目的环境变量中添加加密的 `REDFOX_API_KEY` 后重新部署。预览和生产环境分别配置。生产环境还需配置加密的 `TURNSTILE_SECRET_KEY`，与首页的公开 sitekey 配对，并绑定已有 `rate_counter(k,n,last,exp)` 表的 D1 数据库为 `PARSE_DB`。总入口只接受来自 alljiexi.pages.dev、用途为 parse 的验证。

五个站内解析平台共用额度，每个 IP（IPv6 按 `/64`）在北京时间（`Asia/Shanghai`，UTC+8）每个自然日最多成功解析 30 次。以请求通过验证后尝试取得额度的日期为准。调用上游前原子记录 60 秒冷却，冷却跨零点继续生效。拿到可用媒体后才原子增加成功次数，上游失败或无媒体只触发冷却。用完后接口返回 HTTP `429` 和 `Retry-After`。上线沿用当日已有计数，次日零点按新规则从零开始，无需迁移 D1。

`functions/api/redfox-balance.js` 提供只读的 RedFox 余额查询，供运营汇总使用，不面向页面。除 `REDFOX_API_KEY` 外，还需配置加密的 `BALANCE_TOKEN`。请求须为 GET，并在 `Authorization: Bearer` 中携带该令牌。

## 改站点

在 `public/sites.mjs` 修改站点网址、域名列表和启用状态。`redfox` 指定 RedFox 接口的平台名，省略时直接跳转。

## 测试

用 Node.js 24 运行 `npm test`。额度测试使用内存 SQLite 执行与 D1 相同的 SQL，并模拟 Turnstile、上游响应和北京时间。测试覆盖前 30 次成功、第 31 次返回日限额提示、上游失败不扣日额度，以及跨日重新计数。
