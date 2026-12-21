import { createApp } from 'vue'
import '../shared/theme.css'
import { mountI18n } from '../i18n'
import PriceLabApp from './PriceLabApp.vue'

void mountI18n(() => { createApp(PriceLabApp).mount('#app') })
