import { createApp } from 'vue'
import '../shared/theme.css'
import { mountI18n } from '../i18n'
import WealthApp from './WealthApp.vue'

void mountI18n(() => { createApp(WealthApp).mount('#app') })
