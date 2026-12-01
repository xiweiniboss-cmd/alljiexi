# alljiexi

粘贴分享文字后，浏览器会识别平台。提交时，抖音、快手、小红书、B站和 YouTube 的作品链接会交给 RedFox 解析，在当前页展示媒体链接。微博和 TikTok 通过 `#url=` 跳转并预填原链接。本站解析失败时也可手动前往分站。

## 部署

Cloudflare Pages 使用仓库根目录，输出目录为 `public/`，无需构建命令。根目录下的 `functions/api/parse.js` 提供解析接口。在 Pages 项目的环境变量中添加加密的 `REDFOX_API_KEY` 后重新部署。预览和生产环境分别配置。生产环境还需配置加密的 `TURNSTILE_SECRET_KEY`，与首页的公开 sitekey 配对，并绑定已有 `rate_counter(k,n,last,exp)` 表的 D1 数据库为 `PARSE_DB`。总入口只接受来自 alljiexi.pages.dev、用途为 parse 的验证。五个站内解析平台共用独立的 alljiexi 计数，每 IP（IPv6 按 /64）每个北京时间自然日 20 次，间隔 60 秒，上游调用前原子计数。

`functions/api/redfox-balance.js` 提供只读的 RedFox 余额查询，供运营汇总使用，不面向页面。除 `REDFOX_API_KEY` 外，还需配置加密的 `BALANCE_TOKEN`。请求须为 GET，并在 `Authorization: Bearer` 中携带该令牌。

## 改站点

在 `public/sites.mjs` 修改站点网址、域名列表和启用状态。`redfox` 指定 RedFox 接口的平台名，省略时直接跳转。

## 测试

运行 `npm test`。
