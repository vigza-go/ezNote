<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { api, messageOf } from '../api'
import { label, shift, today, weekday, weekdayLabel } from '../dates'

interface Entry {
    date: string
    mood: string
    weather: string
    preview: string
    hasImage: boolean
}

const props = defineProps<{ selected: string; current?: Entry }>()
const emit = defineEmits<{ select: [day: string] }>()
const month = defineModel<string>('month', { required: true })
const query = defineModel<string>('query', { required: true })
const search = computed(() => query.value.trim())
const records = ref<Entry[]>([])
const loading = ref(false)
const error = ref('')
const reload = ref(0)

const start = computed(() => month.value + '-01')
const next = computed(() => shift(start.value, 31).slice(0, 7))
const previous = computed(() => shift(start.value, -1).slice(0, 7))
const days = computed(() => {
    const count = Number(shift(next.value + '-01', -1).slice(-2))
    return Array.from({ length: count }, (_, i) => shift(start.value, i))
})
const offset = computed(() => (weekday(start.value) + 6) % 7)
const entries = computed(() => {
    const current = props.current
    if (search.value || !current || !current.date.startsWith(month.value)) return records.value
    const list = records.value.filter(entry => entry.date !== current.date)
    if (current.preview || current.hasImage || current.mood || current.weather) list.push(current)
    return list.sort((a, b) => b.date.localeCompare(a.date))
})
const marked = computed(() => new Set(entries.value.map(entry => entry.date)))

function select(day: string) {
    emit('select', day)
    if (props.selected === day) month.value = day.slice(0, 7)
}

function changeMonth(event: Event) {
    const picker = event.target as HTMLInputElement
    if (/^\d{4}-(0[1-9]|1[012])$/.test(picker.value)) month.value = picker.value
    else picker.value = month.value
}

watch(() => props.selected, day => { month.value = day.slice(0, 7) })

// 只在跨月搜索时扫描其他月份。新输入或快速翻月会取消旧请求。
watch([month, search, () => props.selected, reload], ([currentMonth, keyword], _, onCleanup) => {
    const abort = new AbortController()
    loading.value = true
    error.value = ''
    const timer = window.setTimeout(async () => {
        try {
            const result = keyword
                ? await api<Entry[]>('/diary/search', {
                    method: 'POST', body: JSON.stringify({ q: keyword }), signal: abort.signal,
                })
                : await api<Entry[]>('/diary?month=' + currentMonth, { signal: abort.signal })
            if (!abort.signal.aborted) records.value = result
        } catch (e) {
            if (!abort.signal.aborted) error.value = messageOf(e)
        } finally {
            if (!abort.signal.aborted) loading.value = false
        }
    }, keyword ? 220 : 0)
    onCleanup(() => {
        clearTimeout(timer)
        abort.abort()
    })
}, { immediate: true })

function refresh() {
    if (!document.hidden) reload.value++
}
document.addEventListener('visibilitychange', refresh)
onBeforeUnmount(() => document.removeEventListener('visibilitychange', refresh))
</script>

<template>
    <div class="sidebar-pane diary-pane" id="diaryPane">
        <div class="search-box">
            <input type="search" v-model="query" id="diarySearch" class="search-input" aria-label="搜索所有日记"
                placeholder="搜索所有日记…" maxlength="100" @keydown.esc="query = ''">
        </div>
        <div v-if="!search" class="diary-calendar">
            <div class="diary-month">
                <button class="diary-nav" id="diaryPrevMonth" title="上个月" @click="month = previous">‹</button>
                <label class="date-picker diary-month-picker">
                    {{ month.slice(0, 4) }} 年 {{ Number(month.slice(-2)) }} 月
                    <input type="month" id="diaryMonth" aria-label="选择月份" :value="month" @change="changeMonth"
                        @click="($event.target as HTMLInputElement).showPicker?.()">
                </label>
                <button class="diary-nav" id="diaryNextMonth" title="下个月" @click="month = next">›</button>
                <button class="diary-today" id="diaryToday" @click="select(today())">写今天</button>
            </div>
            <div class="diary-grid">
                <span v-for="day in '一二三四五六日'" :key="day">{{ day }}</span>
                <button v-for="(day, i) in days" :key="day" :data-date="day" :aria-label="day"
                    :style="i === 0 ? { gridColumnStart: offset + 1 } : undefined"
                    :aria-pressed="day === selected" :aria-current="day === today() ? 'date' : undefined"
                    :class="{ active: day === selected, marked: marked.has(day), today: day === today() }"
                    @click="select(day)">{{ i + 1 }}</button>
            </div>
        </div>
        <h3 class="diary-list-title">
            {{ search ? '搜索结果' : '本月日记' }}
            <span v-if="!loading && !error">{{ entries.length }} 篇</span>
            <button v-if="search" @click="query = ''">返回日历</button>
        </h3>
        <div class="diary-timeline" id="diaryTimeline">
            <div v-if="error" class="sidebar-empty" role="alert">
                {{ error }} <button @click="refresh">重试</button>
            </div>
            <div v-else-if="loading" class="sidebar-empty">加载中…</div>
            <div v-else-if="!entries.length" class="sidebar-empty">
                {{ search ? '没有找到相关日记' : '这个月还没写日记' }}
            </div>
            <button v-for="item in entries" v-else :key="item.date" class="diary-entry" :data-date="item.date"
                :class="{ active: item.date === selected }" @click="select(item.date)">
                <span class="diary-entry-head">
                    <b>{{ search ? item.date : label(item.date) }}</b>
                    <span :class="'wd-' + weekday(item.date)">{{ weekdayLabel(item.date) }}</span>
                    <span class="diary-entry-icons">{{ item.mood.split(' ')[0] }} {{ item.weather.split(' ')[0] }}</span>
                </span>
                <span class="diary-excerpt">{{ item.preview || (item.hasImage ? '[图片]' : [item.mood, item.weather].join(' ')) }}</span>
            </button>
        </div>
    </div>
</template>
