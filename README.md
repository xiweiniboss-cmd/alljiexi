# alljiexi

粘贴分享文字后，浏览器会识别平台。提交时，抖音、快手、小红书、B站和 YouTube 的作品链接会交给 RedFox 解析，在当前页展示媒体链接。微博、TikTok、Instagram、X 和 Threads 通过 `#url=` 跳转并预填原链接。本站解析失败时也可手动前往分站。

## 部署

Cloudflare Pages 使用仓库根目录，输出目录为 `public/`，无需构建命令。根目录下的 `functions/api/parse.js` 提供解析接口。在 Pages 项目的环境变量中添加加密的 `REDFOX_API_KEY` 后重新部署。预览和生产环境分别配置。生产环境还需配置加密的 `TURNSTILE_SECRET_KEY`，与首页的公开 sitekey 配对，并绑定已有 `rate_counter(k,n,last,exp)` 表的 D1 数据库为 `PARSE_DB`。Turnstile 域名列表需同时配置 alljiexi.pages.dev 与 mifan.loc.cc。验证回执必须匹配当前访问域名，解析与反馈用途分别为 parse 与 feedback。

五个站内解析平台共用额度，每个 IP（IPv6 按 `/64`）在北京时间（`Asia/Shanghai`，UTC+8）每个自然日最多成功解析 30 次。以请求通过验证后尝试取得额度的日期为准。调用上游前原子记录 60 秒冷却，冷却跨零点继续生效。拿到可用媒体后才原子增加成功次数，上游失败或无媒体只触发冷却。用完后接口返回 HTTP `429` 和 `Retry-After`。上线沿用当日已有计数，次日零点按新规则从零开始，无需迁移 D1。

`functions/api/redfox-balance.js` 提供只读的 RedFox 余额查询，供运营汇总使用，不面向页面。除 `REDFOX_API_KEY` 外，还需配置加密的 `BALANCE_TOKEN`。请求须为 GET，并在 `Authorization: Bearer` 中携带该令牌。

## 桌宠在线反馈

点击桌宠，在气泡里选「我需要反馈」打开对话。说明中的「在线反馈」可直接打开对话。点击「附带当前解析链接」才会将解析框中识别到的网址加入草稿，仍需点击发送。输入框支持粘贴截图，电脑端回车发送，Shift + 回车换行。会话 ID 保存在本地，鉴权凭据使用 30 天的 HttpOnly Cookie。新会话和验证过期后发送消息使用同一 Turnstile 组件，验证用途为 `feedback`。

`functions/api/chat/[route].js` 复用 allfeedback 的 `PARSE_DB`（D1 parse_log），依赖已有的 chat_sessions、chat_messages、chat_presence、rate_counter 和 blocklist 表。站长在 allfeedback 在线对话中查看和回复来源为 `alljiexi` 的消息。每条反馈可附加一个不超过 20 MB 的图片或视频。优先使用 FEEDBACK_BUCKET，未绑定时通过 allfeedback 的 `/api/attachment` 访问同一 R2 桶。两端以共享 D1 中的一次性授权核对操作、文件和上传类型，有效期 60 秒。测试使用内存数据库，test/helpers/chat.sql 来自 allfeedback 的聊天表迁移。

如果使用跨站附件转发，先发布 allfeedback 的兼容版接收端，再运行该仓库的 `shared/migrations/2026-12-25-attachment-grants.sql`。发送端自动切换到独立的 `chat_attachment_grants` 表，过期记录在后续签发时按索引清理。迁移前仅在明确缺表时兼容旧版授权。直接绑定 R2 时无需转发或申请凭据。

## 改站点

在 `public/sites.mjs` 修改站点网址、域名列表和启用状态。`redfox` 指定 RedFox 接口的平台名，省略时直接跳转。

## 测试

用 Node.js 24 运行 `npm test`。额度测试使用内存 SQLite 执行与 D1 相同的 SQL，并模拟 Turnstile、上游响应和北京时间。测试覆盖前 30 次成功、第 31 次返回日限额提示、上游失败不扣日额度，以及跨日重新计数。

## 入口卡片

站点名称、目标域名和描述以 `public/sites.mjs` 为准。变更后运行 `node scripts/sync-sites.mjs --write` 同步首页卡片和图标，再运行 `node scripts/sync-sites.mjs` 检查差异。这样首屏直接显示入口，脚本加载时无需重新排列卡片。
