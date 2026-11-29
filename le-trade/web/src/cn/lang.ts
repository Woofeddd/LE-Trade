// Which language the UI shows. Kept in localStorage so it survives a reload, and exported as a ref so
// the Vue components that draw their own bilingual lines (ItemPopup) can follow a change immediately.
//
//   cn  the Chinese layer: 搜索物品[SEARCH LISTED ITEMS], +30 力量 / +30 TO STRENGTH
//   en  the original page, exactly as LE.trade ships it (nothing is translated at all)
import { ref } from 'vue'

export type Lang = 'cn' | 'en'

const KEY = 'le-trade-lang'

/** The button shows the language you would switch to. */
export const OTHER: Record<Lang, Lang> = { cn: 'en', en: 'cn' }
export const LABEL: Record<Lang, string> = { cn: '中文', en: 'EN' }
export const TITLE: Record<Lang, string> = {
  cn: '切换到英文原版界面',
  en: '切换到中文界面',
}

function read(): Lang {
  // ?lang=en is handy for a link you want to open in English, and it is remembered afterwards
  try {
    const q = new URLSearchParams(location.search).get('lang')
    if (q === 'en' || q === 'cn') {
      localStorage.setItem(KEY, q)
      return q
    }
  } catch {
    /* no URL, no storage */
  }
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'en' || saved === 'cn') return saved
  } catch {
    /* private mode */
  }
  // Nobody has chosen yet, so follow the browser: a Chinese browser gets Chinese, everyone else keeps
  // the page they already know.
  try {
    const tag = (navigator.languages && navigator.languages[0]) || navigator.language || 'en'
    if (/^zh\b/i.test(tag)) return 'cn'
  } catch {
    /* no navigator */
  }
  return 'en'
}

export const lang = ref<Lang>(read())

/** Applies a language and reloads: the page is rebuilt from the server's JSON, so a reload is the honest way. */
export function setLang(v: Lang): void {
  try {
    localStorage.setItem(KEY, v)
  } catch {
    /* private mode */
  }
  lang.value = v
  location.reload()
}

/** The language as it stood when this page started; the API layer translates (or not) with it. */
export const startLang: Lang = lang.value
