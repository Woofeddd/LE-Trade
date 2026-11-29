import { createApp } from 'vue'
import '../shared/theme.css'
import InventoryApp from './InventoryApp.vue'
import { mountChinese } from '../cn'

createApp(InventoryApp).mount('#app')
mountChinese()
