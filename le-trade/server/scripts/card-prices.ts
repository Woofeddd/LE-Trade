// Prices the divination cards poe.ninja's exchange never listed (src "estimate") at no less than what they turn in for:
// a set costs its reward. The cheap-end estimate alone sold cards too rare to be listed as junk (The Slumbering Beast, five
// for a Hinekora's Lock, at 0.1 chaos). Rewards: LocalExile's world.db (divination_card_rewards and its member pools).
// import-exchange.ts runs it; alone it re-prices the cards of an existing data/ninja/<league>-exchange.json.
// Usage: tsx scripts/card-prices.ts <LocalExile data folder> [league=allflame]
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Series = (number | null)[]
interface Priced { name: string; src: string; price: Series }
interface Ninja { uniques: { name: string; prices: Series }[]; gems?: { name: string; variant: string; prices: Series }[] }

const EXCEPTIONAL = ['Empower Support', 'Enhance Support', 'Enlighten Support']
const GEM_POOLS: Record<string, string[]> = { 'Exceptional Support Gem': EXCEPTIONAL, 'Awakened Exceptional Gem': EXCEPTIONAL.map(n => `Awakened ${n}`) }

/** Every day filled: the last known price, before the first one that one. */
function filled(series: Series, days: number): number[] {
  let last = series.find(v => v != null && v > 0) ?? 0
  return Array.from({ length: days }, (_, t) => { const v = series[t]; return v != null && v > 0 ? (last = v) : last })
}

/** Raises the estimated cards in `items` to their reward's value / stack size; returns the names raised. */
export function priceCards(items: Record<string, Priced>, days: number, leData: string, ninja: Ninja): string[] {
  const db = new DatabaseSync(join(leData, 'world.db'), { readOnly: true })
  const rewards = db.prepare('SELECT * FROM divination_card_rewards').all() as Record<string, any>[]
  const members = new Map<string, { id: string; weight: number }[]>()
  for (const m of db.prepare('SELECT card_id, member_id AS id, weight FROM divination_reward_members').all() as Record<string, any>[]) {
    if (!members.has(m.card_id)) members.set(m.card_id, [])
    members.get(m.card_id)!.push({ id: m.id, weight: m.weight })
  }
  db.close()

  const known = new Map<string, number[]>() // by item id, and by name
  for (const [id, i] of Object.entries(items)) { const s = filled(i.price, days); known.set(id, s); known.set(i.name, s) }
  // A unique with several priced variants (Mageblood by flasks): the middle one.
  for (const [name, all] of Map.groupBy(ninja.uniques, u => u.name)) {
    const series = all.map(u => filled(u.prices, days)).filter(s => s[0] > 0)
    if (series.length) known.set(name, Array.from({ length: days }, (_, t) => series.map(s => s[t]).sort((a, b) => a - b)[Math.floor(series.length / 2)]))
  }
  const gems = new Map((ninja.gems ?? []).map(g => {
    const daily: Series = Array(days).fill(null) // change points [day, price, day, price …]
    for (let i = 0; i < g.prices.length; i += 2) daily.fill(g.prices[i + 1], g.prices[i]!)
    return [`${g.name}|${g.variant}`, filled(daily, days)]
  }))

  const raised: string[] = []
  for (const r of rewards) {
    const card = items[r.card_id]
    if (card?.src !== 'estimate') continue
    const gem = (name: string) => gems.get(`${name}|${r.gem_level || 1}${r.corrupted ? 'c' : ''}`)
    const exact = r.reward_kind === 'gem' ? gem(r.reward_name) : known.get(r.reward_name)
    const pool = exact ? [{ series: exact, weight: 1 }]
      : GEM_POOLS[r.reward_name]?.map(n => ({ series: gem(n), weight: 1 }))
        ?? (members.get(r.card_id) ?? []).map(m => ({ series: known.get(m.id), weight: m.weight }))
    const total = pool.reduce((s, m) => s + m.weight, 0)
    if (!total) continue
    const own = filled(card.price, days)
    // A pool's average; a member without a price counts as worthless.
    const price = own.map((v, t) => Math.max(v, pool.reduce((s, m) => s + (m.series?.[t] ?? 0) * m.weight, 0) / total * r.reward_count / r.stack_size)).map(v => Number(v.toPrecision(3)))
    if (price.every((v, t) => v === own[t])) continue
    card.price = price
    raised.push(card.name)
  }
  return raised
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [leData, league = 'allflame'] = process.argv.slice(2)
  if (!leData) { console.error('usage: card-prices <LocalExile data folder> [league]'); process.exit(1) }
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'ninja')
  const file = join(dir, `${league}-exchange.json`), data = JSON.parse(readFileSync(file, 'utf8'))
  const raised = priceCards(data.items, data.days, leData, JSON.parse(readFileSync(join(dir, `${league}.json`), 'utf8')))
  writeFileSync(file, JSON.stringify(data))
  console.log(`${raised.length} cards raised to their reward's value`)
}
