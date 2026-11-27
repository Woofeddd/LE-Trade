// Running a search: POST the query, then fetch the listings 10 at a time as the list is scrolled.
import { api, profileUrl, type SearchBody, type StatFilter, type TradeResult } from '../shared/api'
import { ensureProfile, refresh, session, toast } from '../shared/session'
import { buildQuery, encodeSearch, history, results, search, searchLabel, settings, statOfLine } from './store'

const PAGE = 10
let generation = 0

export async function runSearch(opts: { push?: boolean } = {}) {
  const body = buildQuery()
  const gen = ++generation
  results.searching = true
  results.error = ''
  try {
    const res = await api<{ id: string; result: string[]; total: number }>('POST', `/api/trade/search/${encodeURIComponent(search.league)}`, body)
    if (gen !== generation) return
    results.id = res.id
    results.ids = res.result
    results.total = res.total
    results.items = []
    results.bought = {}
    results.searched = true
    const path = `/trade/search/${encodeURIComponent(search.league)}/${await encodeSearch(body)}`
    if (location.pathname !== path) history_(opts.push ?? true, path)
    remember(body, path, res.total)
    await loadMore()
  } catch (e) {
    if (gen === generation) results.error = (e as Error).message
  } finally {
    if (gen === generation) results.searching = false
  }
}

function history_(push: boolean, path: string) {
  if (push) window.history.pushState(null, '', path)
  else window.history.replaceState(null, '', path)
}

function remember(body: SearchBody, path: string, total: number) {
  const label = searchLabel(body)
  history.entries = [{ at: Date.now(), label, path, total }, ...history.entries.filter(e => e.path !== path)].slice(0, 30)
}

export async function loadMore() {
  if (results.loading) return
  const next = results.ids.slice(results.items.length, results.items.length + PAGE)
  if (!next.length) return
  const gen = generation
  results.loading = true
  try {
    const res = await api<{ result: (TradeResult | null)[] }>('GET', `/api/trade/fetch/${next.join(',')}?query=${results.id}`)
    if (gen !== generation) return
    results.items.push(...res.result.filter((r): r is TradeResult => !!r))
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    results.loading = false
  }
}

export async function refreshListing(id: string) {
  const res = await api<{ result: (TradeResult | null)[] }>('GET', `/api/trade/fetch/${id}?query=${results.id}`)
  const i = results.items.findIndex(r => r.id === id)
  if (i < 0) return
  if (res.result[0]) results.items[i] = res.result[0]
  else toast('This listing is no longer available', 'info')
}

/** "Search for similar items": the same base (or unique) with its mods as minimums at 90% of their values. */
export function searchSimilar(r: TradeResult) {
  const it = r.item
  const unique = it.frameType === 3
  search.item = unique && it.name
    ? { key: `${it.name}|${it.baseType}|`, name: it.name, type: it.baseType, text: `${it.name} ${it.baseType}` }
    : { key: `|${it.baseType}|`, type: it.baseType, text: it.baseType }
  search.term = ''
  const filters: StatFilter[] = []
  if (!unique) {
    const lines: [string, string][] = [
      ...(it.implicitMods ?? []).map(m => ['implicit', m] as [string, string]),
      ...(it.fracturedMods ?? []).map(m => ['fractured', m] as [string, string]),
      ...(it.explicitMods ?? []).map(m => ['explicit', m] as [string, string]),
      ...(it.craftedMods ?? []).map(m => ['crafted', m] as [string, string]),
    ]
    for (const [section, line] of lines) {
      const s = statOfLine(section, line)
      if (!s || filters.some(f => f.id === s.id)) continue
      const v = s.values.length ? s.values.reduce((a, b) => a + b, 0) / s.values.length : null
      filters.push({ id: s.id, value: v !== null ? { min: Math.floor(v * 0.9 * 10) / 10 } : {}, disabled: false })
    }
  }
  search.stats = filters.length ? [{ type: 'and', filters, value: {}, disabled: false }] : []
  search.showFilters = true
  window.scrollTo({ top: 0, behavior: 'smooth' })
  void runSearch()
}

export function sortBy(key: string) {
  const cur = search.sort[key]
  search.sort = { [key]: key === 'price' ? (cur === 'asc' ? 'desc' : 'asc') : (cur === 'desc' ? 'asc' : 'desc') }
  void runSearch({ push: false })
}

/** LE mode (ADR 0006): buying happens in game. The character travels to the seller's hideout (a player's own, or the
 *  Market Hideout for a simulated merchant) and buys from Faustus's "Purchase Items". */
export async function travel(r: TradeResult) {
  if (!ensureProfile()) return
  try {
    const res = await api<{ message: string; reservedUntil: string | null }>('POST', profileUrl(session.profile, '/travel'), { offerId: r.id })
    // Reserved for this profile from now on: one item at a time, so an earlier reservation ends.
    for (const id of Object.keys(results.reserved)) delete results.reserved[id]
    if (res.reservedUntil) results.reserved[r.id] = { by: session.profile, until: res.reservedUntil }
    toast(`${res.message} – reserved for you, buy it from Faustus (Purchase Items)`)
  } catch (e) { toast((e as Error).message, 'error') }
}

export async function buy(r: TradeResult) {
  if (!ensureProfile()) return
  const it = r.item
  const what = [it.name, it.typeLine].filter(Boolean).join(' ')
  if (settings.confirmBuy && !confirm(`Buy ${what} for ${r.listing.price.amount} ${r.listing.price.currency}?`)) return
  results.bought[r.id] = true
  try {
    const res = await api<{ bought: TradeResult; inGame: boolean }>('POST', profileUrl(session.profile, '/purchase'), { offerId: r.id })
    toast((res.inGame ? `Delivered to ${session.profile}: ` : 'Bought: ') + what)
    void refresh()
  } catch (e) {
    delete results.bought[r.id]
    toast((e as Error).message, 'error')
  }
}
