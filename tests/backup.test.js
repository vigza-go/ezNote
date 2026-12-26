const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { promisify } = require('node:util')
const run = promisify(execFile)

test('备份首传失败后重新读取完整 ZIP，解压后笔记、图片、快照、日报和日记均可恢复', async t => {
    const temp = await fs.mkdtemp(path.join(process.env.AGENT_TEMP_DIR || require('node:os').tmpdir(), 'eznote-backup-test-'))
    const uploads = []
    const mock = http.createServer((req, res) => {
        const chunks = []
        req.on('data', part => chunks.push(part))
        req.on('end', () => {
            uploads.push({ method: req.method, url: req.url, headers: req.headers, data: Buffer.concat(chunks) })
            res.writeHead(uploads.length === 1 ? 503 : 201).end()
        })
    })
    t.after(async () => {
        mock.close()
        await fs.rm(temp, { recursive: true, force: true })
    })
    mock.listen(0, '127.0.0.1')
    await once(mock, 'listening')
    const root = path.join(__dirname, '..')
    await fs.cp(path.join(root, 'dist-server'), path.join(temp, 'dist-server'), { recursive: true })
    const files = ['notes/a.json', 'images/a.png', 'yjs/a.yjs', 'daily/2026-01-01.json',
        'diary/2026/01/2026-01-01.json', 'diary/2026/01/2026-01-01.yjs']
    for (const file of files) {
        const target = path.join(temp, 'data', file)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, file.endsWith('.json') ? '{"text":"内容"}' : randomBytes(128 * 1024))
    }
    await fs.writeFile(path.join(temp, 'data', 'notes', 'a.json.12.tmp'), '临时写入')
    await run(process.execPath, ['-e', "require('./dist-server/server/backup.js').createBackup()"], {
        cwd: temp, timeout: 15000,
        env: {
            PATH: process.env.PATH, NODE_PATH: path.join(root, 'node_modules'), TMPDIR: temp,
            WEBDAV_URL: 'http://127.0.0.1:' + mock.address().port + '/dav/backup/',
            WEBDAV_USER: 'test', WEBDAV_PASSWORD: 'secret', BACKUP_NAME: 'my notes',
        },
    })
    assert.equal(uploads.length, 2)
    const result = uploads[1]
    assert.equal(result.method, 'PUT')
    assert.equal(result.url, '/dav/backup/my%20notes.zip')
    assert.equal(result.headers.authorization, 'Basic ' + Buffer.from('test:secret').toString('base64'))
    assert.equal(Number(result.headers['content-length']), result.data.length)
    assert.deepEqual(result.data, uploads[0].data)
    assert.ok(!(await fs.readdir(temp)).some(f => f.startsWith('eznote-backup-')))
    await fs.writeFile(path.join(temp, 'received.zip'), result.data)
    await run('unzip', ['-q', 'received.zip', '-d', 'out'], { cwd: temp })
    for (const file of files) {
        assert.deepEqual(await fs.readFile(path.join(temp, 'out/data', file)), await fs.readFile(path.join(temp, 'data', file)))
    }
    assert.deepEqual(await fs.readdir(path.join(temp, 'out/data/notes')), ['a.json'])
})
