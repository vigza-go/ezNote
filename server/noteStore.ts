import { access, readFile, readdir, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import * as Y from 'yjs'
import { noteExcerpt, type Note, type NotePage, type NoteSummary } from '../shared/model'
import { getPlainTextFromDoc, isMissing, notesDir, withWriteLock, writeAtomic, yjsDir } from './storage'

export const isValidId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9]+$/.test(id)
const noteFile = (id: string) => join(notesDir, id + '.json')
const snapshotFile = (id: string) => join(yjsDir, id + '.yjs')

export async function readNote(id: string): Promise<Note | null> {
    try {
        const note: Note = JSON.parse(await readFile(noteFile(id), 'utf8'))
        if (note.id !== id) throw new Error('笔记编号与文件名不一致')
        note.content ??= ''
        note.title ??= ''
        return note
    } catch (error) {
        if (isMissing(error)) return null
        throw error
    }
}

// 每次启动首次列出笔记时只建立排序索引。正文和图片均不常驻；并发首屏请求共用一次扫描。
const batchSize = 4
const times = new Map<string, number>()
let indexing: Promise<void> | undefined

async function buildIndex() {
    const ids = (await noteIds()).filter(id => !times.has(id))
    for (let i = 0; i < ids.length; i += batchSize) {
        await Promise.all(ids.slice(i, i + batchSize).map(id => withWriteLock(id, async () => {
            const note = await readForList(id)
            if (note) times.set(id, Date.parse(note.updatedAt) || 0)
        })))
    }
}

export async function saveNote(note: Note) {
    await writeAtomic(noteFile(note.id), JSON.stringify(note, null, 2))
    times.set(note.id, Date.parse(note.updatedAt) || 0)
}

export async function deleteNote(id: string) {
    // 不能从正文里的 URL 推断图片归属：其他笔记或日记可能仍在引用。
    await unlink(noteFile(id))
    times.delete(id)
    await rm(snapshotFile(id), { force: true })
}

export async function readSnapshot(id: string) {
    try {
        return await readFile(snapshotFile(id))
    } catch (error) {
        if (isMissing(error)) return null
        throw error
    }
}

export async function loadNote(id: string, doc: Y.Doc) {
    await access(noteFile(id))
    const state = await readSnapshot(id)
    if (state) return Y.applyUpdate(doc, state)

    // 仅对没有快照的旧笔记做一次初始化，读取失败或快照损坏时不能覆盖。
    const note = await readNote(id)
    if (!note) throw new Error('Note not found')
    if (note.content) {
        const fragment = doc.getXmlFragment('default')
        const paragraphs = note.content.split('\n').map(line => {
            const p = new Y.XmlElement('paragraph')
            if (line) p.insert(0, [new Y.XmlText(line)])
            return p
        })
        fragment.insert(0, paragraphs)
    }
    await writeAtomic(snapshotFile(id), Y.encodeStateAsUpdate(doc))
}

export async function saveDocument(id: string, doc: Y.Doc) {
    const note = await readNote(id)
    if (!note) throw new Error('Note not found')
    const state = Y.encodeStateAsUpdate(doc)
    const text = getPlainTextFromDoc(doc)
    await writeAtomic(snapshotFile(id), state)
    const normalize = (value: string) => value.replace(/\n+/g, '\n').trim()
    if (normalize(note.content) !== normalize(text)) note.updatedAt = new Date().toISOString()
    note.content = text
    await saveNote(note)
}

// 旧摘要可能含链接等标记。只从快照提取可见文字，不能用正则删掉用户手写的代码。
export async function listContent(note: Note) {
    if (!/<\/(?:link|bold|italic|underline|strike|code)>/.test(note.content)) return note.content
    const doc = new Y.Doc()
    try {
        const state = await readSnapshot(note.id)
        if (!state) return note.content
        Y.applyUpdate(doc, state)
        return getPlainTextFromDoc(doc) || note.content
    } catch {
        return note.content
    } finally {
        doc.destroy()
    }
}

async function noteIds() {
    return (await readdir(notesDir)).filter(name => name.endsWith('.json'))
        .map(name => name.slice(0, -5)).filter(isValidId)
}

async function readForList(id: string) {
    try {
        return await readNote(id)
    } catch {
        console.warn('无法读取笔记，跳过该条列表记录:', id)
        return null
    }
}

// 限制并发读，避免一次打开几百个文件；生成器按原顺序产出，用完一批再读下一批。
async function* readBatch(ids: string[], cancelled?: () => boolean) {
    for (let i = 0; i < ids.length; i += batchSize) {
        if (cancelled?.()) return
        const batch = await Promise.all(ids.slice(i, i + batchSize).map(readForList))
        for (const note of batch) if (note) yield note
    }
}

export async function* allNotes() {
    yield* readBatch(await noteIds())
}

export function summary(note: Note): NoteSummary {
    return { id: note.id, title: note.title, updatedAt: note.updatedAt, excerpt: noteExcerpt(note.content) }
}

export async function notePage(limit: number, cursor: string, query: string,
    active: ReadonlyMap<string, { ydoc: Y.Doc }>, cancelled: () => boolean): Promise<NotePage> {
    indexing ??= buildIndex().catch(error => {
        indexing = undefined
        throw error
    })
    await indexing
    const [stamp, afterId] = cursor.split(':')
    const before = Number(stamp)
    // 用时间和编号共同定位，避免相同时间戳、翻页期间新建或删除笔记导致重复。
    const order = new Map([...times]
        .filter(([id, time]) => !cursor || time < before || (time === before && id.localeCompare(afterId) > 0))
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b)))
    const items: NoteSummary[] = []
    let next = null
    for await (const note of readBatch([...order.keys()], cancelled)) {
        const room = active.get(note.id)
        note.content = room ? getPlainTextFromDoc(room.ydoc) : await listContent(note)
        const match = query ? note.content.toLowerCase().indexOf(query) : -1
        if (query && match < 0 && !note.title.toLowerCase().includes(query)) continue
        if (items.length === limit) return { items, next }
        const item = summary(note)
        if (match >= 0) {
            const start = Math.max(0, match - 14)
            item.match = (start ? '…' : '') + note.content.slice(start, start + Math.max(80, query.length + 14))
        }
        items.push(item)
        next = order.get(note.id) + ':' + note.id
    }
    return { items, next: null }
}
