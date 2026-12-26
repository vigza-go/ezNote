# 轻记 - 轻量协同笔记

基于 Vue 3 + TypeScript、Node.js 和 Yjs 的轻量级协同图文笔记应用。
<img width="2880" height="1509" alt="image" src="https://github.com/user-attachments/assets/45a2ffc4-fa15-4cd8-a340-a3571cf68b82" />
<img width="2880" height="1488" alt="image" src="https://github.com/user-attachments/assets/77ea8db4-7a46-49d7-9bf4-a1ee7e3a4dec" />

## 特性

- **轻量**：原生 Node.js，无数据库依赖，数据以 JSON 文件存储
- **协同**：基于 Yjs CRDT 的实时协同编辑，支持多人同时编辑
- **图文**：支持粘贴/拖拽上传图片，图片独立存储
- **美观**：现代化 UI，支持暗色模式
- **备份**：支持webdav自动备份
- **日报**：独立的每日清单模块，按天记录 + 多日总览表格，与笔记系统互不干扰

## 快速开始

建议使用 Node.js 22.13+ 或 24 LTS。本地已在 Node.js 20.20.2 上验证。

```bash
npm ci
# 首次使用：复制 .env.example 为 .env，填写 AUTH_PASS 和 AUTH_TOKEN，不要覆盖已有 .env
npm run build
npm start
```

访问 http://localhost:3000 。生产环境只运行 Node 服务，Vite 生成的 `dist/` 不提交到 Git。
从旧版更新时需安装新依赖并重新构建，已有 `data/` 不必迁移。上线后各设备请刷新页面，避免旧前端跳过版本校验。

## 开发与测试

- `npm run dev`：构建后启动本地服务，使用 `.env` 中的端口。
- 需要前端热更新时，保持 Node 服务运行，另开终端执行 `npm run dev:ui`。打开 Vite 打印的本地地址，API、图片和 WebSocket 会代理到 Node 端口。
- `npm run typecheck`：检查 TypeScript 和 Vue 模板。
- `npm test`：类型检查、生产构建和浏览器回归。使用本机安装的 Chrome（也可设置 `CHROME_PATH` 指向 Chromium 可执行文件），测试服务使用临时数据目录和独立凭据。

## 多端编辑

- 笔记正文使用 Tiptap + Yjs。按需加载编辑器，仅为当前文档连接 WebSocket，浏览器用 y-indexeddb 按文档保存增量。断网后可以继续写，已写入本机的修改在联网后用同一浏览器重新打开原文档时合并。未同步时会阻止站内切换。
- 本机缓存不是云备份，也没有额外加密。请在可信设备上使用。清除网站数据、无痕窗口关闭或浏览器回收存储都会影响离线恢复。启动页面、登录、图片上传和读取仍需网络；标题和日报不走 IndexedDB。
- 登录或持令牌读取笔记列表时，服务器会签发 HttpOnly、SameSite=Strict 的会话 Cookie，供同站图片和 WebSocket 使用。API 仍需令牌；反向代理需转发原始 Host、Cookie、Upgrade 和 X-Forwarded-Proto，公网使用 HTTPS。
- 标题提交携带原始 `baseTitle`，日报提交携带读取时的 `baseUpdatedAt`（新的一天为 `null`）。服务端在同一写入队列中比较版本并保存；冲突返回 409 和 `current`。旧客户端不带这些字段时仍按旧协议保存。
- 日报保存前后分离草稿和服务器版本。两端改不同栏自动合并，同一栏冲突时展示另一端内容，由用户选择保留哪一份。单日视图恢复到前台时及停留期间每 10 秒检查更新，不替换正在编辑的草稿。

## 数据目录

```
data/
├── notes/     # 笔记 JSON 文件
├── images/    # 上传的图片
├── yjs/       # Yjs 协同状态文件
└── daily/     # 日报，一天一个文件，如 2026-11-08.json
```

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
| GET | /api/notes | 获取所有笔记 |
| POST | /api/notes | 创建笔记 |
| GET | /api/notes/:id | 获取单个笔记 |
| PUT | /api/notes/:id | 更新标题（正文走 WebSocket） |
| DELETE | /api/notes/:id | 删除笔记 |
| POST | /api/upload | 上传图片 |
| GET | /api/daily/:date | 读取某天日报，不存在返回空骨架 |
| PUT | /api/daily/:date | 保存某天日报 |
| DELETE | /api/daily/:date | 删除某天日报 |
| GET | /api/daily?to=&days= | 区间查询，给总览表用（days 默认 14，上限 366） |
| GET | /api/daily/dates | 已有记录的日期列表 |

## 技术栈

- **后端**：Node.js 原生 HTTP、ws、y-protocols、Yjs。
- **前端**：Vue 3 单文件组件、TypeScript、Vite、原生 CSS。笔记使用 Tiptap、ProseMirror 和 y-websocket，日报仅使用 Vue 和 HTTP。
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
