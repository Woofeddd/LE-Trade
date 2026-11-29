import { createApp } from 'vue'
import '../shared/theme.css'
import WealthApp from './WealthApp.vue'
import { mountChinese } from '../cn'

createApp(WealthApp).mount('#app')
mountChinese()
