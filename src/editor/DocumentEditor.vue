<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import { api, cacheName, messageOf } from '../api'
import { createEditor } from './editor'

const { room, placeholder } = defineProps<{ room: string; placeholder: string }>()
const emit = defineEmits<{
    back: []
    ready: [doc: Y.Doc]
    preview: [text: string, hasImage: boolean]
    notify: [message: string]
}>()
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const cacheError = ref(false)
const content = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const status = ref('连接中…')
const online = ref(1)
const ready = ref(false)
const requests = new AbortController()
let editor: Editor | undefined
let provider: WebsocketProvider
let previewTimer: number | undefined
const offlineEdit = ref(false)

function updatePreview() {
    clearTimeout(previewTimer)
    previewTimer = undefined
    if (!editor) return
    emit('preview', editor.getText({ blockSeparator: '\n' }), !!content.value?.querySelector('img[src]'))
}

function pickImage() {
    const input = fileInput.value!
    const file = input.files?.[0]
    if (file) void upload(file)
    input.value = ''
}

async function upload(file: File) {
    if (file.size > 3 * 1024 * 1024) {
        emit('notify', '图片大小不能超过 3MB')
        return
    }
    if (uploading.value) {
        emit('notify', '请等待上一张图片上传完成')
        return
    }
    uploading.value = true
    try {
        const { url } = await api<{ url: string }>('/upload', {
            method: 'POST', body: file, signal: requests.signal,
        })
        if (!requests.signal.aborted) editor?.chain().focus().setImage({ src: url }).run()
    } catch (error) {
        if (!requests.signal.aborted) emit('notify', '上传失败：' + messageOf(error))
    } finally {
        uploading.value = false
    }
}

function warnIfOffline(event: BeforeUnloadEvent) {
    if ((!offlineEdit.value || !cacheError.value) && !uploading.value) return
    event.preventDefault()
    event.returnValue = true
}

onMounted(() => {
    const doc = new Y.Doc()
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    provider = new WebsocketProvider(protocol + '//' + location.host, room, doc, {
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
            editor?.setEditable(false)
            status.value = '加载失败'
        }
    })
    provider.on('status', ({ status: state }) => {
        if (!provider.shouldConnect) return
        if (state === 'connected') provider.awareness.setLocalStateField('user', user)
        status.value = state === 'connected' ? '同步中…' : state === 'connecting' ? '连接中…' : '离线'
    })
    function mountEditor() {
        if (editor || requests.signal.aborted || status.value === '加载失败') return
        editor = createEditor({
            element: content.value!, menu: menu.value!, provider, upload, placeholder,
            update() {
                clearTimeout(previewTimer)
                previewTimer = window.setTimeout(updatePreview, 250)
            },
        })
        ready.value = true
        emit('ready', doc)
        updatePreview()
    }

    // 本机缓存与网络只合并 Yjs 增量，不用旧的纯文本覆盖远端。空缓存必须等首次握手。
    let cache: IndexeddbPersistence | undefined
    try {
        if (!window.indexedDB) throw new Error('IndexedDB unavailable')
        cache = new IndexeddbPersistence(cacheName(room), doc)
        cache.whenSynced.then(local => {
            if (requests.signal.aborted) return
            local.db?.addEventListener('error', () => { cacheError.value = true })
            if (doc.share.size) mountEditor()
        })
        cache.get('version').catch(() => { cacheError.value = true })
    } catch {
        cacheError.value = true
    }

    doc.on('update', (_, origin) => {
        if (ready.value && origin !== provider && origin !== cache && !provider.synced) offlineEdit.value = true
    })
    provider.on('sync', synced => {
        if (!synced || requests.signal.aborted) return
        status.value = '已连接'
        offlineEdit.value = false
        mountEditor()
    })
    provider.connect()
    window.addEventListener('beforeunload', warnIfOffline)
})

function canLeave() {
    if (uploading.value) {
        emit('notify', '正在上传图片，请稍后再切换')
        return false
    }
    if (offlineEdit.value) {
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
            <slot name="back">
                <button class="btn-icon btn-back" id="backBtn" title="返回列表" @click="$emit('back')">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M15 18l-6-6 6-6"/>
                    </svg>
                </button>
            </slot>
            <slot name="title" />
            <div class="editor-status">
                <span id="saveIndicator" class="save-indicator" :class="{ saved: status === '已连接' }">{{ offlineEdit ? '离线 · 待同步' : status }}</span>
                <span v-show="online > 1" id="onlineCount" class="online-count">{{ online }}人在线</span>
            </div>
            <button class="btn-icon" id="scrollBottomBtn" title="跳到底部" @click="content?.scrollTo(0, content.scrollHeight)">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 5v14M5 12l7 7 7-7"/>
                </svg>
            </button>
            <button class="btn-icon insert-image" id="insertImageBtn" title="插入图片" :disabled="!ready || uploading"
                @click="fileInput?.click()">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                    <rect x="3" y="3" width="18" height="18" rx="3" />
                    <circle cx="9" cy="9" r="2" /><path d="m4 18 5-5 3 3 4-5 5 6"/>
                </svg>
            </button>
            <input ref="fileInput" type="file" hidden accept="image/*" @change="pickImage">
            <slot name="actions" />
        </div>
        <slot />
        <div v-if="cacheError" class="save-warning" role="alert">本机无法缓存编辑，请保持联网。</div>
        <div v-if="status === '加载失败'" class="save-warning" role="alert">无法读取原文档，已停止同步。请检查文件后重新打开。</div>
        <div v-else-if="!ready" class="empty-state">{{ status === '离线' ? '未连接，正在重试…' : '正在同步…' }}</div>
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
