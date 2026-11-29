// Chinese layer for the LE.trade web UI: see ./zh.ts (dictionary), ./data.ts (names, mods, text),
// ./server.ts (the JSON from the server), ./runtime.ts (the DOM) and ./lang.ts (which language).
import { startTranslator } from './runtime'
import { lang, startLang } from './lang'
import { nextTick } from 'vue'

/** Call after mount('#app'): translates what is on screen, then follows Vue's updates. */
export function mountChinese(): void {
  document.documentElement.dataset.cnmode = startLang
  if (lang.value === 'en') return
  void nextTick(() => startTranslator())
}
