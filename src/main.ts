import { createApp } from 'vue'
import App from './App.vue'
import { setupPWA } from './pwa'
import './style.css'

void setupPWA()
createApp(App).mount('#app')
