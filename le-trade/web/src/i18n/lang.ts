// Which language the UI shows. Kept in localStorage so it survives a reload; `?lang=cn` (or en) in the address
// also sets it. Without a choice the browser's language decides, English for everyone else.
//
//   en  the original page, exactly as LE.trade ships it (nothing is translated at all)
//   cn  搜索物品[SEARCH LISTED ITEMS], +30 力量 / +30 TO STRENGTH (the Chinese layer, ./zh.ts)
//   ru  Поиск предметов, +30 к силе (./ru.ts)
import { ref } from 'vue'

export type Lang = 'en' | 'cn' | 'ru'

/** The languages the picker offers, each named in its own language; `browser` matches navigator.language. */
export const LANGS: { id: Lang; label: string; browser?: RegExp }[] = [
  { id: 'en', label: 'English' },
  { id: 'cn', label: '中文', browser: /^zh\b/i },
  { id: 'ru', label: 'Русский', browser: /^ru\b/i },
]

const KEY = 'le-trade-lang'
const isLang = (v: unknown): v is Lang => LANGS.some(l => l.id === v)

function read(): Lang {
  try {
    const q = new URLSearchParams(location.search).get('lang')
    if (isLang(q)) {
      localStorage.setItem(KEY, q)
      return q
    }
  } catch { /* no URL, no storage */ }
  try {
    const saved = localStorage.getItem(KEY)
    if (isLang(saved)) return saved
  } catch { /* private mode */ }
  try {
    const tag = navigator.languages?.[0] || navigator.language || 'en'
    const hit = LANGS.find(l => l.browser?.test(tag))
    if (hit) return hit.id
  } catch { /* no navigator */ }
  return 'en'
}

export const lang = ref<Lang>(read())

/** Applies a language and reloads: the page is rebuilt from the server's JSON, so a reload is the honest way. */
export function setLang(v: Lang): void {
  try { localStorage.setItem(KEY, v) } catch { /* private mode */ }
  lang.value = v
  location.reload()
}

/** The language as it stood when this page started; the API layer translates (or not) with it. */
export const startLang: Lang = lang.value
