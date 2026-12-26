import { createHmac } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJSON, sendJSON } from './http'

const token = process.env.AUTH_TOKEN || ''
const user = process.env.AUTH_USER || 'vigza'
const password = process.env.AUTH_PASS || ''
if (!token || !password) console.warn('警告: 未设置 AUTH_TOKEN / AUTH_PASS 环境变量，请检查登录配置')

export function verifyToken(req: IncomingMessage) {
    return !!token && req.headers['x-auth-token'] === token
}

// 图片和 WebSocket 无法附加 API 请求头。Cookie 不允许代替 API 令牌。
const mediaCookie = 'eznote_media=' + createHmac('sha256', token)
    .update('eznote:media:' + user).digest('hex')

export function setMediaCookie(req: IncomingMessage, res: ServerResponse) {
    const secure = ('encrypted' in req.socket && req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https'
    res.setHeader('Set-Cookie', mediaCookie + '; Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : ''))
}

export function canReadMedia(req: IncomingMessage) {
    if (verifyToken(req)) return true
    if (!token || !(req.headers.cookie || '').split(/;\s*/).includes(mediaCookie)) return false
    const origin = req.headers.origin
    return !origin || origin === 'http://' + req.headers.host || origin === 'https://' + req.headers.host
}

export async function login(req: IncomingMessage, res: ServerResponse) {
    const body = await readJSON(req)
    if (!password || !token || body.username !== user || body.password !== password) {
        return sendJSON(res, 401, { error: '用户名或密码错误' })
    }
    setMediaCookie(req, res)
    sendJSON(res, 200, { token })
}
