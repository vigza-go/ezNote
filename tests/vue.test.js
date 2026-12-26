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
    fs.copyFileSync(path.join(root, 'server.js'), path.join(temp, 'server.js'))
    fs.cpSync(path.join(root, 'dist-server'), path.join(temp, 'dist-server'), { recursive: true })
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

test('已有登录状态不闪表单；断网能重试，凭据失效才要求重新登录', async t => {
    const page = await login(t)
    await page.addInitScript(() => {
        window.sawLoginForm = false
        new MutationObserver(() => {
            if (document.querySelector('#loginForm')) window.sawLoginForm = true
        }).observe(document, { childList: true, subtree: true })
    })
    await page.reload()
    await page.waitForSelector('#notesList')
    assert.equal(await page.evaluate(() => window.sawLoginForm), false)

    await page.route('**/api/notes?limit=*', route => route.abort(), { times: 1 })
    await page.reload()
    await page.getByRole('button', { name: '重新加载' }).click()
    await page.waitForSelector('#notesList')
    assert.equal(await page.evaluate(() => window.sawLoginForm), false)

    await page.evaluate(() => localStorage.setItem('eznote-auth-token', 'expired'))
    await page.reload()
    await page.waitForSelector('#loginForm')
    assert.equal(await page.evaluate(() => localStorage.getItem('eznote-auth-token')), null)
})

test('窄屏标题和选区菜单不越界；页面不能滚掉顶栏', async t => {
    const { id } = await (await api('/notes', 'POST', {
        title: '一份很长的标题'.repeat(10), content: '第一行文字\n第二行文字\n第三行文字\n第四行文字\n第五行文字\n第六行文字',
    })).json()
    const page = await login(t, true)
    await open(page, id)
    for (const width of [1060, 320, 360]) {
        await page.setViewportSize({ width, height: 736 })
        const size = await page.evaluate(() => {
            window.scrollTo(1000, 1000)
            const root = document.documentElement
            const header = document.querySelector('.editor-header')
            return [root.scrollWidth, root.scrollHeight, header.getBoundingClientRect().top,
                header.scrollWidth - header.clientWidth, document.querySelector('#deleteNoteBtn').getBoundingClientRect().right <= innerWidth]
        })
        assert.deepEqual(size, [width, 736, 0, 0, true])
    }
    // 模拟软键盘打开后的可用高度，选择多行时格式菜单不能盖住主导航。
    await page.setViewportSize({ width: 360, height: 375 })
    await page.click('.tiptap-editor')
    await page.keyboard.press('ControlOrMeta+a')
    await page.waitForSelector('#bubbleMenu:visible')
    const menu = await page.locator('#bubbleMenu').boundingBox()
    const content = await page.locator('#editorContent').boundingBox()
    assert.ok(menu.x >= 0 && menu.x + menu.width <= 360)
    assert.ok(menu.y >= content.y && menu.y + menu.height <= content.y + content.height)
    await page.click('#bubbleMenu [data-action=bold]')
    await page.waitForSelector('.tiptap-editor strong')
})

test('列表从旧快照显示链接文字，保留手写的代码和原始文件', async t => {
    const Y = require('yjs')
    const doc = new Y.Doc()
    const paragraph = new Y.XmlElement('paragraph')
    doc.getXmlFragment('default').insert(0, [paragraph])
    const text = new Y.XmlText()
    paragraph.insert(0, [text])
    text.insert(0, '来信', { link: { class: null, href: 'mailto:demo@example.org' }, bold: {} })
    text.insert(2, ' <code>原样显示</code>', {})
    const content = text.toString()
    assert.match(content, /<link class="null"/)
    const { id } = await (await api('/notes', 'POST', { title: '旧笔记', content })).json()
    const file = path.join(temp, 'data', 'yjs', id + '.yjs')
    const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc))
    doc.destroy()
    fs.writeFileSync(file, snapshot)
    const untitled = await (await api('/notes', 'POST', { content: '首行作标题\n下一行是摘要' })).json()
    const page = await login(t)
    const item = page.locator('[data-id="' + id + '"]')
    assert.equal(await item.locator('.note-item-preview').textContent(), '来信 <code>原样显示</code>')
    assert.equal(await item.locator('code').count(), 0)
    assert.equal(await page.textContent('[data-id="' + untitled.id + '"] .note-item-title'), '首行作标题')
    await page.fill('#searchInput', 'mailto:')
    await page.getByText('没有找到匹配的笔记').waitFor()
    assert.equal(await item.count(), 0)
    assert.equal((await (await api('/notes/' + id)).json()).content, content)
    assert.deepEqual(fs.readFileSync(file), snapshot)
})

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
    await page.click('#viewNotesBtn')
    await page.waitForSelector('.tiptap-editor')
    assert.equal(await page.inputValue('#noteTitle'), '第一篇')
    await page.click('#backBtn')
    await page.waitForSelector('#notesPane')
})

test('主导航独立于列表；手机可直接从日报切到日记，保存失败则保留原页', async t => {
    const page = await login(t, true)
    const nav = page.getByRole('navigation', { name: '主导航' })
    const current = nav.locator('[aria-current=page]')
    await page.setViewportSize({ width: 769, height: 720 })
    const rail = await nav.boundingBox()
    assert.ok(rail.x + rail.width <= (await page.locator('.sidebar').boundingBox()).x)
    assert.deepEqual(await nav.getByRole('button').allInnerTexts(), ['笔记', '日报', '日记'])
    assert.equal(await current.innerText(), '笔记')

    await page.tap('#viewDailyBtn')
    await page.waitForSelector('.daily-textarea')
    const date = '2041-11-28'
    await page.fill('#dailyPickDate', date)
    await page.waitForSelector('#dailyDateTitle time[datetime="' + date + '"]')
    await page.waitForSelector('.daily-textarea')
    await page.setViewportSize({ width: 320, height: 650 })
    const bottom = await nav.boundingBox()
    assert.equal(bottom.y + bottom.height, 650)
    assert.equal(bottom.width, 320)
    await page.route('**/api/daily/' + date, route => route.fulfill({ status: 503 }), { times: 1 })
    await page.fill('.daily-textarea', '切换前的最后一句')
    await page.tap('#viewDiaryBtn')
    await page.waitForSelector('.save-warning')
    assert.equal(await current.innerText(), '日报')
    assert.equal(await page.inputValue('.daily-textarea'), '切换前的最后一句')
    assert.ok((await page.locator('.daily-header').boundingBox()).height < 70)

    await openDiary(page)
    assert.equal(await current.innerText(), '日记')
    assert.deepEqual(await nav.boundingBox(), bottom)
    const editor = await page.locator('#diaryContainer').boundingBox()
    assert.ok(editor.y + editor.height <= bottom.y)
    assert.equal((await (await api('/daily/' + date)).json()).sections[2].text, '切换前的最后一句')
    await page.tap('#viewNotesBtn')
    await page.waitForSelector('#notesPane')
    assert.equal(await current.innerText(), '笔记')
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

test('旧 API、图片和编译目录访问边界，超出 3 MiB 返回 413', async () => {
    const { id } = await (await api('/notes', 'POST', { content: '保留原文' })).json()
    assert.equal((await api('/notes', 'POST', { id, content: '不应覆盖' })).status, 409)
    const full = await api('/notes')
    assert.ok((await full.json()).some(n => n.id === id && n.content === '保留原文'))
    assert.equal((await api('/notes/' + id + '/ydoc')).status, 200)
    assert.equal((await fetch(origin + '/dist-server/server/main.js')).status, 404)
    assert.equal((await fetch(origin + '/data/notes/' + id + '.json')).status, 404)
    const upload = body => fetch(origin + '/api/upload', {
        method: 'POST', headers: { 'x-auth-token': token, 'content-type': 'image/png' }, body,
    })
    const bytes = Buffer.alloc(3 * 1024 * 1024, 19)
    assert.equal((await upload(Buffer.alloc(bytes.length + 1))).status, 413)
    const { url } = await (await upload(bytes)).json()
    const image = await fetch(origin + url, { headers: { 'x-auth-token': token } })
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes)
    assert.equal((await fetch(origin + url)).status, 401)
    const login = await api('/login', 'POST', { username: 'test', password: token })
    const cookie = login.headers.get('set-cookie').split(';')[0]
    assert.equal((await fetch(origin + '/api/notes', { headers: { cookie } })).status, 401)
    assert.equal((await fetch(origin + url, { headers: { cookie } })).status, 200)
    // 正文包含图片链接，不等于拥有图片。删除这篇笔记不能破坏别处的引用。
    const ref = await (await api('/notes', 'POST', { content: url })).json()
    assert.equal((await api('/notes/' + ref.id, 'DELETE')).status, 200)
    const shared = await fetch(origin + url, { headers: { cookie } })
    assert.equal(shared.status, 200)
    await shared.body.cancel()
})

test('协同快照损坏时停止加载，保留原文件和 JSON 正文', async () => {
    const { WebSocket } = require('ws')
    const { id } = await (await api('/notes', 'POST', { content: '原文还在' })).json()
    const file = path.join(temp, 'data/yjs', id + '.yjs')
    const invalid = Buffer.from([255])
    fs.writeFileSync(file, invalid)
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/' + id, { headers: { 'x-auth-token': token } })
    const [code] = await once(socket, 'close', { signal: AbortSignal.timeout(3000) })
    assert.equal(code, 1011)
    assert.deepEqual(fs.readFileSync(file), invalid)
    assert.equal((await (await api('/notes/' + id)).json()).content, '原文还在')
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

async function openDiary(page) {
    await page.click('#viewDiaryBtn')
    await page.waitForSelector('#diaryContainer .tiptap-editor')
    await page.waitForSelector('#diaryWeather:enabled')
    await page.waitForFunction(() => document.querySelector('#saveIndicator').textContent === '已连接')
}

async function goToDate(page, date) {
    await page.fill('#diaryMonth', date.slice(0, 7))
    await page.click('.diary-grid [data-date="' + date + '"]')
    await page.waitForSelector('#diaryDateTitle time[datetime="' + date + '"]')
    await page.waitForSelector('#diaryContainer .tiptap-editor')
}

test('切换模块后回到原日记和日报总览，离开日记时断开连接', async t => {
    const page = await login(t, true)
    await openDiary(page)
    const day = '2032-02-29'
    await page.tap('#backBtn')
    const connected = page.waitForEvent('websocket', ws => ws.url().endsWith('/diary/' + day))
    await goToDate(page, day)
    const disconnected = (await connected).waitForEvent('close')

    await page.tap('#viewDailyBtn')
    await page.waitForSelector('.daily-textarea')
    await disconnected
    await page.tap('#dailyPrev')
    await page.waitForSelector('.daily-textarea')
    const reportDay = await page.inputValue('#dailyPickDate')
    await page.tap('#dailyOverviewBtn')
    await page.tap('[data-days="7"]')
    await page.check('#dailyShowEmpty')

    await openDiary(page)
    assert.equal(await page.getAttribute('#diaryDateTitle time', 'datetime'), day)
    await page.tap('#backBtn')
    await page.tap('#diaryNextMonth')
    await page.tap('#viewDailyBtn')
    await page.waitForSelector('#dailyOverview')
    assert.equal(await page.inputValue('#dailyPickDate'), reportDay)
    assert.equal(await page.getAttribute('.daily-range-btn.active', 'data-days'), '7')
    assert.ok(await page.isChecked('#dailyShowEmpty'))
    await page.waitForSelector('#dailyOverviewBody tr[data-date]')
    assert.equal(await page.locator('#dailyOverviewBody tr').count(), 7)
    await page.tap('#dailyOverviewBtn')
    await page.waitForSelector('.daily-textarea')
    assert.equal(await page.inputValue('#dailyPickDate'), reportDay)

    await page.tap('#viewDiaryBtn')
    await page.waitForSelector('#diaryPane')
    assert.equal(await page.inputValue('#diaryMonth'), '2032-03')
    await page.tap('#diaryPrevMonth')
    await page.tap('.diary-grid .active')
    await page.waitForSelector('#diaryContainer .tiptap-editor')
    assert.equal(await page.getAttribute('#diaryDateTitle time', 'datetime'), day)
})

test('日记：日期校验、空日不建档、跨月检索、图文与元数据落盘', async t => {
    assert.equal((await fetch(origin + '/api/diary/2028-02-29')).status, 401)
    assert.equal((await api('/diary/2027-02-29')).status, 400)
    assert.equal((await api('/diary?month=2027-13')).status, 400)
    const page = await login(t)
    await openDiary(page)
    const today = await page.getAttribute('#diaryDateTitle time', 'datetime')
    assert.equal(today, await page.evaluate(() => new Date().toLocaleDateString('sv-SE')))
    const date = '2028-02-29'
    await goToDate(page, date)
    assert.equal(await page.locator('.diary-grid button').count(), 29)
    await page.selectOption('#diaryMood', { index: 1 })
    await page.selectOption('#diaryWeather', { index: 2 })
    await page.click('.tiptap-editor')
    await page.keyboard.type('[ ] ')
    await page.keyboard.insertText('湖边散步')
    await page.check('.tiptap-editor input[type=checkbox]')
    await page.setInputFiles('#diaryContainer input[type=file]', {
        name: 'day.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLJ8AAAAASUVORK5CYII=', 'base64'),
    })
    await page.waitForFunction(() => document.querySelector('.tiptap-editor img[src]')?.naturalWidth === 1)
    const image = await page.getAttribute('.tiptap-editor img[src]', 'src')
    assert.equal((await fetch(origin + image)).status, 401)
    await page.waitForSelector('.diary-grid .marked.active')
    await page.click('#diaryNext')
    await page.waitForSelector('#diaryDateTitle time[datetime="2028-03-01"]')
    await page.waitForSelector('.tiptap-editor')
    assert.equal(await page.textContent('.tiptap-editor'), '')
    await page.fill('#diarySearch', '湖边散步')
    await page.click('.diary-entry[data-date="' + date + '"]')
    await page.waitForSelector('.tiptap-editor img[src]')
    assert.equal(await page.inputValue('#diaryMood'), '😊 开心')
    assert.ok(await page.isChecked('.tiptap-editor input[type=checkbox]'))
    await page.click('#viewNotesBtn')
    await page.waitForSelector('#notesList')
    assert.equal(await page.locator('.note-item').filter({ hasText: '湖边散步' }).count(), 0)
    const directory = path.join(temp, 'data', 'diary', '2028')
    const saved = path.join(directory, '02', date)
    const data = JSON.parse(fs.readFileSync(saved + '.json', 'utf8'))
    assert.equal(data.content, '湖边散步')
    assert.equal(data.weather, '🌤️ 多云')
    assert.equal(data.hasImage, true)
    assert.ok(fs.statSync(saved + '.yjs').size > 0)
    assert.ok(!fs.existsSync(path.join(directory, '03', '2028-03-01.json')))
    assert.ok(!fs.existsSync(path.join(directory, '03', '2028-03-01.yjs')))
    assert.equal(await (await api('/diary/2028-03-01')).json(), null)
    assert.equal((await (await api('/diary?month=2028-02')).json()).length, 1)
    assert.equal((await (await api('/diary?month=2028-03')).json()).length, 0)
    const fresh = await login(t)
    await openDiary(fresh)
    await goToDate(fresh, date)
    assert.equal(await fresh.getAttribute('.tiptap-editor img[src]', 'src'), image)
    assert.ok(await fresh.isChecked('.tiptap-editor input[type=checkbox]'))

    await openDiary(page)
    assert.equal(await page.inputValue('#diarySearch'), '湖边散步')
    await page.waitForSelector('.diary-entry.active[data-date="' + date + '"]')
})

test('日记：手机清空后，电脑重开时不会从旧缓存复活正文', async t => {
    const date = '2028-07-06'
    const pc = await login(t)
    const phone = await login(t, true)
    await openDiary(pc)
    await goToDate(pc, date)
    await openDiary(phone)
    await phone.click('#backBtn')
    await goToDate(phone, date)
    await pc.click('.tiptap-editor')
    await pc.keyboard.insertText('要清空的草稿')
    await phone.locator('.tiptap-editor').getByText('要清空的草稿').waitFor()
    await pc.click('#viewNotesBtn')
    await pc.waitForSelector('#notesList')
    await phone.click('.tiptap-editor')
    await phone.keyboard.press('ControlOrMeta+a')
    await phone.keyboard.press('Backspace')
    await phone.click('#diaryNext')
    await phone.waitForSelector('#diaryDateTitle time[datetime="2028-07-07"]')
    await openDiary(pc)
    await goToDate(pc, date)
    await pc.waitForFunction(() => document.querySelector('#saveIndicator').textContent === '已连接')
    assert.equal(await pc.textContent('.tiptap-editor'), '')
    assert.equal(await (await api('/diary/' + date)).json(), null)
    assert.deepEqual(await (await api('/diary?month=2028-07')).json(), [])
})

test('日记：桌面和手机共用当天图文，心情和天气分开同步，手机可返回日历', async t => {
    const pc = await login(t)
    const phone = await login(t, true)
    await openDiary(pc)
    await openDiary(phone)
    await phone.click('.tiptap-editor')
    await phone.keyboard.insertText('走了很远，看到了晚霞。')
    await pc.locator('.tiptap-editor').getByText('走了很远，看到了晚霞。').waitFor()
    await Promise.all([
        pc.selectOption('#diaryMood', { index: 2 }),
        phone.selectOption('#diaryWeather', { index: 1 }),
    ])
    await pc.waitForFunction(() => document.querySelector('#diaryWeather').value === '☀️ 晴')
    await phone.waitForFunction(() => document.querySelector('#diaryMood').value === '😌 平静')
    await phone.click('#backBtn')
    await phone.waitForSelector('#diaryTimeline .diary-entry')
    assert.equal(await phone.evaluate(() => document.body.scrollWidth - innerWidth), 0)
    await phone.click('#viewDailyBtn')
    await phone.waitForSelector('.daily-textarea')
    assert.notEqual(await phone.inputValue('.daily-textarea'), '走了很远，看到了晚霞。')
    await pc.click('#viewDailyBtn')
    await pc.waitForSelector('.daily-textarea')
    await openDiary(pc)
    assert.ok((await pc.textContent('.tiptap-editor')).includes('走了很远，看到了晚霞。'))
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

test('换搜索词或清空输入，先前的慢请求不能覆盖结果', async t => {
    const { id } = await (await api('/notes', 'POST', { title: '晚到搜索验证', content: '最终关键词' })).json()
    const page = await login(t)
    const target = page.locator('[data-id="' + id + '"]')
    let release
    const hold = new Promise(resolve => { release = resolve })
    const held = page.waitForRequest(req => req.url().includes('/api/notes/search'))
    await page.route('**/api/notes/search?*', async route => {
        await hold
        await route.fulfill({ json: { items: [], next: null } })
    }, { times: 1 })
    try {
        await page.fill('#searchInput', '上一个词')
        await held
        await page.fill('#searchInput', '最终关键词')
        await target.locator('mark').waitFor()
    } finally {
        release()
    }
    assert.equal(await target.locator('mark').innerText(), '最终关键词')
    await page.fill('#searchInput', '临时搜索')
    await page.fill('#searchInput', '')
    await target.waitFor()
    assert.equal(await page.locator('#notesList mark').count(), 0)
})

test('分页仅传摘要；同时间戳稳定翻页，全文搜索能打开未加载的旧笔记', async t => {
    const updatedAt = '2099-01-01T00:00:00.000Z'
    const ids = Array.from({ length: 58 }, (_, i) => 'batch' + String(i).padStart(3, '0'))
    const unique = '全文末尾[特殊].*字符'
    for (const id of ids) {
        const content = '很长的段落'.repeat(400) + (id === ids.at(-1) ? unique : '')
        const res = await api('/notes', 'POST', { id, updatedAt, title: '分页测试 ' + id, content })
        assert.equal(res.status, 201)
        await res.json()
    }
    for (const suffix of ['?limit=0', '?limit=101', '?limit=1.5', '?cursor=bad']) {
        assert.equal((await api('/notes' + suffix)).status, 400)
    }
    const first = await (await api('/notes?limit=50')).json()
    assert.deepEqual(first.items.map(n => n.id), ids.slice(0, 50))
    assert.ok(first.items.every(n => !('content' in n) && n.excerpt.length <= 121))
    assert.ok(first.next)
    const second = await (await api('/notes?limit=50&cursor=' + encodeURIComponent(first.next))).json()
    assert.deepEqual(second.items.slice(0, 8).map(n => n.id), ids.slice(50))
    const results = await (await api('/notes/search?limit=2', 'POST', { q: '分页测试' })).json()
    assert.deepEqual(results.items.map(n => n.id), ids.slice(0, 2))
    assert.ok(results.next)
    assert.equal((await api('/notes/search', 'POST', { q: ' ' })).status, 400)

    const page = await login(t)
    assert.equal(await page.locator('.note-item').count(), 50)
    const target = page.locator('[data-id="' + ids.at(-1) + '"]')
    assert.equal(await target.count(), 0)
    const search = page.waitForRequest(req => req.url().includes('/api/notes/search'))
    await page.fill('#searchInput', unique)
    const request = await search
    assert.equal(request.method(), 'POST')
    assert.ok(!decodeURIComponent(request.url()).includes(unique))
    await target.locator('mark').waitFor()
    assert.equal(await target.locator('mark').innerText(), unique)
    await open(page, ids.at(-1))
    assert.ok((await page.textContent('.tiptap-editor')).endsWith(unique))
    await page.fill('#searchInput', '')
    assert.equal(await page.locator('.note-item').count(), 50)
    // 模拟第二页网络错误，首屏仍可用；重试必须从原游标继续。
    await page.route('**/api/notes?limit=50&cursor=*', r => r.fulfill({ status: 503 }), { times: 1 })
    await page.locator('#notesList').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.getByText('点击重试', { exact: false }).waitFor()
    assert.equal(await page.locator('.note-item').count(), 50)
    await page.click('.notes-more')
    await target.waitFor()
    const loadedIds = await page.locator('.note-item').evaluateAll(items => items.map(i => i.dataset.id))
    assert.equal(new Set(loadedIds).size, loadedIds.length)
    assert.deepEqual(loadedIds.slice(0, 58), ids)
    await page.fill('#noteTitle', '更改了标题')
    await page.click('.tiptap-editor')
    await target.getByText('更改了标题').waitFor()
    assert.equal(await page.locator('.note-item').first().getAttribute('data-id'), ids[0])
    await page.click('#deleteNoteBtn')
    assert.equal(await target.count(), 0)
    await page.click('.toast-undo')
    await target.waitFor()
    await page.waitForSelector('.tiptap-editor')
    assert.ok((await page.textContent('.tiptap-editor')).endsWith(unique))
})
