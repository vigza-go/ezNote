<script setup lang="ts">
import { ref } from 'vue'
import type { NotePage } from '../shared/model'
import { api, ApiError, listNotes, messageOf, tokenKey } from './api'

const emit = defineEmits<{ ready: [notes: NotePage] }>()
const username = ref('')
const password = ref('')
const message = ref('')
const busy = ref(false)
// 有凭据时先恢复会话。慢请求、断网和登录失效是三种不同的状态。
const restoring = ref(!!localStorage.getItem(tokenKey))

async function enter(login: boolean) {
    if (busy.value) return
    busy.value = true
    message.value = ''
    try {
        if (login) {
            const { token } = await api<{ token: string }>('/login', {
                method: 'POST',
                body: JSON.stringify({ username: username.value, password: password.value }),
            })
            if (!token) throw new ApiError('服务端未配置登录令牌', 401)
            localStorage.setItem(tokenKey, token)
            restoring.value = true
        }
        emit('ready', await listNotes())
    } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
            localStorage.removeItem(tokenKey)
            restoring.value = false
        }
        message.value = messageOf(error)
    } finally {
        busy.value = false
    }
}

if (restoring.value) void enter(false)
</script>

<template>
    <div v-if="restoring" class="session-restore" role="status">
        <span v-if="busy" class="session-pending">正在打开笔记…</span>
        <template v-else>
            <p>{{ message }}</p>
            <button type="button" class="btn btn-primary" @click="enter(false)">重新加载</button>
        </template>
    </div>
    <div v-else class="login-screen" id="loginScreen">
        <div class="login-box">
            <div class="login-title">轻记</div>
            <div class="login-subtitle">请先登录再使用笔记</div>
            <form class="login-form" id="loginForm" @submit.prevent="enter(true)">
                <input id="loginUsername" v-model="username" class="login-input" placeholder="用户名" autocomplete="username" required>
                <input id="loginPassword" v-model="password" type="password" class="login-input" placeholder="密码" autocomplete="current-password" required>
                <button class="login-btn" :disabled="busy">{{ busy ? '正在登录…' : '登录' }}</button>
                <div v-if="message" id="loginError" class="login-error" role="alert">{{ message }}</div>
            </form>
        </div>
    </div>
</template>
