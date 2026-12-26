<script setup lang="ts">
import { computed, h } from 'vue'
import type { Note } from '../api'

const props = defineProps<{ notes: Note[]; selected?: string; creating: boolean }>()
defineEmits<{ select: [note: Note]; create: [] }>()
const search = defineModel<string>({ required: true })

const visible = computed(() => {
    const query = search.value.toLowerCase()
    return props.notes
        .filter(note => !query || note.title?.toLowerCase().includes(query) || note.content?.toLowerCase().includes(query))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .map(note => ({ note, ...rowText(note) }))
})

// 标题留空时列表用正文首行辨认笔记，不改编辑器里的标题。
function rowText(note: Note) {
    const title = note.title?.trim()
    const text = note.content?.trim() || ''
    if (title) return { title, preview: text.slice(0, 60) }
    const firstLine = text.split('\n', 1)[0]
    return {
        title: firstLine.slice(0, 60) || '无标题笔记',
        preview: text.slice(firstLine.length).trimStart().slice(0, 60),
    }
}

// 匹配文本交给 Vue 转义，不把笔记或搜索词当成 HTML。
const matcher = computed(() => {
    if (!search.value) return null
    const escaped = search.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp('(' + escaped + ')', 'gi')
})
function Highlight({ text }: { text: string }) {
    if (!matcher.value) return text
    return text.split(matcher.value).map((part, i) => i % 2 ? h('mark', part) : part)
}

function relativeTime(value: string) {
    const date = new Date(value)
    const minutes = Math.floor((Date.now() - date.getTime()) / 60000)
    if (minutes < 1) return '刚刚'
    if (minutes < 60) return `${minutes}分钟前`
    if (minutes < 1440) return `${Math.floor(minutes / 60)}小时前`
    if (minutes < 10080) return `${Math.floor(minutes / 1440)}天前`
    return date.toLocaleDateString('zh-CN')
}
</script>

<template>
    <div id="notesPane" class="sidebar-pane">
        <div class="sidebar-actions">
            <button class="btn btn-primary" id="newNoteBtn" :disabled="creating" @click="$emit('create')">
                <span>+</span> 新建笔记
            </button>
        </div>
        <div class="search-box">
            <input v-model="search" class="search-input" id="searchInput" placeholder="搜索笔记...">
        </div>
        <div class="notes-list" id="notesList">
            <div v-if="!visible.length" class="sidebar-empty">{{ search ? '没有找到匹配的笔记' : '暂无笔记，点击上方创建' }}</div>
            <div v-for="{ note, title, preview } in visible" :key="note.id" class="note-item" :class="{ active: note.id === selected }"
                :data-id="note.id" role="button" tabindex="0" @click="$emit('select', note)" @keydown.enter="$emit('select', note)">
                <div class="note-item-title"><Highlight :text="title" /></div>
                <div class="note-item-date">{{ relativeTime(note.updatedAt) }}</div>
                <div v-if="preview" class="note-item-preview"><Highlight :text="preview" /></div>
            </div>
        </div>
    </div>
</template>
