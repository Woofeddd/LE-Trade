// State of the trade page: the search being edited, the results, settings, ignore list and search history.
// The search lives in the URL as /trade/search/<league>/<code>, where <code> is gzip-compressed JSON in base64url
// (or the id of a recent API search, which the server keeps).
import { reactive, watch } from 'vue'
import {
  api, tradeData, type FilterGroupDef, type FilterValue, type ItemGroup, type Query, type RangeValue, type SearchBody,
  type StatFilterGroup, type StatGroup, type TradeResult,
} from '../shared/api'
import { trTradeStat } from '../i18n/server'

// ---------- settings, ignore list, history (localStorage) ----------
function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? { ...fallback, ...JSON.parse(v) } : fallback } catch { return fallback }
}
function persist(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* ignore */ } }

export const settings = reactive(load('le.settings', { confirmBuy: false, showSockets: true, autoLoad: true }))
watch(settings, v => persist('le.settings', v), { deep: true })

export const ignored = reactive(load<{ accounts: string[] }>('le.ignored', { accounts: [] }))
watch(ignored, v => persist('le.ignored', v), { deep: true })

export interface HistoryEntry { at: number; label: string; path: string; total: number }
export const history = reactive(load<{ entries: HistoryEntry[] }>('le.history', { entries: [] }))
watch(history, v => persist('le.history', v), { deep: true })

// ---------- search state ----------
export type GroupState = { enabled: boolean; filters: Record<string, FilterValue> }
export interface ItemPick { key: string; type?: string; name?: string; disc?: string; text: string }

export const search = reactive({
  league: '',
  leagues: [] as string[],
  status: 'any',
  item: null as ItemPick | null,
  term: '',
  groups: {} as Record<string, GroupState>,
  stats: [] as StatFilterGroup[],
  sort: { price: 'asc' } as Record<string, 'asc' | 'desc'>,
  showFilters: false,
})

export const results = reactive({
  searching: false,
  id: '' as string,
  ids: [] as string[],
  total: 0,
  items: [] as TradeResult[],
  loading: false,
  error: '' as string,
  bought: {} as Record<string, boolean>,
  /** Offers this profile travelled to (Travel to Hideout): reserved for it until then. */
  reserved: {} as Record<string, { by: string; until: string }>,
  searched: false,
})

export const STATUS_OPTIONS = [
  { id: 'any', text: 'Any' },
  { id: 'online', text: 'Online' },
  { id: 'onlineleague', text: 'Online in league' },
]
export const STAT_GROUP_TYPES = [
  { id: 'and', text: 'And' }, { id: 'not', text: 'Not' }, { id: 'if', text: 'If' },
  { id: 'count', text: 'Count' }, { id: 'weight', text: 'Weighted sum' },
]

// ---------- static data ----------
export const data = reactive({
  filters: [] as FilterGroupDef[],
  stats: [] as StatGroup[],
  items: [] as ItemGroup[],
  currencies: [] as { id: string; text: string; image?: string }[],
  ready: false,
})

export async function loadData() {
  const [leagues, filters, stats, items, stat] = await Promise.all([
    tradeData<{ id: string }[]>('leagues'), tradeData<FilterGroupDef[]>('filters'), tradeData<StatGroup[]>('stats'),
    tradeData<ItemGroup[]>('items'), tradeData<{ id: string; entries: { id: string; text: string; image?: string }[] }[]>('static'),
  ])
  search.leagues = leagues.map(l => l.id)
  if (!search.league || !search.leagues.includes(search.league)) search.league = search.leagues[0] ?? ''
  data.filters = filters
  data.stats = stats
  data.items = items
  data.currencies = stat.find(s => s.id === 'Currency')?.entries ?? []
  for (const g of filters) if (!search.groups[g.id]) search.groups[g.id] = { enabled: !g.hidden, filters: {} }
  data.ready = true
}

export const statById = (() => {
  let map: Map<string, { text: string; type: string; options?: { id: number | string; text: string }[] }> | null = null
  return (id: string) => {
    if (!map) {
      map = new Map()
      // Keep data.stats' English text for statOfLine's clipboard matching; this map is display-only.
      for (const g of data.stats) for (const e of g.entries) map.set(e.id, { text: trTradeStat(e.id, e.text), type: g.label, options: e.option?.options })
    }
    return map.get(id)
  }
})()

/** Finds the trade stat behind a mod line ("+67 to maximum Life" -> explicit.stat_…), with the numbers in it. */
let matchers: { section: string; id: string; re: RegExp }[] | null = null
const lineCache = new Map<string, { id: string; values: number[] } | null>()
export function statOfLine(section: string, line: string): { id: string; values: number[] } | null {
  const key = section + '\n' + line
  if (lineCache.has(key)) return lineCache.get(key)!
  const found = findStat(section, line)
  if (lineCache.size > 5000) lineCache.clear()
  lineCache.set(key, found)
  return found
}
function findStat(section: string, line: string): { id: string; values: number[] } | null {
  if (!matchers) {
    matchers = []
    for (const g of data.stats) for (const e of g.entries) {
      const sec = e.id.split('.')[0]
      const src = e.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/#/g, '([+-]?\\d+(?:\\.\\d+)?)')
      try { matchers.push({ section: sec, id: e.id, re: new RegExp('^' + src + '$', 'i') }) } catch { /* odd text */ }
    }
  }
  const sections = section === 'fractured' ? ['fractured', 'explicit'] : [section, 'explicit']
  for (const sec of sections) {
    for (const m of matchers) {
      if (m.section !== sec) continue
      const r = m.re.exec(line)
      if (r) return { id: m.id, values: r.slice(1).map(Number).filter(n => !Number.isNaN(n)) }
    }
  }
  return null
}

// ---------- building the request ----------
const filled = (v: unknown) => v !== null && v !== undefined && v !== ''
function cleanValue(v: FilterValue): FilterValue | null {
  const out: FilterValue = {}
  for (const [k, x] of Object.entries(v)) if (filled(x)) (out as Record<string, unknown>)[k] = typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x) && k !== 'option' ? Number(x) : x
  return Object.keys(out).length ? out : null
}

export function buildQuery(): SearchBody {
  const q: Query = { status: { option: search.status }, stats: [] }
  if (search.item) {
    if (search.item.name) q.name = search.item.name
    if (search.item.type) q.type = search.item.disc ? { option: search.item.type, discriminator: search.item.disc } : search.item.type
  }
  if (search.term.trim()) q.term = search.term.trim()
  q.stats = search.stats.map(g => ({
    type: g.type,
    filters: g.filters.map(f => {
      const v = f.value ? cleanValue(f.value) : null
      return { id: f.id, ...(v ? { value: v } : {}), disabled: !!f.disabled }
    }),
    ...(g.value && cleanValue(g.value) ? { value: cleanValue(g.value)! } : {}),
    disabled: !!g.disabled,
  }))
  if (!q.stats.length) q.stats = [{ type: 'and', filters: [] }]
  const filters: NonNullable<Query['filters']> = {}
  for (const [gid, g] of Object.entries(search.groups)) {
    const f: Record<string, FilterValue> = {}
    for (const [id, v] of Object.entries(g.filters)) { const c = cleanValue(v); if (c) f[id] = c }
    if (Object.keys(f).length) filters[gid] = { disabled: !g.enabled, filters: f }
  }
  if (Object.keys(filters).length) q.filters = filters
  return { query: q, sort: { ...search.sort } }
}

/** Puts a search request (from the URL, history or an API search id) into the editor. */
export function applyQuery(body: Partial<SearchBody> & Partial<Query>) {
  const q = (body.query ?? body) as Partial<Query> & { status?: string | { option: string } }
  search.status = typeof q.status === 'string' ? q.status : q.status?.option ?? 'any'
  const opt = (v: Query['type']) => (typeof v === 'string' ? v : v?.option)
  const type = opt(q.type), name = opt(q.name)
  const disc = typeof q.type === 'object' ? q.type?.discriminator : undefined
  search.item = type || name ? { key: `${name ?? ''}|${type ?? ''}|${disc ?? ''}`, type, name, disc, text: [name, type].filter(Boolean).join(' ') } : null
  search.term = q.term ?? ''
  search.stats = (q.stats ?? []).filter(g => g.filters?.length || g.type !== 'and').map(g => ({
    type: g.type ?? 'and', disabled: !!g.disabled, value: { ...(g.value ?? {}) },
    filters: (g.filters ?? []).map(f => ({ id: f.id, disabled: !!f.disabled, value: { ...(f.value ?? {}) } })),
  }))
  for (const g of data.filters) search.groups[g.id] = { enabled: !g.hidden, filters: {} }
  for (const [gid, g] of Object.entries(q.filters ?? {})) {
    if (!search.groups[gid]) search.groups[gid] = { enabled: true, filters: {} }
    search.groups[gid].enabled = !g.disabled
    for (const [id, v] of Object.entries(g.filters ?? {})) search.groups[gid].filters[id] = { ...v }
  }
  search.sort = body.sort && Object.keys(body.sort).length ? { ...body.sort } : { price: 'asc' }
  if (Object.values(q.filters ?? {}).some(g => Object.keys(g.filters ?? {}).length) || search.stats.length) search.showFilters = true
}

export function clearSearch() {
  search.item = null
  search.term = ''
  search.stats = []
  search.status = 'any'
  for (const g of data.filters) search.groups[g.id] = { enabled: !g.hidden, filters: {} }
  search.sort = { price: 'asc' }
}

// ---------- URL ----------
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0))

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

export async function encodeSearch(body: SearchBody): Promise<string> {
  return b64url(await gzip(JSON.stringify(body)))
}

/** The search in a /trade/search/<league>/<code> path, or null. */
export async function decodeSearch(code: string): Promise<(Partial<SearchBody> & Partial<Query>) | null> {
  if (/^[0-9a-f]{10}$/.test(code)) {
    try { return await api<SearchBody>('GET', `/api/le/query/${code}`) } catch { return null }
  }
  try { return JSON.parse(await gunzip(fromB64url(code))) } catch { return null }
}

export function searchLabel(body: SearchBody): string {
  const q = body.query
  const opt = (v: Query['type']) => (typeof v === 'string' ? v : v?.option)
  const parts = [opt(q.name), opt(q.type), q.term && `"${q.term}"`].filter(Boolean) as string[]
  const cat = q.filters?.type_filters?.filters?.category?.option
  const rarity = q.filters?.type_filters?.filters?.rarity?.option
  if (!parts.length && cat) parts.push(String(data.filters[0]?.filters.find(f => f.id === 'category')?.option?.options.find(o => o.id === cat)?.text ?? cat))
  if (rarity) parts.push(String(rarity))
  const stats = q.stats.reduce((n, g) => n + g.filters.length, 0)
  if (stats) parts.push(`${stats} stat filter${stats === 1 ? '' : 's'}`)
  return parts.join(' · ') || 'Any item'
}

export function rangeEmpty(v?: RangeValue) { return !v || (!filled(v.min) && !filled(v.max)) }
