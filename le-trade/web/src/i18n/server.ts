// The server's JSON, translated at the edge. Only *labels* are touched: ids, item names and stat texts
// stay exactly as the server sent them, because the search and the "click a mod line to filter by it"
// matching work on those. Mod lines get a translated twin in `modsTr`, so a tooltip can show both.
import { trMod, trName, known, t } from './data'
import { startLang } from './lang'
import { pack } from './pack'

interface OptionLike { id?: unknown; text?: string }
interface FilterLike { id: string; text: string; option?: { options: OptionLike[] } }
interface GroupLike { id: string; title: string; filters: FilterLike[] }
interface StatGroupLike { id: string; label: string; entries: unknown[] }
interface ItemGroupLike { id: string; label: string; entries: unknown[] }
interface StaticGroupLike { id: string; label: string; entries: { id: string; text?: string }[] }

const MOD_FIELDS = [
  'enchantMods', 'implicitMods', 'fracturedMods', 'explicitMods', 'mutatedMods', 'craftedMods', 'veiledMods',
] as const

const label = (s: string | undefined): string | undefined => (s && known(s) ? t(s) : s)

/** /api/trade/data/filters */
export function trFilters(groups: GroupLike[]): GroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({
    ...g,
    title: label(g.title) ?? g.title,
    filters: g.filters.map(f => ({
      ...f,
      text: label(f.text) ?? f.text,
      ...(f.option ? { option: { options: f.option.options.map(o => ({ ...o, text: label(o.text) ?? o.text })) } } : {}),
    })),
  }))
}

/** /api/trade/data/stats: group labels only, the stat texts are the search keys. */
export function trStats(groups: StatGroupLike[]): StatGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({ ...g, label: label(g.label) ?? g.label }))
}

/** /api/trade/data/items: group labels only; the entries carry the names the server searches for. */
export function trItemGroups(groups: ItemGroupLike[]): ItemGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({ ...g, label: label(g.label) ?? g.label }))
}

/** /api/trade/data/static (currencies): the labels, prices are shown by them. */
export function trStatic(groups: StaticGroupLike[]): StaticGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({
    ...g,
    label: label(g.label) ?? g.label,
    entries: g.entries.map(e => ({ ...e, text: label(e.text) ?? e.text })),
  }))
}

/** "Heist farmer" -> "Heist 农场". */
export function trFarmer(s: string): string {
  const m = /^(.+) farmer$/.exec(s)
  const p = pack()
  return m && p ? p.farmer(m[1]) : s
}

/** Attaches the translation of every mod line, in the same order, for the tooltip's second line. */
function withMods<T extends Record<string, unknown>>(item: T): T {
  let mods: Record<string, string[]> | null = null
  for (const field of MOD_FIELDS) {
    const lines = item[field]
    if (!Array.isArray(lines) || !lines.length) continue
    const tr = (lines as string[]).map(l => trMod(l) ?? '')
    if (tr.some(s => s)) {
      if (!mods) mods = {}
      mods[field] = tr
    }
  }
  const names: { name?: string; typeLine?: string } = {}
  const name = typeof item.name === 'string' ? trName(item.name) : ''
  const typeLine = typeof item.typeLine === 'string' ? trName(item.typeLine) : ''
  if (name && name !== item.name) names.name = name
  if (typeLine && typeLine !== item.typeLine) names.typeLine = typeLine
  const hasNames = names.name || names.typeLine
  if (!mods && !hasNames) return item
  return { ...item, ...(mods ? { modsTr: mods } : {}), ...(hasNames ? { tr: names } : {}) }
}

/** One listing: the tooltip's second lines and the seller's "what they farm" label. */
function trResult(r: unknown): unknown {
  if (!r || typeof r !== 'object') return r
  const o = r as { item?: Record<string, unknown>; le?: { farmer?: string } }
  const out: Record<string, unknown> = { ...(r as Record<string, unknown>) }
  let changed = false
  if (o.item) {
    const item = withMods(o.item)
    if (item !== o.item) { out.item = item; changed = true }
  }
  if (o.le?.farmer) { out.le = { ...o.le, farmer: trFarmer(o.le.farmer) }; changed = true }
  return changed ? out : r
}

/** A profile (wallet, items, listings, sales) or a wealth report: category names are labels. */
function trProfile(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json
  const o = json as Record<string, unknown>
  if (Array.isArray(o.listings)) {
    return {
      ...o,
      items: Array.isArray(o.items)
        ? (o.items as Record<string, unknown>[]).map(it => withMods(it))
        : o.items,
      listings: o.listings.map(trResult),
    }
  }
  if (Array.isArray(o.categories)) {
    const out: Record<string, unknown> = {
      ...o,
      categories: (o.categories as { name: string; value: number }[]).map(c => ({ ...c, name: label(c.name) ?? c.name })),
    }
    // The table groups rows by the same category ids, so translate both sides: otherwise groups fall out of order.
    if (Array.isArray(o.rows)) {
      out.rows = (o.rows as { category?: string }[]).map(r => ({ ...r, ...(r.category ? { category: label(r.category) ?? r.category } : {}) }))
    }
    if (Array.isArray(o.unpriced)) {
      out.unpriced = (o.unpriced as { category?: string }[]).map(r => ({ ...r, ...(r.category ? { category: label(r.category) ?? r.category } : {}) }))
    }
    return out
  }
  return json
}

/** The dispatcher shared/api.ts calls on every response. English mode gets the payload untouched. */
export function translateResponse(url: string, json: unknown): unknown {
  if (startLang === 'en') return json
  if (!json || typeof json !== 'object') return json
  const body = json as Record<string, unknown>
  const path = url.replace(/^https?:\/\/[^/]+/, '')

  if (path.startsWith('/api/trade/data/')) {
    const kind = path.slice('/api/trade/data/'.length).split('?')[0]
    if (body.result === undefined) return json
    if (kind === 'filters') return { ...body, result: trFilters(body.result as GroupLike[]) }
    if (kind === 'stats') return { ...body, result: trStats(body.result as StatGroupLike[]) }
    if (kind === 'items') return { ...body, result: trItemGroups(body.result as ItemGroupLike[]) }
    if (kind === 'static') return { ...body, result: trStatic(body.result as StaticGroupLike[]) }
    return json
  }

  if (path.startsWith('/api/trade/fetch/') && Array.isArray(body.result)) {
    return { ...body, result: (body.result as unknown[]).map(trResult) }
  }

  if (path.startsWith('/api/le/profiles/') || path.startsWith('/api/le/wealth/')) return trProfile(json)

  return json
}
