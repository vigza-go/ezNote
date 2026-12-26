<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { noteExcerpt, type NoteSummary } from '../../shared/model'
import { api, ApiError } from '../api'
import { useAutosave } from '../useAutosave'
import DocumentEditor from '../editor/DocumentEditor.vue'

const props = defineProps<{ note: NoteSummary }>()
const emit = defineEmits<{
    back: []
    remove: []
    notify: [message: string]
    update: [id: string, patch: Partial<NoteSummary>]
}>()

// 父组件以 note.id 为 key。所有异步回调都只持有这篇笔记自己的资源。
const { id } = props.note
const title = ref(props.note.title)
let baseTitle = title.value
const remoteTitle = ref<string>()
const documentEditor = ref<InstanceType<typeof DocumentEditor>>()
const requests = new AbortController()

const titleSave = useAutosave(async () => {
    if (remoteTitle.value !== undefined) throw new ApiError('标题冲突', 409)
    try {
        const note = await api<NoteSummary>('/notes/' + id + '?summary=1', {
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

// 正文只属于当前编辑器，不把它塞回列表。首次挂载不能把浏览旧笔记当成修改。
let previous: string | undefined
function updatePreview(text: string) {
    const excerpt = noteExcerpt(text)
    if (previous === undefined) {
        if (excerpt !== props.note.excerpt) emit('update', id, { excerpt })
    } else if (previous !== text) {
        emit('update', id, { excerpt, updatedAt: new Date().toISOString() })
    }
    previous = text
}

async function canLeave() {
    return await titleSave.flush() && !!documentEditor.value?.canLeave()
}

defineExpose({ canLeave })
onBeforeUnmount(() => requests.abort())
</script>

<template>
    <DocumentEditor ref="documentEditor" :room="id" placeholder="开始写笔记..."
        @back="$emit('back')" @notify="$emit('notify', $event)"
        @preview="updatePreview">
        <template #title>
            <input id="noteTitle" v-model="title" class="editor-title-input" placeholder="无标题笔记" maxlength="500"
                @input="titleSave.changed" @blur="titleSave.flush">
        </template>
        <template #actions>
            <button class="btn-icon" id="deleteNoteBtn" title="删除笔记" @click="$emit('remove')">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
                </svg>
            </button>
        </template>
        <div v-if="remoteTitle !== undefined" class="save-warning" role="alert">
            另一端已将标题改为「{{ remoteTitle || '无标题笔记' }}」
            <button @click="resolveTitle(false)">用另一端</button>
            <button @click="resolveTitle(true)">保留本机标题</button>
        </div>
        <div v-else-if="titleSave.error.value" class="save-warning" role="alert">
            标题未保存：{{ titleSave.error.value }} <button @click="titleSave.flush">重试</button>
        </div>
    </DocumentEditor>
</template>
