<script setup lang="ts">
// The price-check overlay (PLAN-OVERLAY.md phase 2): a card at the cursor with LE.trade's Fair Value, the rare's
// archetype, its mods as search filters and the cheapest comparable offers. In the native host the page is a transparent
// full-screen layer; in a plain browser it takes pasted item text (Ctrl+V anywhere).
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../shared/api'
import type { ApiItem } from '../shared/api'
import ItemPopup from '../shared/ItemPopup.vue'
import { hosted, onHostMessage, toHost, type HostMessage } from './host'

interface FilterRow {
  id: string; text: string; value?: number; min?: number; section: string
  tier?: number; tierCount?: number; modName?: string; kind?: string; useful: boolean; utility?: number; selected: boolean
}
interface HistoryPoint { t: number; n: number; avg: number; min: number; max: number }
interface ListingRow { id: string; name: string; baseType: string; price: { amount: number; currency: string }; priceChaos: number; fairValueChaos: number; seller: string; status: string; indexedAt: number }
interface Listings { searchId: string; total: number; rows: ListingRow[] }
interface PriceCheck {
  kind: 'item' | 'gem' | 'currency' | 'map' | 'unknown'
  title: string; fairValueChaos: number | null; rates: { divine: number; mirror: number }; leagueDay: number
  breakdown?: { archetype: string | null; strong: number; strongT1: number; dead: number; path?: string; notInLocalExile?: string[]; formula?: string[] }
  item?: ApiItem; historyKey?: string; filters: FilterRow[]
  query?: { query: { stats?: { type: string; filters: { id: string; value?: { min?: number } }[] }[] } & Record<string, unknown>; sort: Record<string, string> }
  listings?: Listings; warnings: { line: string; label: string; level: string }[]; unmatched: string[]
  approximate: boolean; stack?: { size: number; each: number }; message?: string
  relaxed?: string[]; history?: { label: string; points: HistoryPoint[] }
}

const LEAGUE = 'Allflame'
const isHosted = hosted()
const result = ref<PriceCheck | null>(null)
const error = ref('')
const busy = ref(false)
const pinned = ref(false)
const showItem = ref(false)
/** Hosted: the card's highest (the monitor's height, from the host). */
const maxHeight = ref<number | null>(null)
const card = ref<HTMLElement | null>(null)
const listings = ref<Listings | null>(null)
let searchSeq = 0

// ---- prices ----
function money(chaos: number | null | undefined): string {
  if (chaos == null) return '-'
  const r = result.value?.rates
  if (r && chaos >= r.mirror * 0.95) return `${(chaos / r.mirror).toFixed(chaos >= r.mirror * 10 ? 0 : 1)} mirror`
  if (r && chaos >= r.divine) return `${(chaos / r.divine).toFixed(chaos >= r.divine * 10 ? 0 : 1)} div`
  return `${chaos >= 10 ? Math.round(chaos) : Math.round(chaos * 10) / 10} c`
}
const listedPrice = (l: ListingRow) => `${Math.round(l.price.amount * 10) / 10} ${l.price.currency === 'divine' ? 'div' : l.price.currency === 'chaos' ? 'c' : l.price.currency}`
const ago = (t: number) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }
const RARITY = ['normal', 'magic', 'rare', 'unique', 'gem', 'currency']
const rarityClass = computed(() => `r-${result.value?.item ? RARITY[result.value.item.frameType] ?? 'normal' : result.value?.kind === 'currency' ? 'currency' : 'normal'}`)
const cheapest = computed(() => listings.value?.rows[0]?.priceChaos ?? null)
/** The trend line: hourly average prices of the item's history key, as an SVG path in a 120 x 28 box. */
const trend = computed(() => {
  const pts = result.value?.history?.points ?? []
  if (pts.length < 2) return null
  const W = 120, H = 28, t0 = pts[0].t, t1 = pts[pts.length - 1].t
  const lo = Math.min(...pts.map(p => p.avg)), hi = Math.max(...pts.map(p => p.avg))
  const x = (t: number) => (t1 > t0 ? (t - t0) / (t1 - t0) : 0) * W
  const y = (v: number) => (hi > lo ? H - 2 - ((v - lo) / (hi - lo)) * (H - 4) : H / 2)
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.avg).toFixed(1)}`).join(' ')
  const first = pts[0].avg, last = pts[pts.length - 1].avg
  const change = first > 0 ? Math.round((last / first - 1) * 100) : 0
  return { d, W, H, last, change, days: Math.max(1, Math.round((t1 - t0) / 86_400_000)), label: result.value!.history!.label }
})
const tierLabel = (f: FilterRow) => (f.tier ? `T${f.tier}` : f.section === 'pseudo' ? 'Σ' : f.section === 'implicit' ? 'imp' : f.section === 'enchant' ? 'ench' : '')

// ---- checking an item ----
async function check(rawText: string) {
  if (!rawText.trim()) return
  busy.value = true; error.value = ''; showItem.value = false
  try {
    const r = await api<PriceCheck>('POST', '/api/le/price-check', { rawText })
    result.value = r
    listings.value = r.listings ?? null
  } catch (e) {
    result.value = null
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

/** Hosted: the host's window is exactly as big as the card, so the game around it stays clickable. The page tells every
 *  size change; no card (closed, nothing to show) is size 0 and the host hides its window. */
let observer: ResizeObserver | null = null
function reportSize() {
  if (!isHosted) return
  const el = card.value
  const r = el?.getBoundingClientRect()
  toHost({ type: 'size', w: r ? Math.ceil(r.width) : 0, h: r ? Math.ceil(r.height) : 0 })
}
watch(card, (el, old) => {
  if (old) observer?.unobserve(old)
  if (el) observer?.observe(el)
  reportSize()
})

// Filter changes: search again (debounced), newest answer wins.
let timer: ReturnType<typeof setTimeout> | undefined
function refilter() {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    const r = result.value
    if (!r?.query) return
    const query = JSON.parse(JSON.stringify(r.query)) as NonNullable<PriceCheck['query']>
    query.query.stats = [{ type: 'and', filters: r.filters.filter(f => f.selected).map(f => ({ id: f.id, value: f.min != null && !Number.isNaN(f.min) ? { min: f.min } : {} })) }]
    const seq = ++searchSeq
    try {
      const l = await api<Listings>('POST', '/api/le/price-check/listings', { query })
      if (seq === searchSeq) { listings.value = l; r.query = query }
    } catch (e) { error.value = (e as Error).message }
  }, 180)
}

function openOnSite() {
  const id = listings.value?.searchId
  const url = `${location.origin}/trade/search/${LEAGUE}${id ? `/${id}` : ''}`
  if (!toHost({ type: 'open-url', url })) window.open(url, '_blank')
}

function close() {
  pinned.value = false
  result.value = null; error.value = ''
  toHost({ type: 'close' })
}
function togglePin() { pinned.value = !pinned.value; toHost({ type: 'set-interactive', value: pinned.value }) }
// Hosted: the host closes the card when the mouse leaves it or moves away from where Ctrl+D was pressed (the page only
// sees the mouse over the card itself).

function onKey(e: KeyboardEvent) { if (e.key === 'Escape') close() }
function onPaste(e: ClipboardEvent) {
  const t = e.clipboardData?.getData('text/plain') ?? ''
  if (/^(Item Class: |Rarity: )/.test(t.trimStart())) { e.preventDefault(); void check(t) }
}
const pasted = ref('')

onMounted(() => {
  onHostMessage((m: HostMessage) => {
    if (m.type === 'item-text') {
      pinned.value = !!m.pinned
      if (m.maxHeight) maxHeight.value = m.maxHeight
      void check(m.rawText)
    }
    else if (m.type === 'pin') pinned.value = m.pinned
    else if (m.type === 'hidden') { pinned.value = false; result.value = null; error.value = '' }
  })
  window.addEventListener('keydown', onKey)
  window.addEventListener('paste', onPaste)
  if (isHosted) observer = new ResizeObserver(reportSize)
})
onUnmounted(() => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); observer?.disconnect() })
</script>

<template>
  <div :class="['overlay', { hosted: isHosted }]">
    <div v-if="!isHosted && !result" class="paste">
      <div class="paste-title">LE.trade Price Check</div>
      <p>Copy an item in the game (<b>Ctrl+Alt+C</b> gives mod names and tiers, <b>Ctrl+C</b> works too), then press <b>Ctrl+V</b> here.</p>
      <textarea v-model="pasted" class="field" rows="8" placeholder="Item Class: Boots&#10;Rarity: Rare&#10;..." />
      <button class="btn btn-blue" :disabled="busy" @click="check(pasted)">Check price</button>
      <div v-if="error" class="err">{{ error }}</div>
    </div>

    <div v-if="result || (isHosted && (busy || error))" ref="card" class="card"
      :style="isHosted && maxHeight ? { maxHeight: maxHeight + 'px' } : {}">
      <div class="head">
        <div :class="['title', rarityClass]">{{ result?.title ?? (busy ? 'Checking ...' : 'Price Check') }}</div>
        <button class="icon-btn" :class="{ on: pinned }" title="Keep open (Ctrl+Alt+D)" @click="togglePin">&#x1F4CC;&#xFE0E;</button>
        <button class="icon-btn" title="Close (Esc)" @click="close">&#x2715;</button>
      </div>
      <div v-if="error" class="err">{{ error }}</div>

      <template v-if="result">
        <div v-if="result.kind !== 'map' || result.fairValueChaos != null" class="price">
          <div class="fair">
            <span class="label">LE.trade Fair Value</span>
            <span class="value">{{ money(result.fairValueChaos) }}</span>
            <span v-if="result.fairValueChaos != null && result.fairValueChaos >= (result.rates.divine || 1)" class="chaos">{{ Math.round(result.fairValueChaos) }} c</span>
          </div>
          <div v-if="result.stack" class="sub">{{ result.stack.size }} x {{ money(result.stack.each) }} (Faustus, day {{ result.leagueDay.toFixed(1) }})</div>
          <div v-else-if="listings" class="sub">Cheapest listed: <b>{{ money(cheapest) }}</b> &middot; {{ listings.total }} on the market</div>
          <div v-if="result.message && result.kind !== 'map'" class="sub dim">{{ result.message }}</div>
        </div>

        <div v-if="trend" class="trend" :title="`${trend.label}: average sale price per hour, last ${trend.days} day(s)`">
          <svg :viewBox="`0 0 ${trend.W} ${trend.H}`" :width="trend.W" :height="trend.H" aria-hidden="true">
            <path :d="trend.d" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
          </svg>
          <span class="trend-text">{{ trend.label }}: {{ money(trend.last) }}
            <b :class="trend.change > 0 ? 'up' : trend.change < 0 ? 'down' : ''">{{ trend.change > 0 ? '+' : '' }}{{ trend.change }} %</b>
            <span class="dim">{{ trend.days }}d</span></span>
        </div>

        <div v-if="result.breakdown" class="breakdown">
          <span class="arch">{{ result.breakdown.archetype ?? 'no archetype' }}</span>
          <span>{{ result.breakdown.strong }} strong<template v-if="result.breakdown.strongT1"> ({{ result.breakdown.strongT1 }} T1)</template></span>
          <span v-if="result.breakdown.dead" class="dead">{{ result.breakdown.dead }} dead</span>
          <span v-if="result.approximate" class="approx" title="Plain Ctrl+C: summed lines, prefix and suffix not told apart. Ctrl+Alt+C is exact.">approx.</span>
        </div>
        <div v-if="result.breakdown?.path" class="craft-path">
          <span class="dim">Cheapest craft:</span> {{ result.breakdown.path }}
          <span v-if="result.breakdown.notInLocalExile?.length" class="not-lx" :title="'Not in LocalExile yet: ' + result.breakdown.notInLocalExile.join(', ')">not craftable in LocalExile yet</span>
        </div>
        <details v-if="result.breakdown?.formula?.length" class="formula">
          <summary>Price formula</summary>
          <div v-for="(l, i) in result.breakdown.formula" :key="i">{{ l }}</div>
        </details>

        <div v-if="result.warnings.length || result.kind === 'map'" class="warnings">
          <div v-for="w in result.warnings" :key="w.line" :class="['warn', w.level]"><b>{{ w.label }}</b> {{ w.line }}</div>
          <div v-if="!result.warnings.length" class="ok">No dangerous map mods.</div>
        </div>

        <div v-if="result.filters.length" class="filters">
          <label v-for="f in result.filters" :key="f.id" :class="['filter', f.section, f.kind, { useful: f.useful }]">
            <input v-model="f.selected" type="checkbox" @change="refilter">
            <span class="tier">{{ tierLabel(f) }}</span>
            <span class="text">{{ f.text }}</span>
            <input v-if="f.min != null" v-model.number="f.min" class="min" type="number" title="minimum" @input="f.selected = true; refilter()">
          </label>
        </div>

        <div v-if="result.relaxed?.length" class="relaxed" title="The default search found no offers; this is what it gave up">
          No offers as copied, so: {{ result.relaxed.join('; ') }}
        </div>

        <div v-if="listings" class="listings">
          <div v-for="l in listings.rows" :key="l.id" class="row">
            <span class="lp">{{ listedPrice(l) }}</span>
            <span class="ln">{{ l.name }}</span>
            <span :class="['ls', l.status]">{{ l.seller }}</span>
            <span class="la">{{ ago(l.indexedAt) }}</span>
          </div>
          <div v-if="!listings.rows.length" class="dim">No comparable offers. Untick filters or lower minimums.</div>
        </div>

        <div v-if="result.unmatched.length" class="unmatched" title="Lines LE.trade could not match to a mod">
          <div v-for="u in result.unmatched" :key="u">? {{ u }}</div>
        </div>

        <div class="actions">
          <button v-if="listings" class="btn btn-small" @click="openOnSite">Open on LE.trade</button>
          <button v-if="result.item" class="btn btn-small" @click="showItem = !showItem">{{ showItem ? 'Hide item' : 'Item' }}</button>
          <span class="day">day {{ result.leagueDay.toFixed(1) }}</span>
        </div>
        <div v-if="showItem && result.item" class="popup"><ItemPopup :item="result.item" /></div>
      </template>
    </div>
  </div>
</template>

<style>
html, body { background: transparent !important; }
html:has(.overlay.hosted), html:has(.overlay.hosted) body { overflow: hidden; min-height: 0; }
</style>

<style scoped>
.overlay { min-height: 100vh; padding: 24px; display: flex; justify-content: center; align-items: flex-start; gap: 16px; }
.overlay.hosted { min-height: 0; padding: 0; display: block; }
.paste { width: 420px; display: flex; flex-direction: column; gap: 10px; color: var(--text); }
.paste-title { font: 800 22px var(--font-title); color: var(--text-light); }
.paste textarea { height: auto; font: 12px/1.3 monospace; resize: vertical; }

.card {
  width: 440px; max-height: calc(100vh - 16px); overflow: auto; padding: 8px 10px 10px;
  background: rgba(8, 8, 10, 0.95); border: 1px solid #5c4a2c; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.8);
  color: var(--text); font-size: 12px;
}
.hosted .card { position: absolute; left: 0; top: 0; max-height: none; }
.head { display: flex; align-items: center; gap: 4px; }
.title { flex: 1; font: 600 15px var(--font-caps); color: var(--text-light); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title.r-magic { color: var(--c-magic); } .title.r-rare { color: var(--c-rare); } .title.r-unique { color: var(--c-unique); }
.title.r-gem { color: var(--c-gem); } .title.r-currency { color: var(--c-currency); }
.icon-btn { width: 22px; height: 22px; font-size: 13px; }
.icon-btn.on { color: var(--gold); opacity: 1; }

.price { margin: 6px 0; padding: 6px 8px; background: #15120d; border: 1px solid #3b3428; }
.fair { display: flex; align-items: baseline; gap: 8px; }
.fair .label { color: var(--text-dim); font-family: var(--font-caps); font-size: 13px; }
.fair .value { font: 800 20px var(--font-title); color: var(--gold); }
.fair .chaos { color: var(--text-dim); }
.sub { margin-top: 2px; }
.dim { color: var(--text-dim); }

.breakdown { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 6px; }
.breakdown .arch { color: var(--text-light); }
.breakdown .dead { color: #c55; }
.craft-path { margin: 0 0 6px; font-size: 12px; }
.craft-path .not-lx { margin-left: 6px; color: #d9a441; border-bottom: 1px dotted; cursor: help; }
.formula { margin: 0 0 6px; font-size: 11px; color: var(--text-light); }
.formula summary { cursor: pointer; }
.formula div { font-family: monospace; white-space: pre-wrap; padding-left: 8px; }
.breakdown .approx { color: #d9a441; border-bottom: 1px dotted; cursor: help; }

.warnings { margin: 6px 0; }
.warn { padding: 2px 6px; margin: 2px 0; }
.warn.deadly { background: rgba(160, 20, 20, 0.45); color: #ffb0b0; }
.warn.bad { background: rgba(160, 90, 10, 0.35); color: #ffd28a; }
.ok { color: #6c6; }

.filters { display: flex; flex-direction: column; gap: 1px; margin: 6px 0; }
.filter { display: flex; align-items: center; gap: 6px; padding: 1px 2px; cursor: pointer; color: var(--c-mod); }
.filter:hover { background: #1b1914; }
.filter.implicit, .filter.enchant, .filter.pseudo { color: #9aa0b8; }
.filter.crafted { color: var(--c-crafted); } .filter.fractured { color: var(--c-fractured); }
.filter .tier { width: 30px; color: var(--text-dim); font-size: 11px; text-align: right; }
.filter.useful .tier { color: var(--gold); }
.filter .text { flex: 1; }
.filter .min { width: 52px; height: 20px; padding: 0 4px; color: var(--text-bright); background: var(--input-bg); border: 1px solid #333; font-size: 12px; }

.listings { border-top: 1px solid #3b3428; padding-top: 4px; }
.row { display: grid; grid-template-columns: 64px 1fr 110px 32px; gap: 6px; padding: 1px 0; }
.row .lp { color: var(--text-light); text-align: right; }
.row .ln { color: var(--text-bright); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .ls { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #6c6; }
.row .ls.afk { color: #d9a441; } .row .ls.offline { color: #777; }
.row .la { color: var(--text-dim); text-align: right; }

.trend { display: flex; align-items: center; gap: 8px; margin: 2px 0 6px; color: var(--gold); }
.trend-text { color: var(--text); }
.trend-text .up { color: #7fbf6a; } .trend-text .down { color: #d96a5a; }
.relaxed { margin: 2px 0 4px; padding: 2px 6px; color: #d9a441; background: rgba(120, 80, 10, 0.18); font-size: 11px; }
.unmatched { margin-top: 6px; color: #8a6a6a; font-size: 11px; }
.actions { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
.actions .day { margin-left: auto; color: var(--text-dim); font-size: 11px; }
.popup { margin-top: 8px; display: flex; justify-content: center; }
.err { margin: 6px 0; color: #e77; }
</style>
