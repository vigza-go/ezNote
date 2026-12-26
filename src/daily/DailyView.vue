<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import Workspace, { type View } from '../Workspace.vue'
import { api, ApiError, messageOf } from '../api'
import { useAutosave } from '../useAutosave'
import DailySection from './DailySection.vue'
import DailyOverview from './DailyOverview.vue'
import { label, shift, today, weekday, weekdayLabel } from '../dates'
import { editable, itemCount, mergeSections, serialize, summary, type Report, type Section } from './report'

const date = defineModel<string>('date', { required: true })
const overview = defineModel<boolean>('overview', { required: true })
const range = defineModel<number>('range', { required: true })
const showEmpty = defineModel<boolean>('showEmpty', { required: true })
const emit = defineEmits<{ switchView: [view: View] }>()
const sections = ref<Section[]>([])
const loadError = ref('')
const loading = ref(false)
const dates = ref(new Map<string, number>())
const dateList = computed(() => [...new Set([...dates.value.keys(), today(), date.value])].sort().reverse())

// 原始版本与编辑草稿分开，重新拉取数据不能悄悄替换正在编辑的内容。
let base: Report
let request: AbortController | undefined
const conflict = ref<Report>()
const otherChanges = computed(() => {
    if (!conflict.value) return []
    const other = conflict.value.sections
    const { conflicts } = mergeSections(base.sections, sections.value, other)
    return conflicts.map(key => {
        const section = other.find(s => s.key === key)
        return section ? section.title + '：' + summary(section) : key + '：已删除'
    })
})

async function loadDates() {
    try {
        const [all, recent] = await Promise.all([
            api<string[]>('/daily/dates'),
            api<Report[]>(`/daily?to=${today()}&days=60`),
        ])
        const counts = new Map(all.map(day => [day, 0]))
        for (const report of recent) counts.set(report.date, itemCount(report.sections))
        dates.value = counts
        if (base) updateCount(base)
    } catch {
        // 侧栏统计失败不影响当日读写。
    }
}

function updateCount(day: Report) {
    if (day.updatedAt) dates.value.set(day.date, itemCount(day.sections))
    else dates.value.delete(day.date)
}

const save = useAutosave(async () => {
    if (conflict.value) throw new ApiError('请先选择要保留的内容', 409)
    const body = JSON.stringify({ sections: serialize(sections.value), baseUpdatedAt: base.updatedAt })
    try {
        base = await api<Report>('/daily/' + base.date, {
            method: 'PUT', body, keepalive: new Blob([body]).size < 64000,
        })
        updateCount(base)
    } catch (e) {
        if (!(e instanceof ApiError && e.status === 409 && e.current)) throw e
        const latest = e.current as Report
        const merged = mergeSections(base.sections, sections.value, latest.sections)
        if (merged.conflicts.length) {
            conflict.value = latest
            throw e
        }
        // 不同栏目自动合并，以最新版本重试，包括请求进行中刚输入的字。
        applyMerge(latest, merged.sections)
    }
}, 800)

function applyMerge(latest: Report, merged: Section[]) {
    base = latest
    sections.value = editable(merged)
    conflict.value = undefined
    save.changed()
}

function resolve(useLocal: boolean) {
    if (!conflict.value) return
    const latest = conflict.value
    const merged = mergeSections(base.sections, sections.value, latest.sections, useLocal)
    applyMerge(latest, merged.sections)
    void save.flush()
}

const hint = computed(() => save.saving.value ? '保存中…'
    : save.dirty.value ? '未保存' : save.saved.value ? '已保存' : '')

async function openDay(target: string) {
    if (!target || !await save.flush()) return
    request?.abort()
    const controller = request = new AbortController()
    date.value = target
    overview.value = false
    loading.value = true
    loadError.value = ''
    save.reset()
    try {
        const day = await api<Report>('/daily/' + target, { signal: controller.signal })
        if (controller.signal.aborted) return
        base = day
        sections.value = editable(day.sections)
        updateCount(day)
    } catch (error) {
        if (!controller.signal.aborted) loadError.value = messageOf(error)
    } finally {
        if (!controller.signal.aborted) loading.value = false
    }
}

async function toggleOverview() {
    if (overview.value) return openDay(date.value)
    if (!await save.flush()) return
    request?.abort()
    overview.value = true
}

async function leave(view: View) {
    if (await save.flush()) emit('switchView', view)
}

function pickDate(event: Event) {
    const input = event.target as HTMLInputElement
    const target = input.value
    input.value = date.value
    void openDay(target)
}

// 后台恢复及停留在同一天时同步另一端的修改。请求期间若开始编辑，交给保存时的版本校验。
async function refresh() {
    if (document.hidden || overview.value || loading.value || loadError.value || save.dirty.value || !base) return
    const previous = base
    try {
        const day = await api<Report>('/daily/' + previous.date, { signal: request?.signal })
        if (base !== previous || save.dirty.value || day.updatedAt === previous.updatedAt) return
        base = day
        sections.value = editable(day.sections)
        updateCount(day)
    } catch {
        // 弱网时保留当前内容，等下次刷新。
    }
}

if (!overview.value) void openDay(date.value)
void loadDates()
const refreshTimer = window.setInterval(refresh, 10000)
document.addEventListener('visibilitychange', refresh)
onBeforeUnmount(() => {
    request?.abort()
    clearInterval(refreshTimer)
    document.removeEventListener('visibilitychange', refresh)
})
</script>

<template>
    <Workspace view="daily" @switch-view="leave">
        <template #action>
            <button id="dailyJumpToday" class="btn btn-primary" @click="openDay(today())">写今天</button>
        </template>
        <template #sidebar>
            <div class="sidebar-pane" id="dailyPane">
                <div class="sidebar-subtitle">有记录的日期</div>
                <div class="daily-date-list" id="dailyDateList">
                    <div v-for="day in dateList" :key="day" class="daily-date-item" :class="{ active: !overview && day === date }"
                        :data-date="day" role="button" tabindex="0" @click="openDay(day)" @keydown.enter="openDay(day)">
                        <span class="dd-date">{{ label(day) }}</span>
                        <span class="dd-weekday" :class="'wd-' + weekday(day)">{{ weekdayLabel(day) }}</span>
                        <span v-if="dates.get(day)" class="dd-count">{{ dates.get(day) }} 条</span>
                    </div>
                </div>
            </div>
        </template>
        <main class="daily-container" id="dailyContainer" :class="{ 'overview-mode': overview }">
            <div class="daily-header">
                <div class="daily-nav">
                    <button class="daily-nav-btn" id="dailyPrev" title="前一天" @click="openDay(shift(date, -1))">‹</button>
                    <label class="date-picker daily-date-title" id="dailyDateTitle">
                        <time :datetime="date"><span>{{ date.slice(0, 4) }}年</span>{{ label(date) }}</time>
                        <span class="wd-label" :class="'wd-' + weekday(date)">{{ weekdayLabel(date) }}</span>
                        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
                            <path d="m2 4 4 4 4-4" stroke-width="1.5" />
                        </svg>
                        <input id="dailyPickDate" type="date" :value="date" aria-label="选择日期" @change="pickDate"
                            @click="($event.target as HTMLInputElement).showPicker?.()">
                    </label>
                    <button class="daily-nav-btn" id="dailyNext" title="后一天" @click="openDay(shift(date, 1))">›</button>
                    <span v-if="date === today()" class="today-badge">今天</span>
                </div>
                <div class="daily-overview-title">总览</div>
                <div class="daily-header-right">
                    <span id="dailySaveHint" class="daily-save-hint" :class="{ visible: hint }" role="status">{{ hint }}</span>
                    <button v-if="date !== today()" id="dailyToday" class="daily-btn" @click="openDay(today())">今天</button>
                    <button id="dailyOverviewBtn" class="daily-btn" :class="{ active: overview }" @click="toggleOverview">{{ overview ? '返回单日' : '总览' }}</button>
                </div>
            </div>
            <div class="daily-body">
                <DailyOverview v-if="overview" v-model:range="range" v-model:show-empty="showEmpty" @open="openDay" />
                <div v-else-if="loading" class="daily-ov-empty">加载中…</div>
                <div v-else-if="loadError" class="save-warning" role="alert">
                    {{ loadError }} <button @click="openDay(date)">重新加载</button>
                </div>
                <template v-else>
                    <div v-if="conflict" class="save-warning" role="alert">
                        两端修改了同一栏。下方是本机草稿，另一端的内容为：
                        <pre>{{ otherChanges.join('\n') }}</pre>
                        <button @click="resolve(false)">用另一端</button>
                        <button @click="resolve(true)">保留本机修改</button>
                    </div>
                    <div v-else-if="save.error.value" class="save-warning" role="alert">
                        未保存：{{ save.error.value }} <button @click="save.flush">重试</button>
                    </div>
                    <div id="dailySections" class="daily-sections" :class="{ 'is-empty': !itemCount(sections) }">
                        <DailySection v-for="(section, i) in sections" :key="section.key" v-model="sections[i]" @changed="save.changed" />
                    </div>
                </template>
            </div>
        </main>
    </Workspace>
</template>
