import { createApp } from 'vue'
import '../shared/theme.css'
import { mountI18n } from '../i18n'
import OverlayApp from './OverlayApp.vue'

void mountI18n(() => { createApp(OverlayApp).mount('#app') })
