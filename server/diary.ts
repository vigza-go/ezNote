import { access, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, join } from 'node:path'
import * as Y from 'yjs'
import type { DiaryEntry, DiarySummary } from '../shared/model'
import { HttpError, readJSON, sendCompressedJSON } from './http'
import { diaryDir, getPlainTextFromDoc, isMissing, isValidDate, writeAtomic } from './storage'

type ActiveDocs = ReadonlyMap<string, { ydoc: Y.Doc }>
export const isDiaryRoom = (room: string) => room.startsWith('diary/') && isValidDate(room.slice(6))

function files(date: string) {
    const directory = join(diaryDir, date.slice(0, 4), date.slice(5, 7))
    return { directory, snapshot: join(directory, date + '.yjs'), index: join(directory, date + '.json') }
}

// JSON 只供时间线和搜索使用。有索引却没有快照时不能用空文档覆盖它。
export async function loadDiary(date: string, doc: Y.Doc) {
    const { snapshot, index } = files(date)
    try {
        Y.applyUpdate(doc, await readFile(snapshot))
    } catch (error) {
        if (!isMissing(error)) throw error
        try {
            await access(index)
        } catch (indexError) {
            if (isMissing(indexError)) return
            throw indexError
        }
        throw error
    }
}

function entry(date: string, doc: Y.Doc): DiaryEntry | null {
    const meta = doc.getMap('diary')
    function field(key: string) {
        const value = meta.get(key)
        return typeof value === 'string' ? value.slice(0, 24) : ''
    }
    const mood = field('mood')
    const weather = field('weather')
    const content = getPlainTextFromDoc(doc)
    const hasImage = !!doc.getXmlFragment('default').querySelector('image')
    return mood || weather || content || hasImage ? { date, mood, weather, content, hasImage } : null
}

export async function saveDiary(date: string, doc: Y.Doc) {
    const { directory, snapshot, index } = files(date)
    const record = entry(date, doc)
    // 即使已清空，也需保留删除记录，防止离线设备重传旧内容。
    const state = Y.encodeStateAsUpdate(doc)
    await mkdir(directory, { recursive: true })
    await writeAtomic(snapshot, state)
    if (record) await writeAtomic(index, JSON.stringify(record))
    else await rm(index, { force: true })
}

async function readEntry(date: string, docs: ActiveDocs): Promise<DiaryEntry | null> {
    const active = docs.get('diary/' + date)
    if (active) return entry(date, active.ydoc)
    try {
        return JSON.parse(await readFile(files(date).index, 'utf8'))
    } catch (error) {
        if (isMissing(error)) return null
        throw error
    }
}

async function listDates(month: string, docs: ActiveDocs) {
    const directory = month ? join(diaryDir, ...month.split('-')) : diaryDir
    const dates = new Set<string>()
    try {
        for (const file of await readdir(directory, { recursive: !month })) {
            if (!file.endsWith('.json')) continue
            const date = basename(file, '.json')
            if (isValidDate(date) && date.startsWith(month)) dates.add(date)
        }
    } catch (error) {
        if (!isMissing(error)) throw error
    }
    // 防抖期间也能查到尚未写入索引的日记。
    for (const room of docs.keys()) {
        if (isDiaryRoom(room) && room.slice(6).startsWith(month)) dates.add(room.slice(6))
    }
    return [...dates].sort().reverse()
}

export async function diaryRoute(req: IncomingMessage, res: ServerResponse, url: URL, docs: ActiveDocs) {
    const searching = url.pathname === '/api/diary/search' && req.method === 'POST'
    if (!searching && req.method !== 'GET') throw new HttpError(405, '日记通过协同连接保存')
    if (!searching && url.pathname !== '/api/diary') {
        const date = url.pathname.slice('/api/diary/'.length)
        if (!isValidDate(date)) throw new HttpError(400, '日期无效')
        return sendCompressedJSON(res, await readEntry(date, docs))
    }
    const month = searching ? '' : url.searchParams.get('month') || ''
    const q = searching ? (await readJSON(req, 2048)).q : ''
    const query = typeof q === 'string' ? q.trim().toLowerCase() : ''
    if (searching ? !query || query.length > 100 : !isValidDate(month + '-01')) {
        throw new HttpError(400, '请选择月份或输入搜索词')
    }
    const result: DiarySummary[] = []
    for (const date of await listDates(month, docs)) {
        if (res.destroyed) return
        const record = await readEntry(date, docs)
        if (!record) continue
        const { content, mood, weather, hasImage } = record
        const match = query ? content.toLowerCase().indexOf(query) : 0
        if (match < 0 && ![date, mood, weather].some(s => s.includes(query))) continue
        const start = Math.max(0, match - 14)
        const preview = (start ? '…' : '') + content.slice(start, start + 100)
        result.push({ date, mood, weather, hasImage, preview })
    }
    await sendCompressedJSON(res, result)
}
