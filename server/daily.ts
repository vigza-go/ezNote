import { readFile, readdir, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { Item, Report, Section } from '../shared/model'
import { HttpError, isObject, readJSON, sendArray, sendCompressedJSON, sendJSON } from './http'
import { dailyDir, isMissing, isValidDate, withWriteLock, writeAtomic } from './storage'

const MAX_ITEMS = 200
const MAX_SECTIONS = 12
const MAX_TEXT = 2000
const MAX_DAYS = 366

const defaults: Section[] = [
    { key: 'done', title: '今日完成', type: 'list', items: [] },
    { key: 'plan', title: '明日计划', type: 'list', items: [] },
    { key: 'issue', title: '问题与思考', type: 'text', text: '' },
]
const dailyPath = (date: string) => join(dailyDir, date + '.json')

function sections(raw: unknown, writing: boolean): Section[] {
    if (!Array.isArray(raw)) throw new HttpError(400, 'sections 必须是数组')
    const invalid = new HttpError(400, '请检查栏目格式、栏目数量或条目数量')
    const result = new Map<string, Section>()
    for (const value of raw) {
        if (!isObject(value) || typeof value.key !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,32}$/.test(value.key) || result.has(value.key)) throw invalid
        const key = value.key
        const known = defaults.find(d => d.key === key)
        const type = known?.type || (value.type === 'text' ? 'text' : 'list')
        const title = (typeof value.title === 'string' && value.title.trim()) || known?.title || key
        if (writing && title.length > 40) throw new HttpError(400, '栏目标题最多 40 个字符')
        const items: Item[] = []
        if (Array.isArray(value.items)) {
            if (writing && value.items.length > MAX_ITEMS) throw invalid
            for (const item of value.items) {
                if (!isObject(item) || typeof item.text !== 'string') throw invalid
                if (writing && item.text.length > MAX_TEXT) throw new HttpError(400, '每条内容最多 2000 个字符，请缩短后保存')
                if (item.text.trim()) items.push({ text: item.text.trim(), checked: item.checked === true })
            }
        } else if (value.items != null) throw invalid
        if (type === 'text') {
            // 兼容旧版“问题与思考”的清单格式，读取历史记录时不截断正文。
            if (value.text != null && typeof value.text !== 'string') throw invalid
            const text = value.text || items.map(i => i.text).join('\n')
            if (writing && text.length > MAX_TEXT) throw new HttpError(400, '每条内容最多 2000 个字符，请缩短后保存')
            result.set(key, { key, title, type, text })
        } else {
            result.set(key, { key, title, type, items })
        }
    }
    const base = defaults.map(d => result.get(d.key) || d)
    const extra = [...result.values()].filter(s => !defaults.some(d => d.key === s.key))
    if (writing && base.length + extra.length > MAX_SECTIONS) throw invalid
    return base.concat(extra)
}

async function readDaily(date: string): Promise<Report | null> {
    try {
        const data = JSON.parse(await readFile(dailyPath(date), 'utf8'))
        return { date, sections: sections(data.sections, false), updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null }
    } catch (error) {
        if (isMissing(error)) return null
        throw error
    }
}

async function getDay(date: string): Promise<Report> {
    return await readDaily(date) || { date, sections: defaults, updatedAt: null }
}

async function saveDay(req: IncomingMessage, res: ServerResponse, date: string) {
    const body = await readJSON(req, 512 * 1024)
    const next = sections(body.sections, true)
    const file = dailyPath(date)
    await withWriteLock(file, async () => {
        const current = await getDay(date)
        if (Object.hasOwn(body, 'baseUpdatedAt') && body.baseUpdatedAt !== current.updatedAt) {
            return sendJSON(res, 409, { error: '另一端已更新日报', current })
        }
        const daily: Report = { date, sections: next, updatedAt: null }
        if (next.every(s => s.type === 'text' ? !s.text.trim() : !s.items.length)) {
            await rm(file, { force: true })
        } else {
            // 同一毫秒内的两次写入也必须能区分。
            const stamp = Math.max(Date.now(), (Date.parse(current.updatedAt || '') || 0) + 1)
            daily.updatedAt = new Date(stamp).toISOString()
            await writeAtomic(file, JSON.stringify(daily, null, 2))
        }
        sendJSON(res, 200, daily)
    })
}

async function listDates() {
    return (await readdir(dailyDir)).filter(f => f.endsWith('.json'))
        .map(f => f.slice(0, -5)).filter(isValidDate).sort().reverse()
}

async function range(url: URL, res: ServerResponse) {
    const to = url.searchParams.get('to') || new Date().toISOString().slice(0, 10)
    const from = url.searchParams.get('from')
    const days = Number(url.searchParams.get('days'))
    if (!isValidDate(to)) throw new HttpError(400, 'to 日期格式应为 YYYY-MM-DD')
    if (from && !isValidDate(from)) throw new HttpError(400, 'from 日期格式应为 YYYY-MM-DD')
    if (from && from > to) throw new HttpError(400, 'from 不能晚于 to')
    const span = from ? MAX_DAYS : Number.isInteger(days) && days > 0 ? Math.min(days, MAX_DAYS) : 14
    const since = Date.parse(to) - (span - 1) * 86400000
    async function* reports() {
        for (const date of (await listDates()).reverse()) {
            if (date > to || (from && date < from) || Date.parse(date) < since) continue
            const report = await readDaily(date)
            if (report) yield report
        }
    }
    await sendArray(res, reports())
}

export async function dailyRoute(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (url.pathname === '/api/daily' || url.pathname === '/api/daily/dates') {
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        if (url.pathname === '/api/daily/dates') return sendCompressedJSON(res, await listDates())
        return range(url, res)
    }
    const date = url.pathname.slice('/api/daily/'.length)
    if (!isValidDate(date)) throw new HttpError(400, '日期格式应为 YYYY-MM-DD')
    if (req.method === 'GET') return sendCompressedJSON(res, await getDay(date))
    if (req.method === 'PUT') return saveDay(req, res, date)
    if (req.method === 'DELETE') {
        const file = dailyPath(date)
        await withWriteLock(file, () => rm(file, { force: true }))
        return sendJSON(res, 200, { success: true })
    }
    throw new HttpError(405, 'Method not allowed')
}
