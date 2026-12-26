import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createDeflate, createGzip } from 'node:zlib'

export class HttpError extends Error {
    constructor(readonly status: number, message: string) { super(message) }
}

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 超限时丢弃后续数据，但保留连接，避免 req.destroy() 让 413 变成网络错误。
export function readBody(req: IncomingMessage, maxSize: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        let size = 0
        req.on('data', (chunk: Buffer) => {
            if (size > maxSize) return
            size += chunk.length
            if (size > maxSize) {
                chunks.length = 0
                reject(new HttpError(413, 'Request body too large'))
            } else chunks.push(chunk)
        })
        req.on('end', () => {
            if (size <= maxSize) resolve(Buffer.concat(chunks, size))
        })
        req.on('error', reject)
    })
}

export async function readJSON(req: IncomingMessage, maxSize = 1024 * 1024) {
    const body = await readBody(req, maxSize)
    try {
        const value: unknown = JSON.parse(body.toString())
        if (isObject(value)) return value
    } catch { /* 统一返回 400 */ }
    throw new HttpError(400, 'Invalid JSON')
}

const jsonType = 'application/json; charset=utf-8'

export function sendJSON(res: ServerResponse, status: number, data: unknown) {
    res.writeHead(status, { 'Content-Type': jsonType })
    res.end(JSON.stringify(data))
}

export async function sendStream(res: ServerResponse, source: Readable) {
    const encodings = res.req.headers['accept-encoding'] || ''
    const encoding = /\bgzip\b/.test(encodings) ? 'gzip' : /\bdeflate\b/.test(encodings) ? 'deflate' : ''
    res.setHeader('Vary', 'Accept-Encoding')
    if (encoding) {
        res.setHeader('Content-Encoding', encoding)
        await pipeline(source, encoding === 'gzip' ? createGzip() : createDeflate(), res)
    } else await pipeline(source, res)
}

export function sendCompressedJSON(res: ServerResponse, data: unknown) {
    res.setHeader('Content-Type', jsonType)
    return sendStream(res, Readable.from([JSON.stringify(data)]))
}

// 旧客户端仍可获取完整数组，用背压控制读取速度，避免将所有笔记或全年日报堆在内存里。
export function sendArray(res: ServerResponse, items: AsyncIterable<unknown>) {
    async function* encode() {
        let prefix = '['
        for await (const item of items) {
            yield prefix + JSON.stringify(item)
            prefix = ','
        }
        yield prefix === '[' ? '[]' : ']'
    }
    res.setHeader('Content-Type', jsonType)
    return sendStream(res, Readable.from(encode(), { objectMode: false }))
}
