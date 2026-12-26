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

module.exports = { withWriteLock, writeAtomic }
