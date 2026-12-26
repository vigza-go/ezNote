import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Note } from '../shared/model'
import { setMediaCookie } from './auth'
import { activeDocs, dropDoc } from './collaboration'
import { HttpError, readJSON, sendArray, sendCompressedJSON, sendJSON } from './http'
import { allNotes, deleteNote, isValidId, listContent, notePage, readNote, readSnapshot, saveNote, summary } from './noteStore'
import { isMissing, withWriteLock } from './storage'

async function* fullList() {
    for await (const note of allNotes()) {
        note.content = await listContent(note)
        yield note
    }
}

async function createNote(req: IncomingMessage, res: ServerResponse) {
    const body = await readJSON(req)
    const id = isValidId(body.id) ? body.id : Date.now().toString(36) + randomBytes(4).toString('hex')
    const now = new Date().toISOString()
    const note: Note = {
        id,
        title: typeof body.title === 'string' ? body.title.slice(0, 500) : '',
        content: typeof body.content === 'string' ? body.content.slice(0, 100000) : '',
        createdAt: typeof body.createdAt === 'string' ? body.createdAt : now,
        updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : now,
    }
    await withWriteLock(id, async () => {
        if (await readNote(id)) throw new HttpError(409, '笔记已存在')
        await saveNote(note)
    })
    sendJSON(res, 201, note)
}

async function updateTitle(req: IncomingMessage, res: ServerResponse, id: string, compact: boolean) {
    const body = await readJSON(req)
    await withWriteLock(id, async () => {
        const note = await readNote(id)
        if (!note) throw new HttpError(404, 'Note not found')
        if (Object.hasOwn(body, 'baseTitle') && body.baseTitle !== note.title) {
            return sendJSON(res, 409, { error: '另一端已更新标题', current: note.title })
        }
        if (typeof body.title === 'string') note.title = body.title.slice(0, 500)
        note.updatedAt = new Date().toISOString()
        await saveNote(note)
        sendJSON(res, 200, compact ? summary(note) : note)
    })
}

async function page(req: IncomingMessage, res: ServerResponse, url: URL) {
    const limit = Number(url.searchParams.get('limit') ?? 50)
    const cursor = url.searchParams.get('cursor') || ''
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor && !/^-?\d{1,16}:[a-z0-9]+$/.test(cursor))) {
        throw new HttpError(400, '分页参数无效')
    }
    let query = ''
    if (req.method === 'POST') {
        const { q } = await readJSON(req, 2048)
        if (typeof q !== 'string' || !q.trim() || q.length > 100) throw new HttpError(400, '请输入 1 至 100 字的搜索词')
        query = q.trim().toLowerCase()
    }
    const result = await notePage(limit, cursor, query, activeDocs, () => res.destroyed)
    if (!res.destroyed) await sendCompressedJSON(res, result)
}

export async function notesRoute(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (url.pathname === '/api/notes/search' && req.method === 'POST') return page(req, res, url)
    if (url.pathname === '/api/notes') {
        if (req.method === 'POST') return createNote(req, res)
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        setMediaCookie(req, res)
        if (url.searchParams.has('limit') || url.searchParams.has('cursor')) return page(req, res, url)
        return sendArray(res, fullList())
    }
    const match = /^\/api\/notes\/([^/]+)(\/ydoc)?$/.exec(url.pathname)
    if (!match || !isValidId(match[1])) throw new HttpError(400, 'Invalid note ID')
    const id = match[1]
    if (match[2]) {
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        return sendJSON(res, 200, { ydoc_base64: (await readSnapshot(id))?.toString('base64') || '' })
    }
    if (req.method === 'GET') {
        const note = await readNote(id)
        if (!note) throw new HttpError(404, 'Note not found')
        return sendCompressedJSON(res, note)
    }
    if (req.method === 'PUT') return updateTitle(req, res, id, url.searchParams.get('summary') === '1')
    if (req.method === 'DELETE') {
        await withWriteLock(id, async () => {
            try {
                await deleteNote(id)
            } catch (error) {
                if (isMissing(error)) throw new HttpError(404, 'Note not found')
                throw error
            }
            dropDoc(id)
        })
        return sendJSON(res, 200, { success: true })
    }
    throw new HttpError(405, 'Method not allowed')
}
