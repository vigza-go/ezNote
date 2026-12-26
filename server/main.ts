import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { login, verifyToken } from './auth'
import { activeDocs, attachCollaboration, dropDoc } from './collaboration'
import { dailyRoute } from './daily'
import { diaryRoute } from './diary'
import { serveFrontend, serveImage, upload } from './files'
import { HttpError, sendJSON } from './http'
import { notesRoute } from './notes'
import { prepareStorage } from './storage'

async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://localhost')
    const path = url.pathname
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
    }
    if (path.startsWith('/images/')) return serveImage(req, res, path.slice(8))
    if (!path.startsWith('/api/')) return serveFrontend(res, path)

    res.setHeader('Cache-Control', 'private, no-store')
    if (path === '/api/login' && req.method === 'POST') return login(req, res)
    if (!verifyToken(req)) throw new HttpError(401, '请先登录')
    if (path === '/api/upload' && req.method === 'POST') return upload(req, res)
    if (path === '/api/notes' || path.startsWith('/api/notes/')) return notesRoute(req, res, url, dropDoc)
    if (path === '/api/daily' || path.startsWith('/api/daily/')) return dailyRoute(req, res, url)
    if (path === '/api/diary' || path.startsWith('/api/diary/')) return diaryRoute(req, res, url, activeDocs)
    throw new HttpError(404, 'Not Found')
}

async function start() {
    await prepareStorage()
    const server = createServer((req, res) => {
        route(req, res).catch(error => {
            if (res.destroyed) return
            if (res.headersSent) return res.destroy()
            if (error instanceof HttpError) return sendJSON(res, error.status, { error: error.message })
            console.error('请求处理失败:', error)
            sendJSON(res, 500, { error: 'Internal server error' })
        })
    })
    attachCollaboration(server)
    server.listen(Number(process.env.PORT || 3000), () => {
        const address = server.address()
        if (address && typeof address !== 'string') console.log('ezNote 服务器运行在 http://localhost:' + address.port)
        if (process.env.ENABLE_BACKUP !== 'false' && process.env.WEBDAV_URL && process.env.WEBDAV_PASSWORD) {
            import('./backup.js').then(({ scheduleBackup }) => scheduleBackup())
                .catch(error => console.error('定时备份启动失败:', error))
        }
    })
}

start().catch(error => {
    console.error('启动失败:', error)
    process.exitCode = 1
})
