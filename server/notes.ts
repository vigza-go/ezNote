import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Note } from '../shared/model'
import { setMediaCookie } from './auth'
import { HttpError, readJSON, sendArray, sendCompressedJSON, sendJSON } from './http'
import { allNotes, deleteNote, isValidId, listContent, readNote, readSnapshot, saveNote } from './noteStore'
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

async function updateTitle(req: IncomingMessage, res: ServerResponse, id: string) {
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
        sendJSON(res, 200, note)
    })
}

export async function notesRoute(req: IncomingMessage, res: ServerResponse, url: URL, dropDoc: (id: string) => void) {
    if (url.pathname === '/api/notes') {
        if (req.method === 'POST') return createNote(req, res)
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        setMediaCookie(req, res)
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
    if (req.method === 'PUT') return updateTitle(req, res, id)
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
