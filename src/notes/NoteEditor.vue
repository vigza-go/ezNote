<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { api, ApiError, messageOf, type Note } from '../api'
import { useAutosave } from '../useAutosave'
import { createEditor } from './editor'

const props = defineProps<{ note: Note }>()
const emit = defineEmits<{
    back: []
    remove: []
    notify: [message: string]
    update: [id: string, patch: Partial<Note>]
}>()

// 父组件以 note.id 为 key。所有异步回调都只持有这篇笔记自己的资源。
const { id } = props.note
const title = ref(props.note.title)
let baseTitle = title.value
const remoteTitle = ref<string>()
const content = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const status = ref('连接中…')
const online = ref(1)
const ready = ref(false)
const requests = new AbortController()
let editor: Editor | undefined
let provider: WebsocketProvider
let previewTimer: number | undefined
let offlineEdit = false

const titleSave = useAutosave(async () => {
    if (remoteTitle.value !== undefined) throw new ApiError('标题冲突', 409)
    try {
        const note = await api<Note>('/notes/' + id, {
            method: 'PUT',
            body: JSON.stringify({ title: title.value, baseTitle }),
            signal: requests.signal,
            keepalive: true,
        })
        baseTitle = note.title
        emit('update', id, { title: note.title, updatedAt: note.updatedAt })
    } catch (error) {
        if (error instanceof ApiError && error.status === 409) remoteTitle.value = String(error.current)
        throw error
    }
}, 500)

function resolveTitle(useLocal: boolean) {
    if (remoteTitle.value === undefined) return
    baseTitle = remoteTitle.value
    remoteTitle.value = undefined
    if (useLocal) void titleSave.flush()
    else {
        title.value = baseTitle
        emit('update', id, { title: baseTitle })
        titleSave.reset()
    }
}

function updatePreview() {
    clearTimeout(previewTimer)
    previewTimer = undefined
    if (!editor) return
    const text = editor.getText()
    if (text !== props.note.content) {
        emit('update', id, { content: text, updatedAt: new Date().toISOString() })
    }
}

async function upload(file: File) {
    if (file.size > 3 * 1024 * 1024) {
        emit('notify', '图片大小不能超过 3MB')
        return
    }
    try {
        const { url } = await api<{ url: string }>('/upload', {
            method: 'POST', body: file, signal: requests.signal,
        })
        if (!requests.signal.aborted) editor?.chain().focus().setImage({ src: url }).run()
    } catch (error) {
        if (!requests.signal.aborted) emit('notify', '上传失败：' + messageOf(error))
    }
}

function warnIfOffline(event: BeforeUnloadEvent) {
    if (!offlineEdit) return
    event.preventDefault()
    event.returnValue = true
}

onMounted(() => {
    const doc = new Y.Doc()
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    provider = new WebsocketProvider(protocol + '//' + location.host, id, doc, {
        connect: false, resyncInterval: 5000, disableBc: true,
    })
    const colors = ['#c04865', '#397bd4', '#159b84', '#a05acc', '#d57d32']
    const user = { name: '用户' + doc.clientID % 100, color: colors[doc.clientID % colors.length] }
    provider.awareness.on('change', () => {
        online.value = provider.awareness.getStates().size
    })
    provider.on('connection-close', event => {
        if (event?.code === 1011 && event.reason === 'Document unavailable') {
            provider.shouldConnect = false
            status.value = '加载失败'
        }
    })
    provider.on('status', ({ status: state }) => {
        if (!provider.shouldConnect) return
        if (state === 'connected') provider.awareness.setLocalStateField('user', user)
        status.value = state === 'connected' ? '同步中…' : state === 'connecting' ? '连接中…' : '离线'
    })
    doc.on('update', (_, origin) => {
        if (origin !== provider && !provider.synced) offlineEdit = true
    })
    // 初次握手已经带有完整状态。不要先创建空编辑器，也无需再异步注入一份旧快照。
    provider.on('sync', synced => {
        if (!synced || requests.signal.aborted) return
        status.value = '已连接'
        offlineEdit = false
        if (editor) return
        editor = createEditor({
            element: content.value!, menu: menu.value!, provider, upload,
            update() {
                clearTimeout(previewTimer)
                previewTimer = window.setTimeout(updatePreview, 250)
            },
        })
        ready.value = true
    })
    provider.connect()
    window.addEventListener('beforeunload', warnIfOffline)
})

async function canLeave() {
    if (!await titleSave.flush()) return false
    if (offlineEdit) {
        emit('notify', '正文尚未同步，请联网后再切换')
        return false
    }
    if (previewTimer) updatePreview()
    return true
}
defineExpose({ canLeave })

onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', warnIfOffline)
    requests.abort()
    clearTimeout(previewTimer)
    editor?.destroy()
    provider.destroy()
    provider.doc.destroy()
})
</script>

<template>
    <div id="editorWrapper" class="editor-wrapper">
        <div class="editor-header">
            <button class="btn-icon btn-back" id="backBtn" title="返回列表" @click="$emit('back')">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M15 18l-6-6 6-6"/>
                </svg>
            </button>
            <input id="noteTitle" v-model="title" class="editor-title-input" placeholder="无标题笔记" maxlength="500"
                @input="titleSave.changed" @blur="titleSave.flush">
            <span id="saveIndicator" class="save-indicator" :class="{ saved: status === '已连接' }">{{ status }}</span>
            <span v-show="online > 1" id="onlineCount" class="online-count">{{ online }}人在线</span>
            <button class="btn-icon" id="scrollBottomBtn" title="跳到底部" @click="content?.scrollTo(0, content.scrollHeight)">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 5v14M5 12l7 7 7-7"/>
                </svg>
            </button>
            <button class="btn-icon" id="deleteNoteBtn" title="删除笔记" @click="$emit('remove')">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
                </svg>
            </button>
        </div>
        <div v-if="remoteTitle !== undefined" class="save-warning" role="alert">
            另一端已将标题改为「{{ remoteTitle || '无标题笔记' }}」
            <button @click="resolveTitle(false)">用另一端</button>
            <button @click="resolveTitle(true)">保留本机标题</button>
        </div>
        <div v-else-if="titleSave.error.value" class="save-warning" role="alert">
            标题未保存：{{ titleSave.error.value }} <button @click="titleSave.flush">重试</button>
        </div>
        <div v-if="status === '加载失败'" class="save-warning" role="alert">无法读取原笔记，已停止同步。请检查文件后重新打开。</div>
        <div v-else-if="!ready" class="empty-state">{{ status === '离线' ? '未连接，正在重试…' : '正在同步笔记…' }}</div>
        <div id="editorContent" ref="content" class="editor-content"></div>
        <div id="bubbleMenu" ref="menu" class="bubble-menu" @mousedown.prevent>
            <button data-action="bold" title="粗体" @click="editor?.chain().focus().toggleBold().run()"><b>B</b></button>
            <button data-action="italic" title="斜体" @click="editor?.chain().focus().toggleItalic().run()"><i>I</i></button>
            <button data-action="underline" title="下划线" @click="editor?.chain().focus().toggleUnderline().run()"><u>U</u></button>
            <button data-action="strike" title="删除线" @click="editor?.chain().focus().toggleStrike().run()"><s>S</s></button>
            <button data-action="code" title="行内代码" @click="editor?.chain().focus().toggleCode().run()">&lt;&gt;</button>
            <div class="separator"></div>
            <button data-action="h2" title="标题2" @click="editor?.chain().focus().toggleHeading({ level: 2 }).run()">H2</button>
            <button data-action="h3" title="标题3" @click="editor?.chain().focus().toggleHeading({ level: 3 }).run()">H3</button>
            <div class="separator"></div>
            <button data-action="bulletList" title="无序列表" @click="editor?.chain().focus().toggleBulletList().run()">• 列表</button>
            <button data-action="orderedList" title="有序列表" @click="editor?.chain().focus().toggleOrderedList().run()">1. 列表</button>
            <button data-action="blockquote" title="引用" @click="editor?.chain().focus().toggleBlockquote().run()">❝</button>
            <button data-action="codeBlock" title="代码块" @click="editor?.chain().focus().toggleCodeBlock().run()">{ }</button>
        </div>
    </div>
</template>
