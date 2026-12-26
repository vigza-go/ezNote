import { createApp } from 'vue'
import App from './App.vue'
import './styles/editor.css'
import './styles/daily.css'
import './styles/app.css'

document.documentElement.dataset.theme = localStorage.getItem('eznote-dark') === 'true' ? 'dark' : 'light'
createApp(App).mount('#root')
