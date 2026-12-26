<script setup lang="ts">
import { computed, h } from 'vue'
import type { NoteSummary } from '../../shared/model'

const props = defineProps<{ notes: NoteSummary[]; selected?: string; loading: boolean; more: boolean; error: string }>()
const emit = defineEmits<{ select: [note: NoteSummary]; load: [] }>()
const search = defineModel<string>({ required: true })

// 翻页只追加，不在输入时按更新时间重排已显示的笔记。
const visible = computed(() => props.notes.map(note => ({ note, ...rowText(note) })))

function onScroll(event: Event) {
    if (!props.more || props.loading || props.error) return
    const list = event.target as HTMLElement
    if (list.scrollHeight - list.clientHeight - list.scrollTop < 180) emit('load')
}

// 标题留空时列表用正文首行辨认笔记，不改编辑器里的标题。
function rowText(note: NoteSummary) {
    const title = note.title.trim()
    if (title) return { title, preview: note.match || note.excerpt.slice(0, 60) }
    const firstLine = note.excerpt.split('\n', 1)[0]
    return {
        title: firstLine.slice(0, 60) || '无标题笔记',
        preview: note.match || note.excerpt.slice(firstLine.length).trimStart().slice(0, 60),
    }
}

// 匹配文本交给 Vue 转义，不把笔记或搜索词当成 HTML。
const matcher = computed(() => {
    if (!search.value.trim()) return null
    const escaped = search.value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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
        <div class="search-box">
            <input v-model="search" type="search" class="search-input" id="searchInput" placeholder="搜索笔记..." maxlength="100">
        </div>
        <div class="notes-list" id="notesList" :aria-busy="loading" @scroll.passive="onScroll">
            <div v-if="!visible.length && !loading && !error" class="sidebar-empty">{{ search ? '没有找到匹配的笔记' : '暂无笔记，点击上方创建' }}</div>
            <div v-for="{ note, title, preview } in visible" :key="note.id" class="note-item" :class="{ active: note.id === selected }"
                :data-id="note.id" role="button" tabindex="0" @click="$emit('select', note)" @keydown.enter="$emit('select', note)">
                <div class="note-item-title"><Highlight :text="title" /></div>
                <div class="note-item-date">{{ relativeTime(note.updatedAt) }}</div>
                <div v-if="preview" class="note-item-preview"><Highlight :text="preview" /></div>
            </div>
            <div v-if="loading" class="sidebar-empty" role="status">加载中…</div>
            <button v-else-if="error || more" class="notes-more" @click="$emit('load')">
                {{ error ? error + '，点击重试' : '加载更多' }}
            </button>
        </div>
    </div>
</template>
