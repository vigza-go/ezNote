// 仅使用临时数据和本机 WebDAV 接收端。采样服务进程而非测试客户端，不额外开放诊断接口。
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { WebSocket } = require('ws')
const { WebsocketProvider } = require('y-websocket')
const Y = require('yjs')

const root = path.join(__dirname, '..')
const token = randomUUID()
const headers = { 'x-auth-token': token }
const duration = Number(process.env.EZNOTE_STRESS_SECONDS || 60)
const id = n => 'bench' + String(n % 500).padStart(4, '0')

async function fixtures(temp) {
    await fs.copyFile(path.join(root, 'server.js'), path.join(temp, 'server.js'))
    await fs.cp(path.join(root, 'dist-server'), path.join(temp, 'dist-server'), { recursive: true })
    for (const folder of ['notes', 'images']) await fs.mkdir(path.join(temp, 'data', folder), { recursive: true })
    for (let n = 0; n < 500; n++) {
        const date = new Date(1700000000000 + n * 1000).toISOString()
        const note = { id: id(n), title: '样例' + n, content: '测试笔记内容以及开销'.repeat(200), createdAt: date, updatedAt: date }
        await fs.writeFile(path.join(temp, 'data/notes', note.id + '.json'), JSON.stringify(note))
    }
    for (let n = 0; n < 32; n++) {
        await fs.writeFile(path.join(temp, 'data/images', n + '.jpg'), randomBytes(2 * 1024 * 1024))
    }
}

class ClientSocket extends WebSocket {
    constructor(url) { super(url, { headers }) }
}

async function open(origin, n) {
    const doc = new Y.Doc()
    const provider = new WebsocketProvider(origin.replace('http:', 'ws:'), id(n), doc, {
        WebSocketPolyfill: ClientSocket, disableBc: true,
    })
    const close = () => { provider.destroy(); doc.destroy() }
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('同步超时')), 5000)
            provider.on('sync', ok => {
                if (ok) { clearTimeout(timer); resolve() }
            })
        })
        const text = doc.getXmlFragment('default').get(0).get(0)
        assert.ok(text instanceof Y.XmlText && text.length >= 2000)
        return { close, edit: () => text.insert(text.length, '字') }
    } catch (error) {
        close()
        throw error
    }
}

async function run() {
    assert.ok(Number.isFinite(duration) && duration > 0)
    const temp = await fs.mkdtemp(path.join(process.env.AGENT_TEMP_DIR || require('node:os').tmpdir(), 'eznote-load-'))
    let uploaded = 0
    const mock = http.createServer((req, res) => {
        let size = 0
        req.on('data', chunk => { size += chunk.length })
        req.on('end', () => { uploaded = size; res.writeHead(201).end() })
    })
    const active = []
    let child
    try {
        await fixtures(temp)
        mock.listen(0, '127.0.0.1')
        await once(mock, 'listening')
        const probe = `
            require('./server.js')
            const { activeDocs } = require('./dist-server/server/collaboration.js')
            process.on('message', () => process.send({
                rooms: activeDocs.size,
                rssMB: +(process.memoryUsage.rss() / 1e6).toFixed(2),
                peakMB: +(process.resourceUsage().maxRSS * 1024 / 1e6).toFixed(2)
            }))
        `
        child = spawn(process.execPath, ['-e', probe], {
            cwd: temp,
            env: {
                PATH: process.env.PATH, NODE_PATH: path.join(root, 'node_modules'), TMPDIR: temp,
                PORT: '0', AUTH_USER: 'test', AUTH_PASS: token, AUTH_TOKEN: token,
                WEBDAV_URL: 'http://127.0.0.1:' + mock.address().port + '/dav', WEBDAV_USER: 'local', WEBDAV_PASSWORD: token,
            },
            stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
        })
        const [ready] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) })
        const origin = 'http://127.0.0.1:' + ready.toString().match(/localhost:(\d+)/)[1]
        child.stdout.resume()
        async function sample() {
            child.send('sample')
            return (await once(child, 'message', { signal: AbortSignal.timeout(5000) }))[0]
        }
        async function list(search = false) {
            const url = origin + '/api/notes' + (search ? '/search' : '') + '?limit=50'
            const response = await fetch(url, {
                method: search ? 'POST' : 'GET', headers, signal: AbortSignal.timeout(10000),
                body: search ? JSON.stringify({ q: '不存在的全文词' }) : undefined,
            })
            assert.equal(response.status, 200)
            const data = await response.text()
            const page = JSON.parse(data)
            assert.equal(page.items.length, search ? 0 : 50)
            return Buffer.byteLength(data)
        }
        console.log('启动', await sample(), '首屏解压后字节', await list())
        for (let n = 0; n < 5; n++) active.push(await open(origin, n))
        assert.equal((await sample()).rooms, 5)
        let rounds = 0
        let searches = 0
        const start = Date.now()
        while (Date.now() - start < duration * 1000) {
            const now = Date.now()
            for (const client of active) client.edit()
            const slot = rounds % active.length
            active[slot].close()
            active[slot] = await open(origin, rounds + 5)
            if (rounds % 4 === 0) await list()
            if (rounds % 40 === 0) { await list(true); searches++ }
            if (++rounds % 120 === 0) console.log(Math.round((Date.now() - start) / 1000), '秒', await sample())
            await wait(Math.max(0, now + 250 - Date.now()))
        }
        for (const client of active.splice(0)) client.close()
        await wait(2500)
        assert.ok(uploaded >= 64 * 1024 * 1024, '未收到完整的本地备份')
        const saved = JSON.parse(await fs.readFile(path.join(temp, 'data/notes', id(0) + '.json'), 'utf8'))
        assert.ok(saved.content.length > 2000, '编辑未保存')
        const stats = await sample()
        console.log({ duration, clients: 5, switches: rounds, edits: rounds * 5, searches, uploaded, ...stats })
        assert.equal(stats.rooms, 0, '断开连接后房间未释放')
        assert.ok(stats.peakMB < 150, 'Node 进程峰值达到 150 MB')
    } finally {
        for (const client of active) client.close()
        if (child?.exitCode === null && child.signalCode === null) {
            const closed = once(child, 'exit')
            child.kill()
            await closed
        }
        mock.close()
        await fs.rm(temp, { recursive: true, force: true })
    }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
