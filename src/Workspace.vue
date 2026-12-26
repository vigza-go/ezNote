<script lang="ts">
export type View = 'notes' | 'daily' | 'diary'
</script>

<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ view: View; editing?: boolean }>()
defineEmits<{ switchView: [view: View] }>()
const sections = {
    notes: {
        label: '笔记', id: 'viewNotesBtn',
        icon: 'M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M17.5 3.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z',
    },
    daily: {
        label: '日报', id: 'viewDailyBtn',
        icon: 'M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2 M9 3h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M8.5 14l2.5 2.5 5-5',
    },
    diary: {
        label: '日记', id: 'viewDiaryBtn',
        icon: 'M5 19.5A2.5 2.5 0 0 1 7.5 17H20V3H7.5A2.5 2.5 0 0 0 5 5.5V19a2 2 0 0 0 2 2h13 M19 17v4 M11 3v8l2.5-1.8L16 11V3',
    },
}

const dark = ref(document.documentElement.dataset.theme === 'dark')
function toggleDark() {
    dark.value = !dark.value
    document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
    localStorage.setItem('eznote-dark', String(dark.value))
}
</script>

<template>
    <div id="app" class="app" :class="{ 'editor-active': editing, 'daily-mode': view === 'daily', 'diary-mode': view === 'diary' }">
        <nav class="main-nav" aria-label="主导航">
            <img class="app-mark" src="/favicon.svg" alt="轻记" width="32" height="32">
            <button v-for="(section, name) in sections" :key="name" :id="section.id"
                :aria-current="view === name ? 'page' : undefined" @click="view !== name && $emit('switchView', name)">
                <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true" fill="none"
                    stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                    <path :d="section.icon" />
                </svg>
                {{ section.label }}
            </button>
        </nav>
        <aside class="sidebar">
            <header class="sidebar-header">
                <h1>{{ sections[view].label }}</h1>
                <button class="dark-toggle" id="darkToggle" :title="dark ? '切换浅色模式' : '切换暗色模式'" @click="toggleDark">
                    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none"
                        stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                        <template v-if="dark">
                            <circle cx="12" cy="12" r="4" />
                            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
                        </template>
                        <path v-else d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z" />
                    </svg>
                </button>
                <slot name="action" />
            </header>
            <slot name="sidebar" />
        </aside>
        <slot />
    </div>
</template>
