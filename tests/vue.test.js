const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright-core')

const root = path.join(__dirname, '..')
const temp = fs.mkdtempSync(path.join(process.env.AGENT_TEMP_DIR || os.tmpdir(), 'eznote-test-'))
const token = randomUUID()
let server, origin, browser

// 复制服务代码而非 data，使用独立凭据、系统分配的端口，绝不访问用户的笔记。
before(async () => {
    for (const file of ['server.js', 'daily.js', 'storage.js']) {
        fs.copyFileSync(path.join(root, file), path.join(temp, file))
    }
    fs.cpSync(path.join(root, 'dist'), path.join(temp, 'dist'), { recursive: true })
    server = spawn(process.execPath, ['server.js'], {
        cwd: temp,
        env: {
            ...process.env, NODE_PATH: path.join(root, 'node_modules'), PORT: '0',
            ENABLE_BACKUP: 'false', AUTH_USER: 'test', AUTH_PASS: token, AUTH_TOKEN: token,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    const [ready] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) })
    origin = 'http://127.0.0.1:' + ready.toString().match(/localhost:(\d+)/)[1]
    const executablePath = process.env.CHROME_PATH
    browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
})

after(async () => {
    await browser?.close()
    if (server && server.exitCode === null && server.signalCode === null) {
        const closed = once(server, 'exit')
        server.kill()
        await closed
    }
    fs.rmSync(temp, { recursive: true, force: true })
})

async function login(t, mobile = false) {
    const context = await browser.newContext(mobile ? {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    } : {})
    context.setDefaultTimeout(8000)
    const page = await context.newPage()
    const errors = []
    context.on('weberror', event => errors.push(event.error().message))
    t.after(async () => {
        await page.context().close()
        assert.deepEqual(errors, [])
    })
    await page.goto(origin)
    await page.fill('#loginUsername', 'test')
    await page.fill('#loginPassword', token)
    await page.click('.login-btn')
    await page.waitForSelector('#notesList')
    return page
}

function api(route, method = 'GET', body) {
    return fetch(origin + '/api' + route, {
        method, headers: { 'x-auth-token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
}

async function open(page, id) {
    await page.click('[data-id="' + id + '"]')
    await page.waitForSelector('.active[data-id="' + id + '"]', { state: 'attached' })
    await page.waitForSelector('.tiptap-editor')
}

test('标题立即切换不串写；撤销删除不丢富文本', async t => {
    const { id } = await (await api('/notes', 'POST', { content: '另一篇' })).json()
    const page = await login(t)
    await page.click('#newNoteBtn')
    await page.click('.tiptap-editor')
    const first = await page.getAttribute('.note-item.active', 'data-id')
    await page.keyboard.type('[ ] ')
    await page.keyboard.insertText('整理笔记')
    await page.check('.tiptap-editor input[type=checkbox]')
    await page.fill('#noteTitle', '第一篇')
    await open(page, id)
    assert.equal(await page.textContent('.tiptap-editor'), '另一篇')
    assert.equal((await (await api('/notes/' + first)).json()).title, '第一篇')
    await open(page, first)
    await page.click('#deleteNoteBtn')
    await page.click('.toast-undo')
    assert.ok(await page.isChecked('.tiptap-editor input[type=checkbox]'))
    await page.click('#viewDailyBtn')
    await page.waitForSelector('.daily-textarea')
    assert.equal(await page.locator('.tiptap-editor').count(), 0)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.click('#dailyBack')
    await page.waitForSelector('#notesPane')
})

test('电脑停在旧页面，手机新增 1000 字，电脑敲 X 重连后刷新仍保留两端输入', async t => {
    const { id } = await (await api('/notes', 'POST', { content: '原文' })).json()
    const pc = await login(t)
    const phone = await login(t, true)
    let socket, offline = false
    await pc.routeWebSocket('**/' + id, ws => {
        if (offline) return ws.close({ code: 1000 })
        socket = ws
        ws.connectToServer()
    })
    await open(pc, id)
    await open(phone, id)
    await phone.waitForSelector('#onlineCount:visible')
    offline = true
    await socket.close({ code: 1000 })
    await pc.waitForFunction(() => document.querySelector('#saveIndicator').textContent !== '已连接')
    const text = '手机续写'.repeat(250)
    for (const [page, extra] of [[phone, text], [pc, 'X']]) {
        await page.click('.tiptap-editor')
        await page.keyboard.press('End')
        await page.keyboard.insertText(extra)
    }
    await pc.click('#viewDailyBtn')
    await pc.getByText('正文尚未同步', { exact: false }).waitFor()
    offline = false
    await phone.waitForFunction(() => document.querySelector('.tiptap-editor').textContent.includes('X'))
    await phone.reload()
    await open(phone, id)
    const content = await phone.locator('.tiptap-editor').evaluate(el => {
        const clone = el.cloneNode(true)
        clone.querySelectorAll('.ProseMirror-yjs-cursor').forEach(label => label.remove())
        return clone.textContent
    })
    assert.ok(content.includes('X'))
    assert.equal(content.replace('X', ''), '原文' + text)
})

test('断网写入后关闭页面，再打开同一篇时合并本地修改', async t => {
    const { id } = await (await api('/notes', 'POST', { content: '开始' })).json()
    const page = await login(t)
    let socket, offline = false
    await page.routeWebSocket('**/' + id, ws => {
        if (offline) return ws.close({ code: 1000 })
        socket = ws
        ws.connectToServer()
    })
    await open(page, id)
    offline = true
    await socket.close({ code: 1000 })
    await page.waitForFunction(() => document.querySelector('#saveIndicator').textContent !== '已连接')
    await page.click('.tiptap-editor')
    await page.keyboard.press('End')
    await page.keyboard.insertText('离线编辑')
    await page.getByText('离线 · 待同步').waitFor()
    // 等浏览器写事务完成，不让网络帮忙。
    await page.evaluate(async id => {
        await new Promise((resolve, reject) => {
            const req = indexedDB.open('eznote:doc:' + id)
            req.onerror = reject
            req.onsuccess = () => {
                const db = req.result
                db.transaction('updates').oncomplete = () => { db.close(); resolve() }
            }
        })
    }, id)
    const context = page.context()
    await page.close()
    const next = await context.newPage()
    await next.goto(origin)
    await open(next, id)
    assert.equal(await next.textContent('.tiptap-editor'), '开始离线编辑')
    const phone = await login(t, true)
    await open(phone, id)
    await phone.locator('.tiptap-editor').getByText('开始离线编辑').waitFor()
})

test('未登录不能读取图片或加入协同房间', async () => {
    const { WebSocket } = require('ws')
    const { id } = await (await api('/notes', 'POST', {})).json()
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/' + id)
    const [, response] = await once(socket, 'unexpected-response', { signal: AbortSignal.timeout(3000) })
    assert.equal(response.statusCode, 401)
    response.resume()
    assert.equal((await fetch(origin + '/images/private.png')).status, 401)
})

test('保存请求未返回时继续输入，跳转到下一天前会保存最后一个版本', async t => {
    const page = await login(t)
    await page.click('#viewDailyBtn')
    await page.waitForSelector('.daily-textarea')
    const date = '2040-01-02'
    await page.fill('#dailyPickDate', date)
    await page.waitForFunction(() => document.querySelector('#dailyDateTitle').textContent.includes('1月2日'))
    let release
    const writing = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith(date))
    const hold = new Promise(resolve => { release = resolve })
    await page.route('**/api/daily/' + date, async route => {
        if (route.request().method() !== 'PUT') return route.continue()
        const response = await route.fetch()
        await hold
        await route.fulfill({ response })
    }, { times: 1 })
    await page.fill('.daily-textarea', '版本1')
    await writing
    await page.fill('.daily-textarea', '版本2')
    await page.click('#dailyNext')
    assert.equal(await page.inputValue('#dailyPickDate'), date)
    release()
    await page.waitForFunction(() => document.querySelector('#dailyPickDate').value === '2040-01-03')
    const day = await (await api('/daily/' + date)).json()
    assert.equal(day.sections[2].text, '版本2')
})

test('同一版日报并发提交只能成功一次', async () => {
    const route = '/daily/2040-02-01'
    const results = await Promise.all(['A', 'B'].map(text => api(route, 'PUT', {
        sections: [{ key: 'issue', text }], baseUpdatedAt: null,
    })))
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
    const conflict = await results.find(r => r.status === 409).json()
    assert.deepEqual(conflict.current, await (await api(route)).json())
})

test('旧日报同栏修改先确认，不同栏修改自动合并', async t => {
    const pc = await login(t)
    const phone = await login(t, true)
    for (const page of [pc, phone]) {
        await page.click('#viewDailyBtn')
        await page.waitForSelector('.daily-textarea')
    }
    const day = '/daily/' + await pc.inputValue('#dailyPickDate')
    const text = '手机续写'.repeat(250)
    await phone.fill('.daily-textarea', text)
    await phone.click('#dailyOverviewBtn')
    await phone.waitForSelector('tr[data-date]')
    await pc.fill('.daily-textarea', 'X')
    await pc.click('#dailyPrev')
    await pc.waitForSelector('.save-warning')
    assert.equal(await pc.inputValue('.daily-textarea'), 'X')
    const current = await (await api(day)).json()
    assert.equal(current.sections[2].text, text)
    await pc.getByRole('button', { name: '用另一端' }).click()
    await pc.waitForFunction(() => document.querySelector('#dailySaveHint').textContent === '已保存')
    await phone.click('tr[data-date]')
    await phone.fill('.daily-textarea', '手机第二次修改')
    await phone.click('#dailyOverviewBtn')
    await phone.waitForSelector('tr[data-date]')
    await pc.fill('[data-key="done"] .daily-item-input', '电脑改清单')
    await pc.click('#viewNotesBtn')
    await pc.waitForSelector('#notesList')
    const saved = await (await api(day)).json()
    assert.equal(saved.sections[0].items[0].text, '电脑改清单')
    assert.equal(saved.sections[2].text, '手机第二次修改')
})
