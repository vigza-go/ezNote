import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type { NotePage, NoteSummary } from '../../shared/model'
import { listNotes, messageOf } from '../api'

export function useNotes() {
    const notes = ref<NotePage>()
    const selected = ref<NoteSummary>()
    const query = ref('')
    const keyword = computed(() => query.value.trim())
    const results = ref<NotePage>()
    const current = computed(() => keyword.value ? results.value : notes.value)
    const hidden = reactive(new Set<string>())
    const rows = computed(() => current.value?.items.filter(n => !hidden.has(n.id)) || [])
    const more = computed(() => !!current.value?.next)
    const loading = ref(false)
    const error = ref('')
    let request: AbortController | undefined

    async function load() {
        const page = current.value
        if (request || (page && !page.next)) return
        const controller = request = new AbortController()
        loading.value = true
        error.value = ''
        try {
            const data = await listNotes(keyword.value, page?.next, controller.signal)
            if (controller.signal.aborted) return
            if (!page) results.value = data
            else {
                const seen = new Set(page.items.map(note => note.id))
                page.items.push(...data.items.filter(note => !seen.has(note.id)))
                page.next = data.next
            }
        } catch (e) {
            if (!controller.signal.aborted) error.value = messageOf(e)
        } finally {
            if (controller === request) {
                request = undefined
                loading.value = false
            }
        }
    }

    // 搜索结果和普通列表分开翻页。清空搜索可直接回到原列表，迟到的请求不能覆盖它。
    watch(keyword, (value, _, onCleanup) => {
        request?.abort()
        request = undefined
        results.value = undefined
        error.value = ''
        loading.value = !!value
        if (!value) return
        const timer = window.setTimeout(load, 220)
        onCleanup(() => clearTimeout(timer))
    }, { flush: 'sync' })
    onBeforeUnmount(() => request?.abort())

    function forget(id: string) {
        // 只在服务端确认删除后移除摘要；已经发出的分页请求返回时也不要让它重现。
        for (const page of [notes.value, results.value]) {
            if (page) page.items = page.items.filter(n => n.id !== id)
        }
        if (!request) hidden.delete(id)
    }

    function updateNote(id: string, patch: Partial<NoteSummary>) {
        if (selected.value?.id === id) Object.assign(selected.value, patch)
        for (const page of [notes.value, results.value]) {
            const item = page?.items.find(note => note.id === id)
            if (item) Object.assign(item, patch)
        }
    }

    return { notes, selected, query, rows, more, loading, error, hidden, load, forget, updateNote }
}
