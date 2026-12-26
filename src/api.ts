import type { NotePage } from '../shared/model'

export const tokenKey = 'eznote-auth-token'
export const cacheName = (room: string) => 'eznote:doc:' + room

export function listNotes(query = '', cursor?: string | null, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: '50' })
    if (cursor) params.set('cursor', cursor)
    // 搜索词不放进 URL，避免在访问日志里留下私人内容。
    if (query) return api<NotePage>('/notes/search?' + params, {
        method: 'POST', body: JSON.stringify({ q: query }), signal,
    })
    return api<NotePage>('/notes?' + params, { signal })
}

export class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly current?: unknown) {
        super(message)
    }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers)
    if (typeof init.body === 'string') headers.set('Content-Type', 'application/json')
    const token = localStorage.getItem(tokenKey)
    if (token && path !== '/login') headers.set('x-auth-token', token)
    const res = await fetch('/api' + path, { ...init, headers, cache: 'no-store' })
    if (!res.ok) {
        const data = await res.json().catch(() => null)
        const message = res.status === 413 ? '内容太大，无法上传' : `请求失败（${res.status}）`
        throw new ApiError(data?.error || message, res.status, data?.current)
    }
    return res.json()
}

export function messageOf(error: unknown) {
    return error instanceof ApiError ? error.message : '网络错误，请稍后重试'
}
