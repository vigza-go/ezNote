const Y = require('yjs')
const fs = require('node:fs/promises')

// 单进程内，同一份文件的“读版本 → 校验 → 写入”不可交错，其他文件仍能并行。
const pending = new Map()

async function withWriteLock(key, write) {
    const previous = pending.get(key) || Promise.resolve()
    const current = previous.then(write, write)
    pending.set(key, current)
    try {
        return await current
    } finally {
        if (pending.get(key) === current) pending.delete(key)
    }
}

async function writeAtomic(file, data) {
    const temp = file + '.' + process.pid + '.tmp'
    await fs.writeFile(temp, data)
    await fs.rename(temp, file)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isValidDate(str) {
    if (typeof str !== 'string' || !DATE_RE.test(str)) return false
    const d = new Date(`${str}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str
}

function extractTextFromYNodes(nodes) {
    let text = ''
    for (const node of nodes) {
        if (node instanceof Y.XmlText) {
            // XmlText.toString() 会将粗体等标记也拼进侧栏预览和搜索正文。
            for (const part of node.toDelta()) {
                if (typeof part.insert === 'string') text += part.insert
            }
        } else if (node instanceof Y.XmlElement) {
            const children = node.toArray()
            text += extractTextFromYNodes(children)
            if (['paragraph', 'heading', 'codeBlock', 'blockquote', 'listItem', 'hardBreak'].includes(node.nodeName)) {
                text += '\n'
            }
        }
    }
    return text
}

function getPlainTextFromDoc(ydoc) {
    const fragment = ydoc.getXmlFragment('default')
    return extractTextFromYNodes(fragment.toArray()).trim()
}

module.exports = { withWriteLock, writeAtomic, isValidDate, getPlainTextFromDoc }
