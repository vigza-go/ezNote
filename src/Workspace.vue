<script lang="ts">
export type View = 'notes' | 'daily' | 'diary'
</script>

<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ view: View; editing?: boolean }>()
defineEmits<{ switchView: [view: View] }>()
const tabs = [
    { name: 'notes', label: '笔记', id: 'viewNotesBtn' },
    { name: 'daily', label: '日报', id: 'viewDailyBtn' },
    { name: 'diary', label: '日记', id: 'viewDiaryBtn' },
] as const

const dark = ref(document.documentElement.dataset.theme === 'dark')
function toggleDark() {
    dark.value = !dark.value
    document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
    localStorage.setItem('eznote-dark', String(dark.value))
}
</script>

<template>
    <div id="app" class="app" :class="{ 'editor-active': editing, 'daily-mode': view === 'daily', 'diary-mode': view === 'diary' }">
        <aside class="sidebar">
            <div class="sidebar-header">
                <h1 class="app-title">轻记</h1>
                <button class="dark-toggle" id="darkToggle" title="切换暗色模式" @click="toggleDark">{{ dark ? '☀️' : '🌙' }}</button>
            </div>
            <div class="view-switch">
                <button v-for="tab in tabs" :key="tab.name" :id="tab.id" class="view-switch-btn"
                    :class="{ active: view === tab.name }" :aria-pressed="view === tab.name"
                    @click="view !== tab.name && $emit('switchView', tab.name)">{{ tab.label }}</button>
            </div>
            <slot name="sidebar" />
        </aside>
        <slot />
    </div>
</template>
