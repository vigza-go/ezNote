import { onBeforeUnmount, ref } from 'vue'
import { messageOf } from './api'

// 一个组件实例只负责一篇笔记或一天日报。切换时等待最后一次修改，而不是最后一次请求。
export function useAutosave(write: () => Promise<void>, delay: number) {
    const dirty = ref(false)
    const saving = ref(false)
    const error = ref('')
    const saved = ref(false)
    let timer: number | undefined
    let revision = 0
    let pending: Promise<boolean> | undefined

    function changed() {
        revision++
        dirty.value = true
        saved.value = false
        error.value = ''
        clearTimeout(timer)
        timer = window.setTimeout(flush, delay)
    }

    async function drain() {
        saving.value = true
        error.value = ''
        try {
            while (dirty.value) {
                const writing = revision
                await write()
                if (writing === revision) dirty.value = false
            }
            saved.value = true
            clearTimeout(timer)
            timer = window.setTimeout(() => { saved.value = false }, 1500)
            return true
        } catch (e) {
            error.value = messageOf(e)
            return false
        } finally {
            saving.value = false
            pending = undefined
        }
    }

    function flush() {
        if (pending) return pending
        if (!dirty.value) return Promise.resolve(true)
        clearTimeout(timer)
        pending = drain()
        return pending
    }

    function reset() {
        clearTimeout(timer)
        dirty.value = false
        saved.value = false
        error.value = ''
    }

    function saveOnHide() {
        if (document.hidden) void flush()
    }

    function warnOnUnload(event: BeforeUnloadEvent) {
        if (!dirty.value) return
        void flush()
        event.preventDefault()
        event.returnValue = true
    }

    document.addEventListener('visibilitychange', saveOnHide)
    window.addEventListener('beforeunload', warnOnUnload)
    onBeforeUnmount(() => {
        clearTimeout(timer)
        document.removeEventListener('visibilitychange', saveOnHide)
        window.removeEventListener('beforeunload', warnOnUnload)
    })

    return { dirty, saving, saved, error, changed, flush, reset }
}
