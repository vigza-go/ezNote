# 轻记 - 轻量协同笔记

基于 Vue 3 + TypeScript、Node.js 和 Yjs 的轻量级协同图文笔记应用。
<img width="2880" height="1509" alt="image" src="https://github.com/user-attachments/assets/45a2ffc4-fa15-4cd8-a340-a3571cf68b82" />
<img width="2880" height="1488" alt="image" src="https://github.com/user-attachments/assets/77ea8db4-7a46-49d7-9bf4-a1ee7e3a4dec" />

## 特性

- **轻量**：原生 Node.js，无数据库依赖，数据以 JSON 文件存储
- **协同**：基于 Yjs CRDT 的实时协同编辑，支持多人同时编辑
- **图文**：支持粘贴/拖拽上传图片，图片独立存储
- **美观**：现代化 UI，支持暗色模式
- **备份**：WebDAV 自动备份，异步打包、流式上传
- **日报**：独立的每日清单模块，按天记录 + 多日总览表格，与笔记系统互不干扰
- **日记**：一天一篇图文，日历选日、按月回看、全文搜索，可选心情和天气

## 快速开始

建议使用 Node.js 22.13+ 或 24 LTS。本地已在 Node.js 20.20.2 上验证。

```bash
npm ci
# 首次使用：复制 .env.example 为 .env，填写 AUTH_PASS 和 AUTH_TOKEN，不要覆盖已有 .env
npm run build
npm start
```

访问 http://localhost:3000 。前端构建到 `dist/`，后端编译到 `dist-server/`，都不提交 Git。启动入口仍是 `server.js`，不需要修改 PM2 入口。构建机需安装开发依赖（生产环境可用 `npm ci --include=dev` 构建），运行时只需要 Node 和生产依赖。
从旧版更新时需安装新依赖并重新构建，已有 `data/` 不必迁移。上线后各设备请刷新页面，避免旧前端跳过版本校验。

## 开发与测试

- `npm run dev`：构建后启动本地服务，使用 `.env` 中的端口。
- 需要前端热更新时，保持 Node 服务运行，另开终端执行 `npm run dev:ui`。打开 Vite 打印的本地地址，API、图片和 WebSocket 会代理到 Node 端口。
- `npm run build:server`：仅编译后端。修改服务端后，需重新编译并重启进程。
- `npm run typecheck`：检查前后端 TypeScript 和 Vue 模板。
- `npm test`：类型检查、生产构建、浏览器回归和备份解压校验。使用本机安装的 Chrome（也可设置 `CHROME_PATH` 指向 Chromium 可执行文件），测试服务使用临时数据目录和独立凭据。
- `npm run test:memory`：独立内存压测，默认 60 秒。例如 `EZNOTE_STRESS_SECONDS=300 npm run test:memory` 跑 5 分钟。生成 500 篇模拟笔记、64 MiB 随机图片，上传到本机模拟 WebDAV，同时用 5 个客户端持续编辑、切换、请求列表和全文搜索。不读项目的 `.env` 或 `data/`，临时目录建议留 200 MB 空间。断开后检查房间释放和落盘；以 Node 服务进程的峰值 RSS 为准，达到 150,000,000 字节则失败，不含客户端和外部 zip 进程。

## 使用

电脑用最左侧的主导航切换笔记、日报和日记，手机用底部导航。在同一个标签页里来回切换，会记住选中的笔记、日报日期和总览选项、日记日期和日历或搜索状态。刷新页面后重新从笔记列表开始。

笔记列表每次只取 50 条摘要，接近底部时自动接着加载，编辑期间不重新排队。搜索会查标题和完整正文，不受已加载页数限制。服务启动后首次打开列表会扫描 JSON，在内存中只索引编号和更新时间；以后由当前进程维护。手动导入文件请停服操作，重启后再查看。

点击日报顶部的日期可直接选日。如果日报保存失败，页面会保留当前草稿，重试成功后再切换。

## 日记

首次点击「日记」直接打开今天，不需要标题。再次打开同一天会接着写。可以点图片按钮选图，也可以粘贴、拖入图片。选中文字可用浮动工具栏，行首输入 `[ ] ` 可创建待办。

- 桌面侧栏可切换月份，点月份可跳转，有记录的日期下方有圆点。按时间倒序展示当月日记，搜索框查所有月份。手机点编辑区左上角的日历图标回到日历与时间线。
- 日期按设备的本地时区计算。清空正文、图片、心情和天气后，该日不再出现在时间线。只浏览未填写的日期不会创建日记文件。
- 日记与日报、普通笔记分开存储和搜索，但共用登录账号。**能登录该账号的人可以读写全部日记**，没有独立密码或端到端加密。

## 多端编辑

- 笔记和日记正文使用 Tiptap + Yjs。按需加载编辑器，仅为当前文档连接 WebSocket，浏览器用 y-indexeddb 按文档保存增量。断网后可以继续写，已写入本机的修改在联网后用同一浏览器重新打开原文档时合并。未同步时会阻止站内切换。
- 本机缓存不是云备份，也没有额外加密。请在可信设备上使用。清除网站数据、无痕窗口关闭或浏览器回收存储都会影响离线恢复。启动页面、登录、图片上传和读取仍需网络；标题和日报不走 IndexedDB。
- 登录或持令牌读取笔记列表时，服务器会签发 HttpOnly、SameSite=Strict 的会话 Cookie，供同站图片和 WebSocket 使用。API 仍需令牌；反向代理需转发原始 Host、Cookie、Upgrade 和 X-Forwarded-Proto，公网使用 HTTPS。
- 标题提交携带原始 `baseTitle`，日报提交携带读取时的 `baseUpdatedAt`（新的一天为 `null`）。服务端在同一写入队列中比较版本并保存；冲突返回 409 和 `current`。旧客户端不带这些字段时仍按旧协议保存。
- 日报保存前后分离草稿和服务器版本。两端改不同栏自动合并，同一栏冲突时展示另一端内容，由用户选择保留哪一份。单日视图恢复到前台时及停留期间每 10 秒检查更新，不替换正在编辑的草稿。

## 备份与恢复

配置 WebDAV 后启动时备份一次，此后按服务器本地时间每天 03:00 备份。主机需有 `zip`，回归测试还需要 `unzip`。用子进程从 `data/` 创建临时 ZIP，跳过未完成的 `.tmp`，以 WebDAV PUT 和 Basic 认证流式上传到指定目录（需已存在）。使用最终 HTTPS 地址及可信证书，不跟随重定向。失败时最多尝试 10 次，同一进程不并行打包。

临时目录需留出一份压缩包的空间。远端默认覆盖同名文件，**不是历史版本**。备份只含打包时已落盘的文件，不是跨文件事务快照。恢复前先停服、留存现有数据，解压到临时目录核对整个 `data/`，不要只还原 JSON。

## 数据目录

```
data/
├── notes/     # 笔记 JSON 文件
├── images/    # 上传的图片
├── yjs/       # Yjs 协同状态文件
├── daily/     # 日报，一天一个文件，如 2026-11-08.json
└── diary/     # 日记，例如 2026/12/2026-12-26.json 和同名 .yjs
```

日记的 `.yjs` 保存图文和心情、天气；`.json` 只存搜索和时间线所需的文本、图片标记及心情天气。清空日记后会保留 `.yjs` 中的删除记录，避免离线设备把旧文重传回来。恢复备份时请一起恢复图片和快照。图片可能被多篇笔记或日记引用，因此删除笔记不再根据正文中的链接删除图片文件。

日报文件格式（只有内容，没有 CRDT）：

```json
{
  "date": "2026-11-08",
  "sections": [
    { "key": "done",  "title": "今日完成", "type": "list", "items": [{ "text": "修 gkd 脚本", "checked": true }] },
    { "key": "plan",  "title": "明日计划", "type": "list", "items": [] },
    { "key": "issue", "title": "问题与思考", "type": "text", "text": "" }
  ],
  "updatedAt": "2026-11-08T08:00:00.000Z"
}
```

三栏全空时不落盘（自动删文件），所以目录里只有真正记录过的日期。

## API 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | /api/notes?limit=50&cursor=… | 分页摘要，limit 1–100。首屏省略 cursor，返回 `{ items, next }`，next 为 null 表示结束 |
| POST | /api/notes/search?limit=50&cursor=… | 标题和全文检索，请求体 `{"q":"关键词"}`，最多 100 字；返回摘要及命中片段 |
| GET | /api/notes | 兼容旧客户端，流式返回完整 JSON 数组 |
| POST | /api/notes | 创建笔记 |
| GET | /api/notes/:id | 获取单个笔记 |
| PUT | /api/notes/:id | 更新标题（正文走 WebSocket），加 `?summary=1` 只返回摘要 |
| DELETE | /api/notes/:id | 删除笔记 |
| POST | /api/upload | 上传图片 |
| GET | /api/daily/:date | 读取某天日报，不存在返回空骨架 |
| PUT | /api/daily/:date | 保存某天日报 |
| DELETE | /api/daily/:date | 删除某天日报 |
| GET | /api/daily?to=&days= | 区间查询，给总览表用（days 默认 14，上限 366） |
| GET | /api/daily/dates | 已有记录的日期列表 |
| GET | /api/diary?month=YYYY-MM | 日记月历与时间线摘要 |
| GET | /api/diary/:date | 读取日记文本、心情、天气和图片标记，无记录时返回 null |
| POST | /api/diary/search | 跨月搜索，正文传 `{"q":"关键词"}`，最多 100 字符 |
| WS | /diary/:date | 日记图文和心情天气同步，日期格式 YYYY-MM-DD |

## 技术栈

- **后端**：TypeScript、Node.js 原生 HTTP、ws、y-protocols、Yjs。`server/main.ts` 负责分发，鉴权、文件、笔记、日报、日记、协同和备份独立分模块。共享数据类型见 `shared/model.ts`。
- **前端**：Vue 3 单文件组件、TypeScript、Vite、原生 CSS。笔记和日记使用 Tiptap、ProseMirror 和 y-websocket，日报仅使用 Vue 和 HTTP。
- **存储**：笔记 JSON 用于标题和正文预览；富文本、图片引用、清单勾选保存在 `.yjs` 中，备份时要保留整个 `data/`。

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| PORT | 3000 | 服务器端口 |
| AUTH_USER | vigza | 登录用户名 |
| AUTH_PASS | （必填） | 登录密码，未设置则无法登录 |
| AUTH_TOKEN | （必填） | API 鉴权 token |
| WEBDAV_URL | （空） | WebDAV 备份地址，留空则跳过备份 |
| WEBDAV_USER | （空） | WebDAV 用户名 |
| WEBDAV_PASSWORD | （空） | WebDAV 密码 |
| BACKUP_NAME | ezNote-backup | 备份文件名 |
| ENABLE_BACKUP | true | 是否启用备份 |

**本地开发**：复制 `.env.example` 为 `.env` 并填写（`.env` 已被 git 忽略），`npm start` / `npm run dev` 会自动读取。

**生产部署**：真实值写在 `ecosystem.config.js` 的 `env` 里（该文件同样不入库），用
`pm2 restart ecosystem.config.js --update-env` 重启才会生效。
