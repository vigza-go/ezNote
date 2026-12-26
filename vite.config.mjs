import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => {
    const { PORT = '3000' } = loadEnv(mode, process.cwd(), 'PORT')
    const backend = `http://127.0.0.1:${PORT}`
    return {
        root: 'src',
        plugins: [vue()],
        build: {
            outDir: '../dist',
            emptyOutDir: true,
            assetsDir: 'chunks',
            rollupOptions: {
                output: {
                    manualChunks(id) {
                        if (/\/node_modules\/(yjs|y-websocket|y-protocols|lib0)\//.test(id)) return 'sync'
                    },
                },
            },
        },
        // 仅用于本地热更新。生产环境仍由 Node 同端口提供页面、API 和协同连接。
        server: {
            proxy: {
                '/api/': backend,
                '/images/': backend,
                '^/(?:[a-z0-9]+|diary/[0-9-]+)$': { target: backend, ws: true },
            },
        },
    }
})
