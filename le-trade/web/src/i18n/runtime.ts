// Keeps the page translated: every text node, tooltip and input hint is rewritten once, and re-checked
// when Vue adds or changes one. Nothing in the Vue sources is touched.
//
// Two shapes, as the Chinese client shows them:
//   UI labels   -> 搜索物品[SEARCH LISTED ITEMS]   (inline, in the same text node)
//   mod lines   -> +45 敏捷 / +45 TO DEXTERITY      (the English under the Chinese, via CSS ::after)
import { tParts } from './data'
import { startLang } from './lang'
import { pack } from './pack'

const SHOW_ZH = startLang !== 'en'

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA'])
// Our own English under a Chinese line, and anything marked by hand, is already final.
const SKIP_SELECTOR = '.cn-en-en, [data-cn-skip]'
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt']
const EN_ATTR = 'data-cn-en'

const STYLE = `
[${EN_ATTR}]::after {
  content: attr(${EN_ATTR});
  display: block;
  font-size: 0.82em;
  line-height: 1.25;
  opacity: 0.62;
  letter-spacing: 0.02em;
}
`

let observer: MutationObserver | null = null
let started = false

const skip = (el: Element | null): boolean =>
  !el || SKIP_TAGS.has(el.tagName) || el.matches(SKIP_SELECTOR)

/** 中文[ENGLISH], with no space before the bracket and no trailing colon inside it. */
function inline(zh: string, en: string): string {
  const core = zh.replace(/\s+$/, '')
  const gap = zh.slice(core.length)
  return `${core}[${en.toUpperCase().replace(/[:\s]+$/, '')}]${gap}`
}

function fixText(node: Text) {
  const parent = node.parentElement
  if (skip(parent)) return
  const before = node.nodeValue
  if (!before) return
  const p = tParts(before)
  if (!p) return
  if (!SHOW_ZH) {
    // English only: the server already sent it, so nothing to undo here
    return
  }
  const block = p.en !== null && p.block
  const after = p.en === null || block ? p.zh : inline(p.zh, p.en)
  if (after !== before) node.nodeValue = after
  // only the lines that really became Chinese get the English underneath
  if (p.en === null || !block || p.zh === before) return
  const en = p.en.toUpperCase().replace(/[:\s]+$/, '')
  if (parent!.getAttribute(EN_ATTR) !== en) parent!.setAttribute(EN_ATTR, en)
}

function fixAttrs(el: Element) {
  if (skip(el) || !SHOW_ZH) return
  for (const a of ATTRS) {
    const v = el.getAttribute(a)
    if (!v) continue
    const p = tParts(v)
    if (!p) continue
    const after = p.zh === v ? v : p.en && !p.block ? inline(p.zh, p.en) : p.zh
    if (after !== v) el.setAttribute(a, after)
  }
}

/** Walks a subtree once and translates everything in it. */
export function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    fixText(root as Text)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
  const el = root as Element
  if (el.nodeType === Node.ELEMENT_NODE) {
    if (skip(el)) return
    fixAttrs(el)
  }
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(n: Node) {
      if (n.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
      const e = n as Element
      return SKIP_TAGS.has(e.tagName) || e.matches(SKIP_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    },
  })
  let n = tw.nextNode()
  while (n) {
    if (n.nodeType === Node.TEXT_NODE) fixText(n as Text)
    else fixAttrs(n as Element)
    n = tw.nextNode()
  }
}

/** Runs after every page has mounted: translates the DOM and then follows Vue's changes. */
export function startTranslator(): void {
  if (started) return
  started = true
  const boot = () => {
    document.documentElement.lang = pack()?.htmlLang ?? 'en'
    const style = document.createElement('style')
    style.textContent = STYLE
    document.head.appendChild(style)
    walk(document.body)
    observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.type === 'characterData') {
          if (r.target.nodeType === Node.TEXT_NODE) fixText(r.target as Text)
        } else if (r.type === 'attributes') {
          if (r.target.nodeType === Node.ELEMENT_NODE) fixAttrs(r.target as Element)
        } else {
          for (const n of Array.from(r.addedNodes)) walk(n)
        }
      }
    })
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS,
    })
  }
  if (document.body) boot()
  else document.addEventListener('DOMContentLoaded', boot)
}
