<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, reactive, ref } from 'vue'
import LoginScreen from './LoginScreen.vue'
import Workspace, { type View } from './Workspace.vue'
import NoteList from './notes/NoteList.vue'
import DailyView from './daily/DailyView.vue'
import DiaryView from './diary/DiaryView.vue'
import type { Note, NoteSummary } from '../shared/model'
import { api, cacheName, messageOf } from './api'
import { useNotes } from './notes/useNotes'
import { today } from './dates'

const NoteEditor = defineAsyncComponent(() => import('./notes/NoteEditor.vue'))
const editor = ref<{ canLeave(): Promise<boolean> }>()
const { notes, selected, query, rows, more, loading, error, hidden, load, forget, updateNote } = useNotes()
const creating = ref(false)
const view = ref<View>('notes')

// 切换模块只保留本页的查看位置，不保留编辑器、连接或日报副本。
const daily = reactive({ date: '', overview: false, range: 14, showEmpty: false })
const diary = reactive({ date: '', browsing: false, month: '', query: '' })

const toast = ref('')
let toastTimer: number | undefined
function notify(message: string) {
    clearTimeout(toastTimer)
    toast.value = message
    toastTimer = window.setTimeout(() => { toast.value = '' }, 3500)
}

let navigation = 0
async function navigate(note?: NoteSummary, target: View = 'notes') {
    const request = ++navigation
    if (editor.value && !await editor.value.canLeave()) return
    if (request !== navigation) return
    if (target === 'notes') selected.value = note
    else if (target === 'daily') daily.date ||= today()
    else if (!diary.date) {
        diary.date = today()
        diary.month = diary.date.slice(0, 7)
    }
    view.value = target
}

function switchView(target: View) {
    void navigate(selected.value, target)
}

async function createNote() {
    if (creating.value || !notes.value) return
    creating.value = true
    const request = navigation
    try {
        const { id, title, updatedAt } = await api<Note>('/notes', { method: 'POST', body: '{}' })
        const note = { id, title, updatedAt, excerpt: '' }
        notes.value.items.unshift(note)
        if (request === navigation) {
            query.value = ''
            await navigate(note)
        }
    } catch (error) {
        notify(messageOf(error))
    } finally {
        creating.value = false
    }
}

// 4 秒撤销期内只隐藏，撤销不重建服务器文档，避免丢失 .yjs 图文状态。
const pendingDelete = ref<NoteSummary>()
let deleteTimer: number | undefined
async function confirmDelete() {
    const note = pendingDelete.value
    if (!note) return
    clearTimeout(deleteTimer)
    pendingDelete.value = undefined
    try {
        await api('/notes/' + note.id, { method: 'DELETE' })
    } catch (error) {
        hidden.delete(note.id)
        notify('删除失败：' + messageOf(error))
        return
    }
    forget(note.id)
    // 撤销期后且服务端确认删除，才清除此设备上的协同快照。
    try { indexedDB.deleteDatabase(cacheName(note.id)) } catch { /* 本机未开启离线存储 */ }
}

async function removeNote() {
    const note = selected.value
    if (!note || !notes.value) return
    const request = ++navigation
    if (!await editor.value?.canLeave() || request !== navigation) return
    void confirmDelete()
    pendingDelete.value = note
    hidden.add(note.id)
    selected.value = undefined
    deleteTimer = window.setTimeout(confirmDelete, 4000)
}

function undoDelete() {
    const note = pendingDelete.value
    if (!note) return
    clearTimeout(deleteTimer)
    pendingDelete.value = undefined
    hidden.delete(note.id)
    if (view.value === 'notes' && !selected.value) selected.value = note
}

onBeforeUnmount(() => {
    clearTimeout(deleteTimer)
    clearTimeout(toastTimer)
})
</script>

<template>
    <LoginScreen v-if="!notes" @ready="notes = $event" />
    <DailyView v-else-if="view === 'daily'" v-model:date="daily.date" v-model:overview="daily.overview"
        v-model:range="daily.range" v-model:show-empty="daily.showEmpty" @switch-view="switchView" />
    <DiaryView v-else-if="view === 'diary'" v-model:date="diary.date" v-model:browsing="diary.browsing"
        v-model:month="diary.month" v-model:query="diary.query" @switch-view="switchView" @notify="notify" />
    <Workspace v-else view="notes" :editing="!!selected" @switch-view="switchView">
        <template #action>
            <button class="btn btn-primary" id="newNoteBtn" :disabled="creating" @click="createNote">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                </svg>
                新建笔记
            </button>
        </template>
        <template #sidebar>
            <NoteList v-model="query" :notes="rows" :selected="selected?.id" :more="more"
                :loading="loading" :error="error" @select="navigate" @load="load" />
        </template>
        <main id="editorContainer" class="editor-container">
            <NoteEditor v-if="selected" :key="selected.id" ref="editor" :note="selected"
                @back="navigate()" @remove="removeNote" @update="updateNote" @notify="notify" />
            <div v-else id="emptyState" class="empty-state">
                <div class="empty-state-icon">📝</div>
                <div class="empty-state-text">选择一个笔记开始编辑</div>
                <div class="empty-state-hint">或点击左上方的“新建笔记”</div>
            </div>
        </main>
    </Workspace>
    <div v-if="pendingDelete" class="toast" role="status">
        <span>笔记已删除</span><button class="toast-undo" @click="undoDelete">撤销</button>
    </div>
    <div v-else-if="toast" class="toast" role="status">{{ toast }}</div>
</template>
