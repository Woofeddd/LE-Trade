import { createApp } from 'vue'
import '../shared/theme.css'
import TradeApp from './TradeApp.vue'
import { mountChinese } from '../cn'

createApp(TradeApp).mount('#app')
mountChinese()
