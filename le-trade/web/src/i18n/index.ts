// The i18n layer of the LE.trade web UI: ./lang.ts (which language), ./pack.ts (one language's data, e.g. ./zh.ts),
// ./data.ts (names, mods, text), ./server.ts (the JSON from the server) and ./runtime.ts (the DOM).
import { nextTick } from 'vue'
import { startLang, type Lang } from './lang'
import { setPack, type Pack } from './pack'
import { startTranslator } from './runtime'

const PACKS: Record<Exclude<Lang, 'en'>, () => Promise<{ default: Pack }>> = {
  cn: () => import('./zh'),
  ru: () => import('./ru'),
}

/** Mounts the page: English at once; another language after its data has loaded, then the DOM follows it. */
export async function mountI18n(mount: () => void): Promise<void> {
  document.documentElement.dataset.lang = startLang
  if (startLang === 'en') { mount(); return }
  try { setPack((await PACKS[startLang]()).default) }
  catch (e) { console.error('language data did not load, showing English', e); mount(); return }
  mount()
  void nextTick(() => startTranslator())
}
