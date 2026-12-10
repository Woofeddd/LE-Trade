import { createApp } from 'vue'
import '../shared/theme.css'
import { mountI18n } from '../i18n'
import TradeApp from './TradeApp.vue'

void mountI18n(() => { createApp(TradeApp).mount('#app') })
