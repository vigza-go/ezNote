const fs = require('node:fs')
const path = require('node:path')
const Y = require('yjs')
const { getPlainTextFromDoc, isValidDate, writeAtomic } = require('./storage')

const root = path.join(__dirname, 'data', 'diary')
const isDiaryRoom = room => room.startsWith('diary/') && isValidDate(room.slice(6))

function files(date) {
    const directory = path.join(root, date.slice(0, 4), date.slice(5, 7))
    return {
        directory,
        snapshot: path.join(directory, date + '.yjs'),
        index: path.join(directory, date + '.json'),
    }
}

// 日记按本地日期进同一个房间，不创建普通笔记。JSON 只是供时间线和搜索使用的索引。
function loadDiary(date, doc) {
    const { snapshot, index } = files(date)
    try {
        Y.applyUpdate(doc, fs.readFileSync(snapshot))
    } catch (error) {
        if (error.code !== 'ENOENT' || fs.existsSync(index)) throw error
    }
}

function entry(date, doc) {
    const meta = doc.getMap('diary')
    const field = key => typeof meta.get(key) === 'string' ? meta.get(key).slice(0, 24) : ''
    const mood = field('mood')
    const weather = field('weather')
    const content = getPlainTextFromDoc(doc)
    const hasImage = !!doc.getXmlFragment('default').querySelector('image')
    if (!mood && !weather && !content && !hasImage) return null
    return { date, mood, weather, content, hasImage }
}

async function saveDiary(date, doc) {
    const { directory, snapshot, index } = files(date)
    const record = entry(date, doc)
    // 只有实际修改才会进这里。即便在第一次防抖落盘前清空，也要保留 Yjs 删除记录，
    // 否则其他设备的旧缓存再次连接时会把已经删除的内容带回来。
    const state = Y.encodeStateAsUpdate(doc)
    await fs.promises.mkdir(directory, { recursive: true })
    await writeAtomic(snapshot, state)
    if (record) await writeAtomic(index, JSON.stringify(record))
    else await fs.promises.rm(index, { force: true })
    return true
}

async function readEntry(date, docs) {
    const active = docs.get('diary/' + date)
    if (active) return entry(date, active.ydoc)
    try {
        return JSON.parse(await fs.promises.readFile(files(date).index, 'utf8'))
    } catch (error) {
        if (error.code === 'ENOENT') return null
        throw error
    }
}

async function listDates(month, docs) {
    const directory = month ? path.join(root, ...month.split('-')) : root
    const dates = new Set()
    try {
        const names = await fs.promises.readdir(directory, { recursive: !month })
        for (const file of names) {
            if (!file.endsWith('.json')) continue
            const date = path.basename(file, '.json')
            if (isValidDate(date) && (!month || date.startsWith(month))) dates.add(date)
        }
    } catch (error) {
        if (error.code !== 'ENOENT') throw error
    }
    // 2 秒防抖期间，列表也要能查到刚写的那篇。
    for (const room of docs.keys()) {
        if (isDiaryRoom(room) && room.slice(6).startsWith(month)) dates.add(room.slice(6))
    }
    return [...dates].sort().reverse()
}

function createDiaryRouter({ docs, sendJSON, sendCompressedJSON, readBody }) {
    return async function diaryRoute(req, res, pathname, url) {
        if (pathname !== '/api/diary' && !pathname.startsWith('/api/diary/')) return false
        res.setHeader('Cache-Control', 'private, no-store')
        const searching = pathname === '/api/diary/search' && req.method === 'POST'
        if (!searching && req.method !== 'GET') {
            sendJSON(res, 405, { error: '日记通过协同连接保存' })
            return true
        }
        if (!searching && pathname !== '/api/diary') {
            const date = pathname.slice('/api/diary/'.length)
            if (!isValidDate(date)) sendJSON(res, 400, { error: '日期无效' })
            else sendCompressedJSON(res, 200, await readEntry(date, docs))
            return true
        }

        // 搜索词属于私人内容，放在请求体而非可能出现在反代访问日志中的 URL。
        const month = searching ? '' : url.searchParams.get('month')
        let query = ''
        if (searching) {
            try {
                query = JSON.parse((await readBody(req, 2048)).toString()).q.trim().toLowerCase()
            } catch (error) {
                sendJSON(res, error.status || 400, { error: '搜索词无效' })
                return true
            }
        }
        if (searching ? !query || query.length > 100 : !isValidDate(month + '-01')) {
            sendJSON(res, 400, { error: '请选择月份或输入搜索词' })
            return true
        }
        const result = []
        for (const date of await listDates(month, docs)) {
            if (res.destroyed) return true
            const record = await readEntry(date, docs)
            if (!record) continue
            const { content, mood, weather, hasImage } = record
            const match = query ? content.toLowerCase().indexOf(query) : 0
            if (match < 0 && ![date, mood, weather].some(s => s.includes(query))) continue
            const start = Math.max(0, match - 14)
            const preview = (start ? '…' : '') + content.slice(start, start + 100)
            result.push({ date, mood, weather, hasImage, preview })
        }
        sendCompressedJSON(res, 200, result)
        return true
    }
}

module.exports = { isDiaryRoom, loadDiary, saveDiary, createDiaryRouter }
