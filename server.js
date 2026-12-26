const http = require('http')
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const crypto = require('crypto')
const zlib = require('zlib')
const { pipeline } = require('node:stream/promises')
const { withWriteLock, writeAtomic, getPlainTextFromDoc } = require('./storage')
const Y = require('yjs')
const { WebSocketServer } = require('ws')
const encoding = require('lib0/encoding')
const decoding = require('lib0/decoding')
const syncProtocol = require('y-protocols/sync')
const awarenessProtocol = require('y-protocols/awareness')
const { createDailyRouter } = require('./daily')
const { createDiaryRouter, isDiaryRoom, loadDiary, saveDiary } = require('./diary')

const PORT = process.env.PORT || 3000
const NOTES_DIR = path.join(__dirname, 'data', 'notes')
const IMAGES_DIR = path.join(__dirname, 'data', 'images')
const YJS_DIR = path.join(__dirname, 'data', 'yjs')
const MAX_BODY_SIZE = 1 * 1024 * 1024
const MAX_UPLOAD_SIZE = 3 * 1024 * 1024
const SAVE_DEBOUNCE_MS = 2000
const AUTH_TOKEN = process.env.AUTH_TOKEN || ''

const messageSync = 0
const messageAwareness = 1
const messageAuth = 2
const messageQueryAwareness = 3

const AUTH_USER = process.env.AUTH_USER || 'vigza'
const AUTH_PASS = process.env.AUTH_PASS || ''

if (!AUTH_TOKEN || !AUTH_PASS) {
    console.warn('警告: 未设置 AUTH_TOKEN / AUTH_PASS 环境变量，登录与 API 鉴权将不可用')
}

process.on('uncaughtException', (err) => console.error('未捕获的异常:', err))
process.on('unhandledRejection', (reason) => console.error('未处理的 Promise rejection:', reason))

;[NOTES_DIR, IMAGES_DIR, YJS_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
})

function generateId() {
    return Date.now().toString(36) + crypto.randomBytes(4).toString('hex')
}

function isValidId(id) {
    return typeof id === 'string' && /^[a-z0-9]+$/.test(id)
}

// 老版本用 XmlText.toString() 把链接等格式写进了 JSON 摘要。
// 仅对疑似旧摘要从快照取显示文本，不用正则删用户写的代码，也不改原文件。
async function listContent(note) {
    if (!isValidId(note.id) || !/<\/(?:link|bold|italic|underline|strike|code)>/.test(note.content)) {
        return note.content
    }
    const doc = new Y.Doc()
    try {
        Y.applyUpdate(doc, await fsp.readFile(path.join(YJS_DIR, note.id + '.yjs')))
        return getPlainTextFromDoc(doc) || note.content
    } catch {
        return note.content
    } finally {
        doc.destroy()
    }
}

async function getNotes() {
    const files = (await fsp.readdir(NOTES_DIR)).filter(f => f.endsWith('.json'))
    const notes = []
    for (const file of files) {
        try {
            const note = JSON.parse(await fsp.readFile(path.join(NOTES_DIR, file), 'utf-8'))
            note.content = await listContent(note)
            notes.push(note)
        } catch { }
    }
    return notes
}

async function getNote(id) {
    try {
        const content = await fsp.readFile(path.join(NOTES_DIR, `${id}.json`), 'utf-8')
        return JSON.parse(content)
    } catch {
        return null
    }
}

async function saveNote(note) {
    await writeAtomic(path.join(NOTES_DIR, `${note.id}.json`), JSON.stringify(note, null, 2))
}

async function deleteNote(id) {
    try {
        const notePath = path.join(NOTES_DIR, `${id}.json`)
        const yjsPath = path.join(YJS_DIR, `${id}.yjs`)
        
        const docInfo = docs.get(id)
        if (docInfo) {
            if (saveTimers.has(id)) {
                clearTimeout(saveTimers.get(id))
                saveTimers.delete(id)
            }
            for (const [conn] of docInfo.conns) {
                try { conn.close() } catch { }
            }
            docInfo.conns.clear()
            docInfo.ydoc.destroy()
            docInfo.awareness.destroy()
            docs.delete(id)
        }
        
        let content = ''
        try {
            const note = JSON.parse(await fsp.readFile(notePath, 'utf-8'))
            content = note.content || ''
        } catch { }
        
        try {
            const yjsData = await fsp.readFile(yjsPath)
            const tempDoc = new Y.Doc()
            Y.applyUpdate(tempDoc, yjsData)
            content = getPlainTextFromDoc(tempDoc) + ' ' + content
            tempDoc.destroy()
        } catch { }
        
        const imageRegex = /\/images\/([a-z0-9]+\.[a-z0-9]+)/gi
        const matches = content.matchAll(imageRegex)
        for (const match of matches) {
            const imageName = match[1]
            try {
                await fsp.unlink(path.join(IMAGES_DIR, imageName))
            } catch { }
        }
        
        await fsp.unlink(notePath)
        try { await fsp.unlink(yjsPath) } catch { }
        return true
    } catch {
        return false
    }
}

const docs = new Map()
const saveTimers = new Map()

function loadNote(noteId, ydoc) {
    const yjsPath = path.join(YJS_DIR, noteId + '.yjs')
    const notePath = path.join(NOTES_DIR, noteId + '.json')
    // 读取失败不注册空文档，防止客户端打开或清理时覆盖原有快照。
    fs.accessSync(notePath)
    if (fs.existsSync(yjsPath)) {
        Y.applyUpdate(ydoc, fs.readFileSync(yjsPath))
    } else {
        const note = JSON.parse(fs.readFileSync(notePath, 'utf-8'))
        if (note.content) {
            const fragment = ydoc.getXmlFragment('default')
            for (const line of note.content.split('\n')) {
                const p = new Y.XmlElement('paragraph')
                if (line) p.insert(0, [new Y.XmlText(line)])
                fragment.insert(fragment.length, [p])
            }
        }
        fs.writeFileSync(yjsPath, Y.encodeStateAsUpdate(ydoc), { flag: 'wx' })
    }
}

function getYDoc(noteId) {
    if (!docs.has(noteId)) {
        const ydoc = new Y.Doc()
        if (isDiaryRoom(noteId)) loadDiary(noteId.slice(6), ydoc)
        else loadNote(noteId, ydoc)
        const awareness = new awarenessProtocol.Awareness(ydoc)
        awareness.setLocalState(null) // 服务器本身不是一个编辑者
        const conns = new Map()
        awareness.on('update', ({ added, updated, removed }, origin) => {
            const ids = conns.get(origin)
            for (const id of [...added, ...updated]) ids?.add(id)
            for (const id of removed) ids?.delete(id)
            const packet = presence(awareness, [...added, ...updated, ...removed])
            for (const peer of conns.keys()) {
                if (peer !== origin) sendWS(peer, packet)
            }
        })

        const info = { ydoc, awareness, conns, dirty: false }
        ydoc.on('update', (update, origin) => {
            info.dirty = true
            const encoder = encoding.createEncoder()
            encoding.writeVarUint(encoder, messageSync)
            syncProtocol.writeUpdate(encoder, update)
            const message = Buffer.from(encoding.toUint8Array(encoder))

            for (const [conn] of conns) {
                if (conn !== origin && conn.readyState === 1) {
                    conn.send(message)
                }
            }

            scheduleSave(noteId)
        })

        docs.set(noteId, info)
    }
    return docs.get(noteId)
}

async function persistDoc(noteId) {
    const docInfo = docs.get(noteId)
    if (!docInfo) return false

    return withWriteLock(noteId, async () => {
        if (docs.get(noteId) !== docInfo) return false
        if (!docInfo.dirty) return true
        docInfo.dirty = false
        if (isDiaryRoom(noteId)) return saveDiary(noteId.slice(6), docInfo.ydoc)
        const note = await getNote(noteId)
        if (!note) return false
        const state = Y.encodeStateAsUpdate(docInfo.ydoc)
        const plainText = getPlainTextFromDoc(docInfo.ydoc)
        await writeAtomic(path.join(YJS_DIR, noteId + '.yjs'), Buffer.from(state))
        // 只比较正文实际内容，忽略空行格式差异。
        const normalize = text => text.replace(/\n+/g, '\n').trim()
        if (normalize(note.content || '') !== normalize(plainText)) {
            note.updatedAt = new Date().toISOString()
        }
        note.content = plainText
        await saveNote(note)
        return true
    }).catch(err => {
        docInfo.dirty = true
        console.error('持久化文档失败:', noteId, err.message)
        return false
    })
}

function scheduleSave(noteId) {
    if (saveTimers.has(noteId)) clearTimeout(saveTimers.get(noteId))
    saveTimers.set(noteId, setTimeout(() => {
        saveTimers.delete(noteId)
        persistDoc(noteId)
    }, SAVE_DEBOUNCE_MS))
}

async function closeDoc(noteId) {
    const docInfo = docs.get(noteId)
    if (!docInfo) return
    if (docInfo.conns.size === 0) {
        if (saveTimers.has(noteId)) {
            clearTimeout(saveTimers.get(noteId))
            saveTimers.delete(noteId)
        }
        const saved = await persistDoc(noteId)
        // I/O 期间可能已有新连接或新修改，不能把正在使用的实例销毁。
        if (!saved || docs.get(noteId) !== docInfo || docInfo.dirty || docInfo.conns.size || saveTimers.has(noteId)) return
        docInfo.ydoc.destroy()
        docInfo.awareness.destroy()
        docs.delete(noteId)
    }
}

const DOC_CLEANUP_INTERVAL = 60000
setInterval(async () => {
    for (const noteId of [...docs.keys()]) {
        const docInfo = docs.get(noteId)
        if (docInfo && docInfo.conns.size === 0) {
            await closeDoc(noteId)
        }
    }
}, DOC_CLEANUP_INTERVAL)

function sendWS(conn, data) {
    if (conn.readyState === 1) {
        conn.send(data)
    }
}

function presence(awareness, ids = Array.from(awareness.getStates().keys())) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageAwareness)
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, ids))
    return encoding.toUint8Array(encoder)
}

function setupWSConnection(conn, req) {
    const url = new URL(req.url, `http://localhost:${PORT}`)
    const noteId = url.pathname.slice(1)

    if (!isValidId(noteId) && !isDiaryRoom(noteId)) {
        conn.close()
        return
    }

    let docInfo
    try {
        docInfo = getYDoc(noteId)
    } catch (error) {
        console.error('笔记加载失败，保留原文件:', noteId, error.message)
        conn.close(1011, 'Document unavailable')
        return
    }
    docInfo.conns.set(conn, new Set())
    if (docInfo.awareness.getStates().size) sendWS(conn, presence(docInfo.awareness))

    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    syncProtocol.writeSyncStep1(encoder, docInfo.ydoc)
    sendWS(conn, Buffer.from(encoding.toUint8Array(encoder)))

    conn.on('message', (message) => {
        try {
            const decoder = decoding.createDecoder(new Uint8Array(message))
            const encoder = encoding.createEncoder()
            const messageType = decoding.readVarUint(decoder)

            switch (messageType) {
                case messageSync: {
                    encoding.writeVarUint(encoder, messageSync)
                    const syncMessageType = syncProtocol.readSyncMessage(
                        decoder, encoder, docInfo.ydoc, conn
                    )
                    if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
                        const encoder2 = encoding.createEncoder()
                        encoding.writeVarUint(encoder2, messageSync)
                        syncProtocol.writeSyncStep1(encoder2, docInfo.ydoc)
                        sendWS(conn, Buffer.from(encoding.toUint8Array(encoder2)))
                    }
                    break
                }
                case messageAwareness: {
                    awarenessProtocol.applyAwarenessUpdate(
                        docInfo.awareness, decoding.readVarUint8Array(decoder), conn
                    )
                    break
                }
                case messageQueryAwareness: {
                    sendWS(conn, presence(docInfo.awareness))
                    break
                }
            }

            if (encoding.length(encoder) > 1) {
                sendWS(conn, Buffer.from(encoding.toUint8Array(encoder)))
            }
        } catch (err) {
            console.error('处理 WebSocket 消息出错:', err.message)
        }
    })

    conn.on('close', () => {
        const ids = docInfo.conns.get(conn)
        docInfo.conns.delete(conn)
        if (ids?.size) awarenessProtocol.removeAwarenessStates(docInfo.awareness, [...ids], conn)
        // 快速翻日历时，不把已经离开的每一天留到下一轮定时清理。
        if (!docInfo.conns.size && isDiaryRoom(noteId)) void closeDoc(noteId)
    })

    const pingInterval = setInterval(() => {
        if (conn.readyState === 1) conn.ping()
    }, 30000)
    conn.on('close', () => clearInterval(pingInterval))
}

function sendJSON(res, statusCode, data) {
    const json = JSON.stringify(data)
    res.writeHead(statusCode, { 'Content-Type': 'application/json' })
    res.end(json)
}

function sendCompressedJSON(res, statusCode, data) {
    const json = JSON.stringify(data)
    const acceptEncoding = res.req.headers['accept-encoding'] || ''

    if (acceptEncoding.includes('gzip')) {
        zlib.gzip(json, (err, compressed) => {
            if (err) {
                res.writeHead(statusCode, { 'Content-Type': 'application/json' })
                res.end(json)
                return
            }
            res.writeHead(statusCode, {
                'Content-Type': 'application/json',
                'Content-Encoding': 'gzip'
            })
            res.end(compressed)
        })
    } else if (acceptEncoding.includes('deflate')) {
        zlib.deflate(json, (err, compressed) => {
            if (err) {
                res.writeHead(statusCode, { 'Content-Type': 'application/json' })
                res.end(json)
                return
            }
            res.writeHead(statusCode, {
                'Content-Type': 'application/json',
                'Content-Encoding': 'deflate'
            })
            res.end(compressed)
        })
    } else {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' })
        res.end(json)
    }
}

function readBody(req, maxSize) {
    return new Promise((resolve, reject) => {
        let chunks = []
        let size = 0
        let settled = false
        req.on('data', chunk => {
            if (settled) return
            size += chunk.length
            if (size > maxSize) {
                settled = true
                reject(Object.assign(new Error('Body too large'), { status: 413 }))
                req.destroy()
                return
            }
            chunks.push(chunk)
        })
        req.on('end', () => {
            if (!settled) {
                settled = true
                resolve(Buffer.concat(chunks))
            }
        })
        req.on('error', (err) => {
            if (!settled) {
                settled = true
                reject(err)
            }
        })
    })
}

function sanitizeString(val, maxLen) {
    return typeof val === 'string' ? val.slice(0, maxLen) : undefined
}

function verifyToken(req) {
    return !!AUTH_TOKEN && req.headers['x-auth-token'] === AUTH_TOKEN
}

// <img> 和浏览器 WebSocket 无法附加 API 请求头。另签一份只供这两个入口使用的凭据，
// 不把 API token 写进图片地址、协同房间或代理日志。
const mediaCookie = 'eznote_media=' + crypto.createHmac('sha256', AUTH_TOKEN)
    .update('eznote:media:' + AUTH_USER).digest('hex')

function setMediaCookie(req, res) {
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https'
    res.setHeader('Set-Cookie', mediaCookie + '; Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : ''))
}

function canReadMedia(req) {
    if (verifyToken(req)) return true
    if (!AUTH_TOKEN || !(req.headers.cookie || '').split(/;\s*/).includes(mediaCookie)) return false
    const origin = req.headers.origin
    return !origin || origin === 'http://' + req.headers.host || origin === 'https://' + req.headers.host
}

const dailyRoute = createDailyRouter({ sendJSON, sendCompressedJSON, readBody })
const diaryRoute = createDiaryRouter({ docs, sendJSON, sendCompressedJSON, readBody })


const IMAGE_EXTENSIONS = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg'
}

// 仅公开 Vite 的入口、图标和带哈希的 JS/CSS，不将项目目录当成静态站点。
async function serveFrontend(req, res, pathname) {
    if (pathname === '/') pathname = '/index.html'
    if (pathname === '/apple-touch-icon') pathname = '/favicon.svg'
    const chunk = /^\/chunks\/[\w.-]+\.(js|css)$/.test(pathname)
    if (!chunk && !['/index.html', '/favicon.svg', '/manifest.json'].includes(pathname)) {
        res.writeHead(404)
        res.end('Not Found')
        return
    }
    const types = {
        '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html',
        '.svg': 'image/svg+xml', '.json': 'application/json',
    }
    const file = path.join(__dirname, 'dist', pathname)
    try {
        await fsp.access(file)
    } catch {
        res.writeHead(404)
        res.end(pathname === '/index.html' ? 'Run npm run build first' : 'Not Found')
        return
    }

    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '')
    res.setHeader('Content-Type', types[path.extname(file)] + '; charset=utf-8')
    res.setHeader('Cache-Control', chunk ? 'public, max-age=31536000, immutable' : 'no-cache')
    res.setHeader('Vary', 'Accept-Encoding')
    if (gzip) res.setHeader('Content-Encoding', 'gzip')
    const input = fs.createReadStream(file)
    if (gzip) await pipeline(input, zlib.createGzip(), res)
    else await pipeline(input, res)
}

const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, `http://localhost:${PORT}`)
        const pathname = url.pathname

        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

        if (req.method === 'OPTIONS') {
            res.writeHead(204)
            res.end()
            return
        }

        if (pathname === '/api/login' && req.method === 'POST') {
            let body
            try {
                body = JSON.parse((await readBody(req, MAX_BODY_SIZE)).toString())
            } catch (e) {
                sendJSON(res, 400, { error: 'Invalid JSON' })
                return
            }
            if (AUTH_PASS && AUTH_TOKEN && body?.username === AUTH_USER && body.password === AUTH_PASS) {
                setMediaCookie(req, res)
                sendJSON(res, 200, { token: AUTH_TOKEN })
            } else {
                sendJSON(res, 401, { error: '用户名或密码错误' })
            }
            return
        }

        // API 仍只认显式令牌，不能单凭图片 Cookie 调用。
        if (pathname.startsWith('/api/') && !verifyToken(req)) {
            sendJSON(res, 401, { error: '请先登录' })
            return
        }

        // 日报模块（与笔记系统完全独立）
        if (await dailyRoute(req, res, pathname, url)) return
        if (await diaryRoute(req, res, pathname, url)) return

        if (pathname.startsWith('/images/')) {
            if (!canReadMedia(req)) return sendJSON(res, 401, { error: '请先登录' })
            const imageName = pathname.slice(8)
            if (!/^[a-z0-9]+\.[a-z0-9]+$/i.test(imageName)) {
                res.writeHead(400)
                res.end('Bad Request')
                return
            }
            const imagePath = path.join(IMAGES_DIR, imageName)
            try {
                await fsp.access(imagePath)
            } catch {
                res.writeHead(404)
                res.end('Not Found')
                return
            }
            const ext = path.extname(imageName).toLowerCase()
            const contentTypes = {
                '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
                '.png': 'image/png', '.gif': 'image/gif',
                '.webp': 'image/webp', '.svg': 'image/svg+xml'
            }
            res.writeHead(200, {
                'Content-Type': contentTypes[ext] || 'application/octet-stream',
                'Cache-Control': 'private, no-store',
                'Content-Security-Policy': "default-src 'none'; sandbox",
                'X-Content-Type-Options': 'nosniff'
            })
            fs.createReadStream(imagePath).pipe(res)
            return
        }

        if (pathname === '/api/upload' && req.method === 'POST') {
            const contentType = req.headers['content-type'] || ''
            if (!contentType.startsWith('multipart/form-data') && !contentType.startsWith('image/')) {
                sendJSON(res, 400, { error: 'Content-Type must be multipart/form-data or image/*' })
                return
            }

            let fileBuffer
            let fileExt = '.jpg'

            if (contentType.startsWith('image/')) {
                fileBuffer = await readBody(req, MAX_UPLOAD_SIZE)
                fileExt = IMAGE_EXTENSIONS[contentType] || '.jpg'
            } else {
                const boundary = contentType.split('boundary=')[1]
                if (!boundary) {
                    sendJSON(res, 400, { error: 'Invalid multipart boundary' })
                    return
                }
                const raw = await readBody(req, MAX_UPLOAD_SIZE)
                const boundaryStr = `--${boundary}`
                const parts = raw.toString('binary').split(boundaryStr)

                for (const part of parts) {
                    if (part.includes('Content-Type: image') || part.includes('filename=')) {
                        const headerEnd = part.indexOf('\r\n\r\n')
                        if (headerEnd === -1) continue
                        const header = part.substring(0, headerEnd)
                        const mimeMatch = header.match(/Content-Type:\s*(image\/[a-z+]+)/i)
                        if (mimeMatch) {
                            fileExt = IMAGE_EXTENSIONS[mimeMatch[1]] || '.jpg'
                        }
                        const bodyStart = headerEnd + 4
                        const bodyEnd = part.lastIndexOf('\r\n')
                        if (bodyEnd > bodyStart) {
                            fileBuffer = Buffer.from(part.substring(bodyStart, bodyEnd), 'binary')
                        }
                        break
                    }
                }
            }

            if (!fileBuffer || fileBuffer.length === 0) {
                sendJSON(res, 400, { error: 'No image data found' })
                return
            }

            const imageId = crypto.randomBytes(4).toString('hex')
            const fileName = `${imageId}${fileExt}`
            await fsp.writeFile(path.join(IMAGES_DIR, fileName), fileBuffer)
            sendJSON(res, 200, { url: `/images/${fileName}` })
            return
        }

        if (pathname === '/api/notes' && req.method === 'GET') {
            // 兼容已登录的旧页面，浏览器重新打开后也可恢复会话。
            setMediaCookie(req, res)
            const notes = await getNotes()
            sendCompressedJSON(res, 200, notes)
            return
        }

        // 返回 ydoc 二进制数据的 base64，用于客户端秒开编辑器
        const ydocMatch = pathname.match(/^\/api\/notes\/([^/]+)\/ydoc$/)
        if (ydocMatch) {
            const id = ydocMatch[1]
            if (!isValidId(id)) {
                sendJSON(res, 400, { error: 'Invalid note ID' })
                return
            }
            const yjsPath = path.join(YJS_DIR, `${id}.yjs`)
            try {
                const ydocData = await fsp.readFile(yjsPath)
                sendJSON(res, 200, { ydoc_base64: ydocData.toString('base64') })
            } catch {
                // 如果 .yjs 文件不存在，返回空的 ydoc
                sendJSON(res, 200, { ydoc_base64: '' })
            }
            return
        }

        if (pathname === '/api/notes' && req.method === 'POST') {
            let body
            try {
                body = JSON.parse((await readBody(req, MAX_BODY_SIZE)).toString())
            } catch (e) {
                sendJSON(res, e.status === 413 ? 413 : 400, { error: e.status === 413 ? 'Request body too large' : 'Invalid JSON' })
                return
            }
            const id = (body.id && isValidId(body.id)) ? body.id : generateId()
            const note = {
                id: id,
                title: sanitizeString(body.title, 500) ?? '',
                content: sanitizeString(body.content, 100000) ?? '',
                createdAt: body.createdAt || new Date().toISOString(),
                updatedAt: body.updatedAt || new Date().toISOString()
            }
            await withWriteLock(id, () => saveNote(note))
            sendJSON(res, 201, note)
            return
        }

        const noteMatch = pathname.match(/^\/api\/notes\/([^/]+)$/)
        if (noteMatch) {
            const id = noteMatch[1]
            if (!isValidId(id)) {
                sendJSON(res, 400, { error: 'Invalid note ID' })
                return
            }

            if (req.method === 'GET') {
                const note = await getNote(id)
                note ? sendCompressedJSON(res, 200, note) : sendJSON(res, 404, { error: 'Note not found' })
                return
            }

            if (req.method === 'PUT') {
                let body
                try {
                    body = JSON.parse((await readBody(req, MAX_BODY_SIZE)).toString())
                } catch (e) {
                    sendJSON(res, e.status === 413 ? 413 : 400, { error: e.status === 413 ? 'Request body too large' : 'Invalid JSON' })
                    return
                }
                await withWriteLock(id, async () => {
                    const note = await getNote(id)
                    if (!note) return sendJSON(res, 404, { error: 'Note not found' })
                    if (Object.hasOwn(body, 'baseTitle') && body.baseTitle !== note.title) {
                        return sendJSON(res, 409, { error: '另一端已更新标题', current: note.title })
                    }
                    const title = sanitizeString(body.title, 500)
                    if (title !== undefined) note.title = title
                    note.updatedAt = new Date().toISOString()
                    await saveNote(note)
                    sendJSON(res, 200, note)
                })
                return
            }

            if (req.method === 'DELETE') {
                const deleted = await withWriteLock(id, () => deleteNote(id))
                deleted ? sendJSON(res, 200, { success: true }) : sendJSON(res, 404, { error: 'Note not found' })
                return
            }
        }

        await serveFrontend(req, res, pathname)
    } catch (err) {
        console.error('Server error:', err)
        if (!res.headersSent) {
            sendJSON(res, 500, { error: 'Internal server error' })
        }
    }
})

const wss = new WebSocketServer({ server, verifyClient: ({ req }) => canReadMedia(req) })
wss.on('connection', (ws, req) => {
    setupWSConnection(ws, req)
})

server.on('error', (err) => console.error('服务器错误:', err))

server.listen(PORT, () => {
    console.log(`ezNote 服务器运行在 http://localhost:${server.address().port}`)
    console.log(`  笔记目录: ${NOTES_DIR}`)
    console.log(`  图片目录: ${IMAGES_DIR}`)
    console.log(`  Yjs 目录:  ${YJS_DIR}`)

    // 启动 WebDAV 定时备份
    if (process.env.ENABLE_BACKUP !== 'false') {
        require('./backup')
    }
})
