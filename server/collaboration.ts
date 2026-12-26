import type { Server } from 'node:http'
import { WebSocket, WebSocketServer, type RawData, type VerifyClientCallbackSync } from 'ws'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as sync from 'y-protocols/sync'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { canReadMedia } from './auth'
import { isDiaryRoom, loadDiary, saveDiary } from './diary'
import { isValidId, loadNote, saveDocument } from './noteStore'
import { withWriteLock } from './storage'

const messageSync = 0
const messageAwareness = 1
const messageQueryAwareness = 3
const SAVE_DELAY = 2000

interface Room {
    ydoc: Y.Doc
    awareness: Awareness
    peers: Map<WebSocket, Set<number>>
    dirty: boolean
    timer?: NodeJS.Timeout
}

const rooms = new Map<string, Room>()
export const activeDocs: ReadonlyMap<string, Room> = rooms

function send(conn: WebSocket, data: Uint8Array) {
    if (conn.readyState === WebSocket.OPEN) conn.send(data)
}

function presence(awareness: Awareness, ids = [...awareness.getStates().keys()]) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageAwareness)
    encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, ids))
    return encoding.toUint8Array(encoder)
}

function handshake(conn: WebSocket, doc: Y.Doc) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    sync.writeSyncStep1(encoder, doc)
    send(conn, encoding.toUint8Array(encoder))
}

function receive(conn: WebSocket, room: Room, data: RawData) {
    if (!room.peers.has(conn)) return
    const packet = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data
    const decoder = decoding.createDecoder(packet)
    switch (decoding.readVarUint(decoder)) {
        case messageSync: {
            const encoder = encoding.createEncoder()
            encoding.writeVarUint(encoder, messageSync)
            const type = sync.readSyncMessage(decoder, encoder, room.ydoc, conn)
            if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder))
            if (type === sync.messageYjsSyncStep1) handshake(conn, room.ydoc)
            break
        }
        case messageAwareness:
            applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn)
            break
        case messageQueryAwareness:
            send(conn, presence(room.awareness))
    }
}

// 创建、最后一次保存、重连、删除与标题更新都走同一把文档锁。
async function createRoom(id: string): Promise<Room> {
    const ydoc = new Y.Doc()
    try {
        if (isDiaryRoom(id)) await loadDiary(id.slice(6), ydoc)
        else await loadNote(id, ydoc)
    } catch (error) {
        ydoc.destroy()
        throw error
    }
    const awareness = new Awareness(ydoc)
    awareness.setLocalState(null)
    const peers = new Map<WebSocket, Set<number>>()
    const room: Room = { ydoc, awareness, peers, dirty: false }
    type Changes = { added: number[]; updated: number[]; removed: number[] }
    awareness.on('update', ({ added, updated, removed }: Changes, origin: WebSocket) => {
        const ids = peers.get(origin)
        for (const client of [...added, ...updated]) ids?.add(client)
        for (const client of removed) ids?.delete(client)
        const packet = presence(awareness, [...added, ...updated, ...removed])
        for (const peer of peers.keys()) if (peer !== origin) send(peer, packet)
    })
    ydoc.on('update', (update, origin) => {
        room.dirty = true
        clearTimeout(room.timer)
        room.timer = setTimeout(() => flush(id, room), SAVE_DELAY)
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, messageSync)
        sync.writeUpdate(encoder, update)
        const packet = encoding.toUint8Array(encoder)
        for (const peer of peers.keys()) if (peer !== origin) send(peer, packet)
    })
    rooms.set(id, room)
    return room
}

export function dropDoc(id: string) {
    const room = rooms.get(id)
    if (!room) return
    rooms.delete(id)
    clearTimeout(room.timer)
    for (const conn of room.peers.keys()) conn.close()
    room.peers.clear()
    room.ydoc.destroy() // Awareness 随文档销毁
}

function flush(id: string, room: Room) {
    return withWriteLock(id, async () => {
        if (rooms.get(id) !== room) return
        if (room.dirty) {
            room.dirty = false
            try {
                if (isDiaryRoom(id)) await saveDiary(id.slice(6), room.ydoc)
                else await saveDocument(id, room.ydoc)
            } catch (error) {
                // I/O 失败不销毁最后一份正文；没有新输入时也会重试。
                room.dirty = true
                clearTimeout(room.timer)
                room.timer = setTimeout(() => flush(id, room), 30000)
                console.error('文档保存失败，稍后重试:', id, error)
                return
            }
        }
        if (!room.dirty && room.peers.size === 0) dropDoc(id)
    })
}

function connect(conn: WebSocket, id: string, room: Room) {
    room.peers.set(conn, new Set())
    const ping = setInterval(() => {
        if (conn.readyState === WebSocket.OPEN) conn.ping()
    }, 30000)
    conn.on('close', () => {
        clearInterval(ping)
        const ids = room.peers.get(conn)
        if (!ids) return
        room.peers.delete(conn)
        if (ids.size) removeAwarenessStates(room.awareness, [...ids], conn)
        if (!room.peers.size) {
            clearTimeout(room.timer)
            void flush(id, room)
        }
    })
    conn.on('message', data => {
        try { receive(conn, room, data) }
        catch { conn.close(1003, 'Invalid sync message') }
    })
    if (room.awareness.getStates().size) send(conn, presence(room.awareness))
    handshake(conn, room.ydoc)
    conn.resume()
}

export function attachCollaboration(server: Server) {
    const verifyClient: VerifyClientCallbackSync = ({ req }) => canReadMedia(req)
    const wss = new WebSocketServer({ server, verifyClient })
    wss.on('connection', (conn, req) => {
        conn.on('error', () => conn.terminate())
        const id = new URL(req.url || '/', 'http://localhost').pathname.slice(1)
        if (!isValidId(id) && !isDiaryRoom(id)) return conn.close()
        // 异步加载期间暂停读取，握手包不会落到未初始化的文档上。
        conn.pause()
        void withWriteLock(id, async () => {
            if (conn.readyState !== WebSocket.OPEN) return
            const room = rooms.get(id) || await createRoom(id)
            if (conn.readyState === WebSocket.OPEN) connect(conn, id, room)
            else if (!room.peers.size && !room.dirty) dropDoc(id)
        }).catch(error => {
            console.error('文档加载失败，保留原文件:', id, error)
            conn.resume()
            conn.close(1011, 'Document unavailable')
        })
    })
}
