import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { canReadMedia } from './auth'
import { HttpError, readBody, sendJSON, sendStream } from './http'
import { imagesDir, isMissing, root } from './storage'

const imageTypes: Record<string, string> = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
}

// 老客户端的 multipart 也只取第一张图，直接在 Buffer 中定位，避免复制整份二进制字符串。
function firstImage(body: Buffer, type: string) {
    const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type)
    if (!boundary) throw new HttpError(400, 'Invalid multipart boundary')
    const marker = '--' + (boundary[1] || boundary[2])
    let start = body.indexOf(marker)
    while (start >= 0) {
        const next = body.indexOf('\r\n' + marker, start + marker.length)
        if (next < 0) break
        const end = body.indexOf('\r\n\r\n', start)
        if (end > start && end < next) {
            const header = body.toString('latin1', start, end)
            const mime = /Content-Type:\s*(image\/[\w.+-]+)/i.exec(header)?.[1]
            if (mime || header.includes('filename=')) return { type: mime || 'image/jpeg', bytes: body.subarray(end + 4, next) }
        }
        start = next + 2
    }
    throw new HttpError(400, 'No image data found')
}

export async function upload(req: IncomingMessage, res: ServerResponse) {
    const type = req.headers['content-type'] || ''
    const multipart = type.startsWith('multipart/form-data')
    if (!multipart && !type.startsWith('image/')) {
        throw new HttpError(400, 'Content-Type must be multipart/form-data or image/*')
    }
    const body = await readBody(req, 3 * 1024 * 1024)
    const image = multipart ? firstImage(body, type) : { type: type.split(';')[0], bytes: body }
    if (!image.bytes.length) throw new HttpError(400, 'No image data found')
    const ext = Object.keys(imageTypes).find(key => imageTypes[key] === image.type) || '.jpg'
    const name = randomBytes(8).toString('hex') + ext
    await writeFile(join(imagesDir, name), image.bytes, { flag: 'wx' })
    sendJSON(res, 200, { url: '/images/' + name })
}

async function readable(file: string) {
    try {
        await access(file)
        return true
    } catch (error) {
        if (isMissing(error)) return false
        throw error
    }
}

export async function serveImage(req: IncomingMessage, res: ServerResponse, name: string) {
    if (!canReadMedia(req)) throw new HttpError(401, '请先登录')
    if (!/^[a-z0-9]+\.[a-z0-9]+$/i.test(name)) throw new HttpError(400, 'Bad Request')
    const file = join(imagesDir, name)
    if (!await readable(file)) throw new HttpError(404, 'Not Found')
    res.writeHead(200, {
        'Content-Type': imageTypes[extname(name).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
    })
    await pipeline(createReadStream(file), res)
}

const types: Record<string, string> = {
    '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html',
    '.svg': 'image/svg+xml', '.json': 'application/json',
}

// 只公开 Vite 的构建产物，服务端代码和 data 目录不可通过静态路由读取。
export async function serveFrontend(res: ServerResponse, pathname: string) {
    if (pathname === '/') pathname = '/index.html'
    if (pathname === '/apple-touch-icon') pathname = '/favicon.svg'
    const chunk = /^\/chunks\/[\w.-]+\.(js|css)$/.test(pathname)
    if (!chunk && !['/index.html', '/favicon.svg', '/manifest.json'].includes(pathname)) {
        throw new HttpError(404, 'Not Found')
    }
    const file = join(root, 'dist', pathname)
    if (!await readable(file)) throw new HttpError(404, pathname === '/index.html' ? 'Run npm run build first' : 'Not Found')
    res.setHeader('Content-Type', types[extname(file)] + '; charset=utf-8')
    res.setHeader('Cache-Control', chunk ? 'public, max-age=31536000, immutable' : 'no-cache')
    await sendStream(res, createReadStream(file))
}
