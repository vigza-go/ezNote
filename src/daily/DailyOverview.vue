<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, messageOf } from '../api'
import { label, shift, today, weekday, weekdayLabel } from '../dates'
import type { Report } from './report'

defineEmits<{ open: [date: string] }>()
const range = defineModel<number>('range', { required: true })
const showEmpty = defineModel<boolean>('showEmpty', { required: true })
const to = today()
const reports = ref<Report[]>([])
const loading = ref(false)
const error = ref('')

watch(range, async (days, _, onCleanup) => {
    const request = new AbortController()
    onCleanup(() => request.abort())
    loading.value = true
    error.value = ''
    try {
        reports.value = await api<Report[]>(`/daily?to=${to}&days=${days}`, { signal: request.signal })
    } catch (e) {
        if (!request.signal.aborted) error.value = messageOf(e)
    } finally {
        if (!request.signal.aborted) loading.value = false
    }
}, { immediate: true })

const columns = computed(() => {
    const names = new Map([['done', '今日完成'], ['plan', '明日计划'], ['issue', '问题与思考']])
    for (const day of reports.value) {
        for (const section of day.sections) {
            if (!names.has(section.key)) names.set(section.key, section.title)
        }
    }
    return Array.from(names, ([key, title]) => ({ key, title }))
})

const rows = computed(() => {
    const byDate = new Map(reports.value.map(day => [day.date, day]))
    return Array.from({ length: range.value }, (_, i) => shift(to, -i))
        .filter(date => showEmpty.value || byDate.has(date))
        .map(date => {
            const day = byDate.get(date)
            const cells = columns.value.map(col => day?.sections.find(s => s.key === col.key))
            return { date, cells, hasData: !!day }
        })
})
</script>

<template>
    <div id="dailyOverview" class="daily-overview">
        <div class="daily-range">
            <button v-for="n in [7, 14, 30]" :key="n" :data-days="n" class="daily-range-btn"
                :class="{ active: range === n }" @click="range = n">最近 {{ n }} 天</button>
            <label class="daily-empty-toggle">
                <input v-model="showEmpty" type="checkbox" id="dailyShowEmpty"> 显示空白日期
            </label>
        </div>
        <div class="daily-table-wrap">
            <table class="daily-table">
                <thead id="dailyOverviewHead">
                    <tr>
                        <th class="col-date">日期</th>
                        <th v-for="col in columns" :key="col.key">{{ col.title }}</th>
                    </tr>
                </thead>
                <tbody id="dailyOverviewBody">
                    <tr v-if="loading || error || !rows.length">
                        <td class="daily-ov-empty" :colspan="columns.length + 1">
                            {{ loading ? '加载中…' : error || '这段时间还没有记录' }}
                        </td>
                    </tr>
                    <tr v-for="row in rows" v-else :key="row.date" :data-date="row.date" :class="row.hasData ? 'has-data' : 'no-data'"
                        tabindex="0" @click="$emit('open', row.date)" @keydown.enter="$emit('open', row.date)">
                        <td class="col-date">
                            <div class="ov-date">{{ label(row.date) }}</div>
                            <div class="ov-weekday-row">
                                <span class="ov-weekday" :class="'wd-' + weekday(row.date)">{{ weekdayLabel(row.date) }}</span>
                            </div>
                        </td>
                        <td v-for="(cell, i) in row.cells" :key="columns[i].key">
                            <div v-if="cell?.type === 'text' && cell.text.trim()" class="ov-text-block">
                                {{ cell.text.length > 80 ? cell.text.slice(0, 80) + '…' : cell.text }}
                            </div>
                            <template v-else-if="cell?.type === 'list' && cell.items.length">
                                <div v-for="(item, j) in cell.items.slice(0, 4)" :key="j" class="ov-item" :class="{ checked: item.checked }">
                                    <span class="ov-mark">{{ item.checked ? '✓' : '·' }}</span>
                                    <span class="ov-text">{{ item.text }}</span>
                                </div>
                                <div v-if="cell.items.length > 4" class="ov-more">还有 {{ cell.items.length - 4 }} 条</div>
                            </template>
                            <span v-else class="cell-empty">—</span>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
