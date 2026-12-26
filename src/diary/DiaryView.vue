<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from 'vue'
import type * as Y from 'yjs'
import Workspace, { type View } from '../Workspace.vue'
import { label, shift, today, weekday, weekdayLabel } from '../dates'
import DiarySidebar from './DiarySidebar.vue'

// 只懒加载编辑器。第一次打开日记时，主导航和日历不必等待编辑器下载。
const DocumentEditor = defineAsyncComponent(() => import('../editor/DocumentEditor.vue'))

const emit = defineEmits<{ switchView: [view: View]; notify: [message: string] }>()
const editor = ref<InstanceType<typeof DocumentEditor>>()
const date = defineModel<string>('date', { required: true })
const browsing = defineModel<boolean>('browsing', { required: true })
const month = defineModel<string>('month', { required: true })
const query = defineModel<string>('query', { required: true })
const text = ref('')
const hasImage = ref(false)
const wordCount = computed(() => text.value.replace(/\s/g, '').length)
const mood = ref('')
const weather = ref('')
const ready = ref(false)
const moods = ['😊 开心', '😌 平静', '🥰 幸福', '🤩 兴奋', '😴 疲惫', '😔 低落', '😟 焦虑', '😠 生气']
const weathers = ['☀️ 晴', '🌤️ 多云', '☁️ 阴', '🌧️ 雨', '⛈️ 雷雨', '❄️ 雪', '🌫️ 雾', '🍃 风']
const current = computed(() => ready.value ? {
    date: date.value, preview: text.value.trim().slice(0, 100), mood: mood.value,
    weather: weather.value, hasImage: hasImage.value,
} : undefined)

// 心情和天气各占一个 Y.Map 键，另一台设备只改正文时不会把它们改回旧值。
let meta: Y.Map<string> | undefined
function readMeta() {
    mood.value = meta?.get('mood') || ''
    weather.value = meta?.get('weather') || ''
}

function connect(doc: Y.Doc) {
    meta = doc.getMap<string>('diary')
    meta.observe(readMeta)
    readMeta()
    ready.value = true
}

function choose(field: 'mood' | 'weather', event: Event) {
    const value = (event.target as HTMLSelectElement).value
    if (value) meta?.set(field, value)
    else meta?.delete(field)
}

function preview(value: string, image: boolean) {
    text.value = value
    hasImage.value = image
}

function openDay(day: string) {
    if (day !== date.value) {
        if (editor.value && !editor.value.canLeave()) return
        meta?.unobserve(readMeta)
        meta = undefined
        readMeta()
        preview('', false)
        ready.value = false
        date.value = day
    }
    browsing.value = false
}

function leave(view: View) {
    if (!editor.value || editor.value.canLeave()) emit('switchView', view)
}

onBeforeUnmount(() => meta?.unobserve(readMeta))
</script>

<template>
    <Workspace view="diary" :editing="!browsing" @switch-view="leave">
        <template #sidebar>
            <DiarySidebar v-model:month="month" v-model:query="query"
                :selected="date" :current="current" @select="openDay" />
        </template>
        <main class="editor-container" id="diaryContainer">
            <DocumentEditor :key="date" :room="'diary/' + date" ref="editor" placeholder="今天有什么想记下来的？"
                @notify="$emit('notify', $event)" @ready="connect" @preview="preview">
                <template #back>
                    <button id="backBtn" class="btn-icon btn-back" title="日历和时间线" @click="browsing = true">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                            <rect x="3" y="5" width="18" height="16" rx="3" />
                            <path d="M7 3v4m10-4v4M3 10h18M7 14h2m2 0h2m2 0h2M7 17h2m2 0h2" />
                        </svg>
                    </button>
                </template>
                <template #title>
                    <div class="diary-day">
                        <button class="diary-nav" id="diaryPrev" title="前一天" @click="openDay(shift(date, -1))">‹</button>
                        <h2 id="diaryDateTitle">
                            <time :datetime="date"><span>{{ date.slice(0, 4) }}年</span>{{ label(date) }}</time>
                            <span class="diary-weekday" :class="'wd-' + weekday(date)">{{ weekdayLabel(date) }}</span>
                        </h2>
                        <button class="diary-nav" id="diaryNext" title="后一天" @click="openDay(shift(date, 1))">›</button>
                        <button v-if="date !== today()" class="diary-today" @click="openDay(today())">今天</button>
                    </div>
                </template>
                <div class="diary-meta">
                    <select id="diaryMood" :disabled="!ready" :value="mood" aria-label="心情" @change="choose('mood', $event)">
                        <option value="">心情</option>
                        <option v-for="value in moods" :key="value">{{ value }}</option>
                    </select>
                    <select id="diaryWeather" :disabled="!ready" :value="weather" aria-label="天气" @change="choose('weather', $event)">
                        <option value="">天气</option>
                        <option v-for="value in weathers" :key="value">{{ value }}</option>
                    </select>
                    <span v-if="date === today()" class="today-badge">今天</span>
                    <span class="diary-count">{{ wordCount }} 字</span>
                </div>
            </DocumentEditor>
        </main>
    </Workspace>
</template>
