import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import * as Y from 'yjs'

// 编译结果在 dist-server/server/。不能依赖 PM2 的工作目录，也不能把数据放到构建目录。
export const root = resolve(__dirname, '../..')
export const dataDir = join(root, 'data')
export const notesDir = join(dataDir, 'notes')
export const imagesDir = join(dataDir, 'images')
export const yjsDir = join(dataDir, 'yjs')
export const dailyDir = join(dataDir, 'daily')
export const diaryDir = join(dataDir, 'diary')

export async function prepareStorage() {
    for (const dir of [notesDir, imagesDir, yjsDir, dailyDir, diaryDir]) {
        await fs.mkdir(dir, { recursive: true })
    }
}

// 单进程内，同一文档的读版本、校验和写入必须串行，不阻挡其他文档。
const pending = new Map<string, Promise<unknown>>()

export async function withWriteLock<T>(key: string, write: () => Promise<T>): Promise<T> {
    const previous = pending.get(key) ?? Promise.resolve()
    const current = previous.then(write, write)
    pending.set(key, current)
    try {
        return await current
    } finally {
        if (pending.get(key) === current) pending.delete(key)
    }
}

export async function writeAtomic(file: string, data: string | Uint8Array) {
    const temp = file + '.' + process.pid + '.tmp'
    try {
        await fs.writeFile(temp, data)
        await fs.rename(temp, file)
    } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => {})
        throw error
    }
}

export function isMissing(error: unknown) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function isValidDate(str: unknown): str is string {
    if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false
    const d = new Date(str + 'T00:00:00Z')
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str
}

function extractText(fragment: Y.XmlFragment): string {
    let text = ''
    for (const node of fragment.toArray()) {
        if (node instanceof Y.XmlText) {
            // toString() 会把粗体和链接标记也拼进预览和搜索正文。
            for (const part of node.toDelta()) {
                if (typeof part.insert === 'string') text += part.insert
            }
        } else if (node instanceof Y.XmlElement) {
            text += extractText(node)
            if (['paragraph', 'heading', 'codeBlock', 'blockquote', 'listItem', 'hardBreak'].includes(node.nodeName)) {
                text += '\n'
            }
        }
    }
    return text
}

export function getPlainTextFromDoc(doc: Y.Doc) {
    return extractText(doc.getXmlFragment('default')).trim()
}
