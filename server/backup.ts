import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished, pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { scheduleJob } from 'node-schedule'
import { root } from './storage'

const zip = promisify(execFile)
const attempts = 10
let running = false

// 只用 WebDAV 的 PUT。显式指定长度以兼容不接受分块上传的服务端；每次重试都重新打开流。
async function upload(url: URL, archive: string, size: number) {
    const request = url.protocol === 'https:' ? https : http
    const req = request(url, {
        method: 'PUT',
        auth: (process.env.WEBDAV_USER || '') + ':' + process.env.WEBDAV_PASSWORD,
        headers: { 'Content-Type': 'application/zip', 'Content-Length': size },
    })
    req.setTimeout(60000, () => req.destroy(new Error('WebDAV 上传超时')))
    const response = new Promise<void>((resolve, reject) => {
        req.once('error', reject)
        req.once('response', res => {
            res.resume()
            const status = res.statusCode || 0
            if (status < 200 || status >= 300) return reject(new Error('WebDAV HTTP ' + status))
            finished(res).then(resolve, reject)
        })
    })
    try {
        await Promise.all([pipeline(createReadStream(archive), req), response])
    } finally {
        req.destroy()
    }
}

export async function createBackup() {
    if (running) return
    const { WEBDAV_URL, WEBDAV_PASSWORD, BACKUP_NAME = 'ezNote-backup' } = process.env
    if (!WEBDAV_URL || !WEBDAV_PASSWORD) return
    const remote = new URL(WEBDAV_URL)
    if (!['http:', 'https:'].includes(remote.protocol)) throw new Error('WebDAV 地址无效')
    remote.pathname = remote.pathname.replace(/\/+$/, '') + '/' + encodeURIComponent(BACKUP_NAME) + '.zip'
    running = true
    let folder: string | undefined
    try {
        folder = await mkdtemp(join(tmpdir(), 'eznote-backup-'))
        const archive = join(folder, 'data.zip')
        // 子进程直接从 data 读取，不复制图片、不阻塞 Node；只暂存一份压缩包供重试。
        await zip('zip', ['-q', '-r', '-y', '-MM', archive, 'data', '-x', '*.tmp'], { cwd: root })
        const { size } = await stat(archive)
        for (let i = 1; i <= attempts; i++) {
            try {
                await upload(remote, archive, size)
                console.log('WebDAV 备份成功:', size, 'bytes')
                return
            } catch (error) {
                if (i === attempts) throw error
                console.error('WebDAV 上传失败，第', i, '次:', error instanceof Error ? error.message : '网络异常')
                await delay(1000 * 2 ** (i - 1))
            }
        }
    } finally {
        running = false
        if (folder) await rm(folder, { recursive: true, force: true })
    }
}

export function scheduleBackup() {
    const run = () => createBackup().catch(error => console.error('备份失败:', error instanceof Error ? error.message : '未知错误'))
    scheduleJob('0 3 * * *', run)
    console.log('WebDAV 定时备份已启动，每天凌晨 3:00 执行')
    void run()
}
