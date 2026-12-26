<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { Section } from './report'

const section = defineModel<Section>({ required: true })
const emit = defineEmits<{ changed: [] }>()
const textarea = ref<HTMLTextAreaElement>()
const box = ref<HTMLElement>()

watch(() => [textarea.value, section.value.type === 'text' && section.value.text], () => {
    const el = textarea.value
    if (!el || section.value.type !== 'text') return
    // 在 Vue 更新文本后重新计算，加载旧日报和输入换行时都能撑开。
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
}, { flush: 'post' })

async function focus(index: number, end = false) {
    await nextTick()
    const input = box.value?.querySelectorAll<HTMLInputElement>('.daily-item-input')[index]
    input?.focus()
    if (end && input) input.setSelectionRange(input.value.length, input.value.length)
}

function add(index: number) {
    if (section.value.type !== 'list') return
    const items = section.value.items
    if (!items[index] || items[index].text.trim()) {
        if (items.length >= 200) return
        items.splice(index, 0, { text: '', checked: false })
    }
    focus(index)
}

function remove(index: number) {
    if (section.value.type !== 'list') return
    const items = section.value.items
    items.splice(index, 1)
    if (!items.length) items.push({ text: '', checked: false })
    emit('changed')
}

function onKey(event: KeyboardEvent, index: number) {
    if (section.value.type !== 'list' || event.isComposing || event.keyCode === 229) return
    const items = section.value.items
    if (event.key === 'Enter') add(index + 1)
    else if (event.key === 'Backspace' && !items[index].text) {
        remove(index)
        focus(Math.max(0, index - 1), true)
    } else if (event.key === 'ArrowUp' && index > 0) focus(index - 1)
    else if (event.key === 'ArrowDown' && index < items.length - 1) focus(index + 1)
    else return
    event.preventDefault()
}

function trimEmpty(event: FocusEvent) {
    if (section.value.type !== 'list' || box.value?.contains(event.relatedTarget as Node | null)) return
    const kept = section.value.items.filter(item => item.text.trim() || item.checked)
    section.value.items = kept.length ? kept : [{ text: '', checked: false }]
}
</script>

<template>
    <section class="daily-section" :data-key="section.key" :data-type="section.type">
        <div class="daily-section-head">
            <input v-model="section.title" class="daily-section-title" maxlength="40" aria-label="栏目标题" @input="emit('changed')">
        </div>
        <textarea v-if="section.type === 'text'" ref="textarea" v-model="section.text" class="daily-textarea"
            placeholder="随便写点…" :aria-label="section.title" @input="emit('changed')" />
        <template v-else>
            <div ref="box" class="daily-items" @focusout="trimEmpty">
                <div v-for="(item, i) in section.items" :key="i" class="daily-item" :class="{ checked: item.checked }" :data-idx="i">
                    <input v-model="item.checked" type="checkbox" class="daily-item-check" aria-label="已完成" @change="emit('changed')">
                    <input v-model="item.text" class="daily-item-input" placeholder="记一条…" :aria-label="section.title"
                        @input="emit('changed')" @keydown="onKey($event, i)">
                    <button class="daily-item-del" title="删除" @click="remove(i)">×</button>
                </div>
            </div>
            <button class="daily-add" :disabled="section.items.length >= 200"
                @click="add(section.items.at(-1)?.text.trim() ? section.items.length : section.items.length - 1)">
                {{ section.items.length >= 200 ? '已达到 200 条上限' : '+ 添加一条' }}
            </button>
        </template>
    </section>
</template>
