export const tokenKey = 'eznote-auth-token'
export const cacheName = (room: string) => 'eznote:doc:' + room

export interface Note {
    id: string
    title: string
    content: string
    createdAt: string
    updatedAt: string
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
