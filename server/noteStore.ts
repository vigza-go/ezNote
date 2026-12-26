import { access, readFile, readdir, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import * as Y from 'yjs'
import type { Note } from '../shared/model'
import { getPlainTextFromDoc, isMissing, notesDir, writeAtomic, yjsDir } from './storage'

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

export async function saveNote(note: Note) {
    await writeAtomic(noteFile(note.id), JSON.stringify(note, null, 2))
}

export async function deleteNote(id: string) {
    // 不能从正文里的 URL 推断图片归属：其他笔记或日记可能仍在引用。
    await unlink(noteFile(id))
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

export async function* allNotes() {
    for (const name of await readdir(notesDir)) {
        if (!name.endsWith('.json')) continue
        const id = name.slice(0, -5)
        if (!isValidId(id)) continue
        try {
            const note = await readNote(id)
            if (note) yield note
        } catch {
            console.warn('无法读取笔记，跳过该条列表记录:', id)
        }
    }
}
