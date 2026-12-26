<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ daily?: boolean; editing?: boolean }>()
defineEmits<{ switchView: [] }>()

const dark = ref(document.documentElement.dataset.theme === 'dark')
function toggleDark() {
    dark.value = !dark.value
    document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
    localStorage.setItem('eznote-dark', String(dark.value))
}
</script>

<template>
    <div id="app" class="app" :class="{ 'editor-active': editing, 'daily-mode': daily }">
        <aside class="sidebar">
            <div class="sidebar-header">
                <h1 class="app-title">轻记</h1>
                <button class="dark-toggle" id="darkToggle" title="切换暗色模式" @click="toggleDark">{{ dark ? '☀️' : '🌙' }}</button>
            </div>
            <div class="view-switch">
                <button id="viewNotesBtn" class="view-switch-btn" :class="{ active: !daily }" @click="daily && $emit('switchView')">笔记</button>
                <button id="viewDailyBtn" class="view-switch-btn" :class="{ active: daily }" @click="!daily && $emit('switchView')">日报</button>
            </div>
            <slot name="sidebar" />
        </aside>
        <slot />
    </div>
</template>
