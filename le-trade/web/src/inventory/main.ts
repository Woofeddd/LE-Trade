import { createApp } from 'vue'
import '../shared/theme.css'
import { mountI18n } from '../i18n'
import InventoryApp from './InventoryApp.vue'

void mountI18n(() => { createApp(InventoryApp).mount('#app') })
