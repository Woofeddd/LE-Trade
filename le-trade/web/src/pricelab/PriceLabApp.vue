<script setup lang="ts">
// Price Lab: generate rares and see how Cost-to-Recreate prices them (api/pricelab.ts): the price, the build demand per
// affix (share of real 3.29 builds wearing the stat on this slot), the craft path and the formula step by step.
import { computed, onMounted, ref } from 'vue'
import { api } from '../shared/api'
import type { ApiItem } from '../shared/api'
import ItemPopup from '../shared/ItemPopup.vue'

interface Mod {
  text: string; kind: 'prefix' | 'suffix'; tier: number; tierCount: number | null; buildShare: number | null
  target: boolean; primaryTier: string | null; utility: number | null; searchWeight: number | null; crafted: boolean; fractured: boolean; dead: boolean
}
interface Priced {
  item: ApiItem; fairChaos: number; mods: Mod[]
  c2r: {
    fairChaos: number; rawCraftChaos: number; demandFactor: number; divChaos: number; bestPath: string; bestDetail: string
    topPaths: { name: string; costChaos: number; detail: string }[]; archetype: string; archetypePop: number
    build: { key: string; score: number; ref: number; mult: number } | null; formula: string[]; notInLocalExile: string[]
    ceiling: { good: number; capChaos: number; applied: boolean } | null
    steps: { exact: number; search: number; damped: number; searchShare: number; demand: number; brick: number; base: number; ilvl: number; rolls: number; market: number } | null
  }
}
interface UniqueRow { name: string; base: string; category: string; icon: string; chaos: number | null; builds: number; share: number; foulborn: number; archetypes: Record<string, number> }

const meta = ref<{ categories: string[]; phases: { id: string; day: number }[]; default: string } | null>(null)
const category = ref('')
const phase = ref('')
const n = ref(15)
const minChaos = ref(50)
const seed = ref('')
const items = ref<Priced[]>([])
const sel = ref<Priced | null>(null)
const busy = ref(false)
const error = ref('')
const usedSeed = ref<number | null>(null)
const tab = ref<'rares' | 'uniques' | 'timeless'>('rares')
const uniq = ref<{ builds: number; divChaos: number; uniques: UniqueRow[] } | null>(null)
const uQuery = ref('')
const uSort = ref<'builds' | 'price' | 'name'>('builds')
const uOnlyWorn = ref(false)
async function loadUniques() {
  uniq.value = await api('GET', `/api/pricelab/uniques?phase=${encodeURIComponent(phase.value)}`)
}
const uRows = computed(() => {
  const q = uQuery.value.trim().toLowerCase()
  const rows = (uniq.value?.uniques ?? []).filter(u => (!q || u.name.toLowerCase().includes(q) || u.base.toLowerCase().includes(q) || u.category.includes(q)) && (!uOnlyWorn.value || u.builds > 0))
  const by = uSort.value === 'price' ? (a: UniqueRow, b: UniqueRow) => (b.chaos ?? -1) - (a.chaos ?? -1)
    : uSort.value === 'name' ? (a: UniqueRow, b: UniqueRow) => a.name.localeCompare(b.name) : (a: UniqueRow, b: UniqueRow) => b.builds - a.builds || (b.chaos ?? -1) - (a.chaos ?? -1)
  return [...rows].sort(by)
})
const ARCH: Record<string, string> = { spellCrit: 'Spell crit', dotGem: 'DoT', eleAttack: 'Ele attack', physAttack: 'Phys attack', minion: 'Minion', none: 'Other' }
const topArch = (u: UniqueRow) => Object.entries(u.archetypes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a, k]) => `${ARCH[a] ?? a} ${Math.round(100 * k / u.builds)}%`).join(', ')
async function showTab(t: 'rares' | 'uniques' | 'timeless') {
  tab.value = t
  if (t === 'uniques' && !uniq.value) await loadUniques()
  if (t === 'timeless' && !tJewels.value.length) { tJewels.value = (await api<{ jewels: TJewel[] }>('GET', '/api/pricelab/timeless')).jewels; pickJewel(tJewels.value.find(j => j.name === 'Lethal Pride') ?? tJewels.value[0]) }
}

// ---- Timeless jewels: price of a seed + conqueror and what it does at the socket that fits builds best ----
interface TJewel { name: string; minSeed: number; maxSeed: number; step: number; conquerors: string[] }
interface TEffect { node: string; type: number; used: boolean; replaces: boolean; name: string; lines: string[]; was: string[] }
interface TResult {
  name: string; seed: number; conqueror: string; typical: number | null; chaos: number | null; divChaos: number
  value: { factor: number; seedFactor: number; conquerorFactor: number; conquerorShare: number; seedPercentile: number | null; buyers: number; builds: number; best: { socket: number; percentile: number; near: string[]; buildNodes: number } | null }
  effects: TEffect[]
}
const tJewels = ref<TJewel[]>([])
const tJewel = ref<TJewel | null>(null)
const tSeed = ref(0)
const tConq = ref('')
const tRes = ref<TResult | null>(null)
const tAll = ref(false)
function pickJewel(j?: TJewel) { if (!j) return; tJewel.value = j; tConq.value = j.conquerors[0]; rollSeed() }
function rollSeed() { const j = tJewel.value!; tSeed.value = j.minSeed + j.step * Math.floor(Math.random() * ((j.maxSeed - j.minSeed) / j.step + 1)); priceTimeless() }
async function priceTimeless() {
  error.value = ''
  try { tRes.value = await api('GET', `/api/pricelab/timeless?name=${encodeURIComponent(tJewel.value!.name)}&seed=${tSeed.value}&conqueror=${encodeURIComponent(tConq.value)}&phase=${encodeURIComponent(phase.value)}`) } catch (e) { error.value = String((e as Error).message ?? e) }
}
const KIND = ['', 'small', 'small', 'notable', 'keystone']
const tEffects = computed(() => (tRes.value?.effects ?? []).filter(e => tAll.value || e.used || e.type >= 3))
const tWhy = computed(() => {
  const r = tRes.value
  if (!r) return []
  const v = r.value, out: string[] = []
  out.push(`poe.ninja lists a typical ${r.name} at ${r.typical == null ? 'no price' : price(r.typical, r.divChaos)}; this copy is that x${v.factor} = ${r.chaos == null ? '-' : price(r.chaos, r.divChaos)}.`)
  if (v.seedPercentile == null) out.push(`Seed: x1. ${v.builds < 20 ? `Only ${v.builds} scraped builds use it: too few to say which seeds sell.` : 'Builds take any seed of it (their seeds do no better on their passives than random ones), so it sells for its conqueror.'}`)
  else {
    out.push(`Seed: every one of the ${v.builds} scraped builds using it is a buyer profile (its socket and the passives it takes there). On each, the seed's stats, weighted by what those builds' own seeds have more of than random seeds, are compared with 400 random seeds.`)
    out.push(`Summed over the profiles, this seed beats ${(100 * v.seedPercentile).toFixed(1)}% of random seeds; ${v.buyers} builds rank it in their top 5%. Top 10% and below x1, top 1% x5.5, top 0.1% x30: seed x${v.seedFactor}.`)
  }
  out.push(`Conqueror: ${r.conqueror} on ${(100 * v.conquerorShare).toFixed(0)}% of those builds' jewels: sqrt(share x conquerors), within 0.5..1.6: x${v.conquerorFactor}.`)
  if (v.best) out.push(`Best fit: the socket by ${v.best.near.join(', ')}, where a build taking ${v.best.buildNodes} passives in radius ranks this seed above ${(100 * v.best.percentile).toFixed(1)}% of random seeds.`)
  return out
})

onMounted(async () => {
  meta.value = await api('GET', '/api/pricelab/meta')
  phase.value = meta.value!.default
})

async function generate() {
  busy.value = true; error.value = ''
  try {
    const q = new URLSearchParams({ phase: phase.value, n: String(n.value), minChaos: String(minChaos.value), ...(category.value ? { category: category.value } : {}), ...(seed.value ? { seed: seed.value } : {}) })
    const r = await api<{ seed: number; items: Priced[] }>('GET', `/api/pricelab/generate?${q}`)
    items.value = r.items; usedSeed.value = r.seed; sel.value = r.items[0] ?? null
    if (!r.items.length) error.value = 'No rare cleared the minimum price in 4000 rolls: lower it or pick another category.'
  } catch (e) { error.value = String((e as Error).message ?? e) } finally { busy.value = false }
}

const div = computed(() => sel.value?.c2r.divChaos ?? 193)
const price = (c: number, d = div.value) => (c >= d ? `${(c / d).toFixed(c >= 10 * d ? 0 : 1)} div` : `${Math.round(c)} c`)
const pct = (x: number | null) => (x == null ? '-' : `${Math.round(100 * x)}%`)
const tierText = (m: Mod) => (m.tierCount ? `T${m.tier}/${m.tierCount}` : `T${m.tier}`)

// Plain-language reasoning from the C2R result.
const reasoning = computed(() => {
  const p = sel.value
  if (!p) return []
  const c = p.c2r, out: string[] = []
  const targets = p.mods.filter(m => m.target)
  const st = c.steps
  out.push(`1. Craft: the cheapest way to make it is ${c.bestPath}, about ${price(st?.exact ?? c.topPaths[0]?.costChaos ?? 0)}.`)
  if (st) {
    out.push(st.searchShare < 0.999
      ? `2. Search: buyers filter on part of the item (search share ${st.searchShare}), so only exact^${st.searchShare} = ${price(st.search)} of that cost counts.`
      : `2. Search: buyers filter on every counted mod, so the full ${price(st.search)} counts.`)
    out.push(st.damped < st.search
      ? `3. Byproducts: whoever crafts for ${price(st.search)} sells the near misses along the way, so above 5 div the price grows only with power 0.6: ${price(st.search)} -> ${price(st.damped)}.`
      : `3. Byproducts: under 5 div of craft cost nothing is damped (${price(st.damped)}).`)
    const brick = st.brick < 0.999 ? `brick x${st.brick} (mods nobody searches for take affix slots that crafting would need)` : 'brick x1 (open or clean sides)'
    out.push(`4. Market: ${price(st.damped)} x demand ${st.demand} x ${brick} x base ${st.base} x ilvl ${st.ilvl} x rolls ${st.rolls} = ${price(st.market)}.`)
    if (c.ceiling?.applied) out.push(`Tier ceiling: only ${c.ceiling.good} good mod${c.ceiling.good === 1 ? '' : 's'} (useful for the build type most of its mods suit, top tiers of their ladder, not crafted; the formula lists them), and an item needs more of them to be worth Divines, so the mods are worth at most ${price(c.ceiling.capChaos)}.`)
    else if (c.ceiling) out.push(`Tier ceiling: ${c.ceiling.good} good mod${c.ceiling.good === 1 ? '' : 's'} allow up to ${price(c.ceiling.capChaos)}; the market value is below that.`)
    if (Math.abs(st.market - c.fairChaos) > 1) out.push(`5. After that: craft payoff, floors, implicits and caps (formula below) -> C2R ${price(c.fairChaos)}.`)
  }
  out.push(`${targets.length} of ${p.mods.length} affixes count${p.mods.some(m => m.dead) ? `, ${p.mods.filter(m => m.dead).length} are dead weight` : ''}. Archetype: ${c.archetype} (popularity ${pct(c.archetypePop)}).`)
  if (c.build) {
    const top = [...p.mods].filter(m => m.target).sort((a, b) => (b.buildShare ?? 0) - (a.buildShare ?? 0)).slice(0, 3)
    const dir = c.build.mult > 1.02 ? 'more wanted than' : c.build.mult < 0.98 ? 'less wanted than' : 'about as wanted as'
    out.push(`Build demand: its top mods (${top.map(m => `${m.text} ${pct(m.buildShare)}`).join(', ')}) are ${dir} a typical worn item in ${c.build.key} (${pct(c.build.score)} vs ${pct(c.build.ref)}), so demand x${c.build.mult}.`)
  }
  out.push(`C2R says ${price(c.fairChaos)}; with this league's category factor and the listing reasons (curation.json) the market value is ${price(p.fairChaos)}.`)
  if (c.notInLocalExile.length) out.push(`Not craftable in LocalExile yet: ${c.notInLocalExile.join(', ')}.`)
  return out
})
</script>

<template>
  <div class="lab">
    <header class="bar">
      <h1>Price Lab</h1>
      <nav class="tabs">
        <button :class="{ on: tab === 'rares' }" @click="showTab('rares')">Rares</button>
        <button :class="{ on: tab === 'uniques' }" @click="showTab('uniques')">Uniques</button>
        <button :class="{ on: tab === 'timeless' }" @click="showTab('timeless')">Timeless</button>
      </nav>
      <label>Phase
        <select v-model="phase" @change="tab === 'uniques' ? loadUniques() : tab === 'timeless' && tRes && priceTimeless()"><option v-for="p in meta?.phases" :key="p.id" :value="p.id">{{ p.id }} (day {{ p.day }})</option></select>
      </label>
      <template v-if="tab === 'timeless'">
        <label>Jewel
          <select :value="tJewel?.name" @change="pickJewel(tJewels.find(j => j.name === ($event.target as HTMLSelectElement).value))"><option v-for="j in tJewels" :key="j.name" :value="j.name">{{ j.name }}</option></select>
        </label>
        <label>Seed <input v-model.number="tSeed" type="number" :min="tJewel?.minSeed" :max="tJewel?.maxSeed" :step="tJewel?.step" @change="priceTimeless"></label>
        <label>Conqueror
          <select v-model="tConq" @change="priceTimeless"><option v-for="c in tJewel?.conquerors" :key="c" :value="c">{{ c }}</option></select>
        </label>
        <button :disabled="!tJewel" @click="rollSeed">Random seed</button>
        <span v-if="tJewel" class="muted">seeds {{ tJewel.minSeed }}..{{ tJewel.maxSeed }}</span>
      </template>
      <template v-else-if="tab === 'uniques'">
        <label>Search <input v-model="uQuery" placeholder="name, base or category"></label>
        <label>Sort
          <select v-model="uSort"><option value="builds">builds</option><option value="price">price</option><option value="name">name</option></select>
        </label>
        <label class="check"><input v-model="uOnlyWorn" type="checkbox"> worn by builds only</label>
        <span v-if="uniq" class="muted">{{ uRows.length }} uniques, {{ uniq.builds }} builds</span>
      </template>
      <template v-else>
      <label>Category
        <select v-model="category"><option value="">any</option><option v-for="c in meta?.categories" :key="c" :value="c">{{ c }}</option></select>
      </label>
      <label>Count <input v-model.number="n" type="number" min="1" max="50"></label>
      <label>Min chaos <input v-model.number="minChaos" type="number" min="0"></label>
      <label>Seed <input v-model="seed" placeholder="random"></label>
      <button :disabled="busy || !meta" @click="generate">{{ busy ? 'Rolling...' : 'Generate' }}</button>
      <span v-if="usedSeed != null" class="muted">seed {{ usedSeed }}</span>
      </template>
    </header>

    <main v-if="tab === 'timeless'" class="uniques">
      <template v-if="tRes">
        <div class="top">
          <div class="summary">
            <div class="big">{{ tRes.chaos == null ? '-' : price(tRes.chaos, tRes.divChaos) }}</div>
            <table class="kv">
              <tr><th>poe.ninja typical</th><td>{{ tRes.typical == null ? '-' : price(tRes.typical, tRes.divChaos) }}</td></tr>
              <tr><th>Seed</th><td>x{{ tRes.value.seedFactor }}<span v-if="tRes.value.seedPercentile != null" class="muted"> (beats {{ (100 * tRes.value.seedPercentile).toFixed(1) }}% of random seeds)</span></td></tr>
              <tr><th>Conqueror</th><td>x{{ tRes.value.conquerorFactor }} <span class="muted">({{ tRes.conqueror }}, {{ Math.round(100 * tRes.value.conquerorShare) }}% of builds)</span></td></tr>
              <tr><th>Builds rating it top 5%</th><td>{{ tRes.value.buyers }} of {{ tRes.value.builds }}</td></tr>
              <tr v-if="tRes.value.best"><th>Best socket</th><td>near {{ tRes.value.best.near.join(', ') }}</td></tr>
            </table>
          </div>
        </div>
        <h2>Reasoning</h2>
        <ul class="why"><li v-for="(l, i) in tWhy" :key="i">{{ l }}</li></ul>
        <template v-if="tRes.value.best">
          <h2>At the best socket <label class="check muted"><input v-model="tAll" type="checkbox"> all passives in radius</label></h2>
          <table class="mods">
            <thead><tr><th>Passive</th><th></th><th>Becomes</th><th>Stats</th></tr></thead>
            <tbody>
              <tr v-for="(e, i) in tEffects" :key="i" :class="{ off: !e.used }">
                <td>{{ e.node }}<small v-if="e.used"> taken by the build</small></td>
                <td class="muted">{{ KIND[e.type] }}</td>
                <td>{{ e.replaces ? e.name : 'adds' }}</td>
                <td>{{ e.lines.join(' / ') }}<small v-if="e.was.length"> (was: {{ e.was.join(' / ') }})</small></td>
              </tr>
            </tbody>
          </table>
        </template>
        <p v-else class="muted">No socket profile: this jewel is priced on its conqueror only.</p>
      </template>
      <p v-else class="muted">Loading...</p>
    </main>
    <main v-else-if="tab === 'uniques'" class="uniques">
      <table v-if="uniq" class="mods">
        <thead><tr><th></th><th>Unique</th><th>Base</th><th>poe.ninja</th><th>Worn by builds</th><th>Foulborn</th><th>Archetypes</th></tr></thead>
        <tbody>
          <tr v-for="u in uRows" :key="u.name">
            <td class="icon"><img v-if="u.icon" :src="u.icon" alt="" loading="lazy"></td>
            <td class="uname">{{ u.name }}</td>
            <td class="muted">{{ u.base }}<small v-if="u.category"> {{ u.category }}</small></td>
            <td>{{ u.chaos == null ? '-' : price(u.chaos, uniq.divChaos) }}</td>
            <td class="share"><span class="barbg"><span class="barfg" :style="{ width: `${Math.min(100, 100 * u.share / 0.45)}%` }" /></span>{{ u.builds ? `${u.builds} (${(100 * u.share).toFixed(1)}%)` : '-' }}</td>
            <td>{{ u.foulborn || '' }}</td>
            <td class="muted">{{ u.builds ? topArch(u) : '' }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">Loading...</p>
    </main>
    <p v-if="error" class="error">{{ error }}</p>

    <main v-else-if="items.length" class="body">
      <ul class="list">
        <li v-for="(p, i) in items" :key="i" :class="{ on: p === sel }" @click="sel = p">
          <span class="name">{{ p.item.name }}<small>{{ p.item.typeLine }}</small></span>
          <span class="price">{{ price(p.fairChaos, p.c2r.divChaos) }}</span>
        </li>
      </ul>

      <section v-if="sel" class="detail">
        <div class="top">
          <ItemPopup :item="sel.item" />
          <div class="summary">
            <div class="big">{{ price(sel.fairChaos) }}</div>
            <table class="kv">
              <tr><th>C2R fair</th><td>{{ price(sel.c2r.fairChaos) }}</td></tr>
              <tr><th>Search craft cost</th><td>{{ price(sel.c2r.rawCraftChaos) }}</td></tr>
              <tr><th>Demand factor</th><td>{{ sel.c2r.demandFactor }}</td></tr>
              <tr v-if="sel.c2r.build"><th>Build demand</th><td>x{{ sel.c2r.build.mult }} ({{ pct(sel.c2r.build.score) }} vs {{ sel.c2r.build.key }} {{ pct(sel.c2r.build.ref) }})</td></tr>
              <tr><th>Archetype</th><td>{{ sel.c2r.archetype }}</td></tr>
              <tr><th>Best path</th><td>{{ sel.c2r.bestPath }}</td></tr>
            </table>
          </div>
        </div>

        <h2>Affixes</h2>
        <table class="mods">
          <thead><tr><th></th><th>Tier</th><th>Mod</th><th>Build demand</th><th>Search weight</th><th>Class</th></tr></thead>
          <tbody>
            <tr v-for="(m, i) in sel.mods" :key="i" :class="{ dead: m.dead, off: !m.target }">
              <td>{{ m.kind === 'prefix' ? 'P' : 'S' }}</td>
              <td>{{ tierText(m) }}</td>
              <td>{{ m.text }}<small v-if="m.crafted"> crafted</small><small v-if="m.fractured"> fractured</small></td>
              <td class="share"><span class="barbg"><span class="barfg" :style="{ width: pct(m.buildShare) }" /></span>{{ pct(m.buildShare) }}</td>
              <td>{{ m.searchWeight ?? '-' }}</td>
              <td>{{ m.dead ? 'dead' : m.primaryTier ?? 'not counted' }}</td>
            </tr>
          </tbody>
        </table>

        <h2>Reasoning</h2>
        <ul class="why"><li v-for="(l, i) in reasoning" :key="i">{{ l }}</li></ul>

        <h2>Craft paths</h2>
        <table class="kv paths">
          <tr v-for="(q, i) in sel.c2r.topPaths" :key="i"><th>{{ q.name }}</th><td>{{ price(q.costChaos) }}</td><td class="muted">{{ q.detail }}</td></tr>
        </table>

        <details open><summary>Price formula</summary><div v-for="(l, i) in sel.c2r.formula" :key="i" class="f">{{ l }}</div></details>
      </section>
    </main>
  </div>
</template>

<style scoped>
.lab { font-family: var(--font-body); color: var(--text); background: var(--page-bg); min-height: 100vh; font-size: 13px; }
.bar { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; padding: 12px 16px; border-bottom: 1px solid var(--panel-line); }
.tabs { display: flex; gap: 2px; margin-right: 12px; }
.tabs button { background: var(--cell-bg); border: 1px solid var(--panel-line); color: var(--text); padding: 5px 14px; cursor: pointer; font-family: var(--font-caps); font-size: 14px; }
.tabs button.on { color: var(--text-light); border-bottom-color: var(--gold); }
.check { flex-direction: row !important; align-items: center; }
.uniques { padding: 8px 16px; }
.uniques .icon img { width: 28px; height: 28px; object-fit: contain; }
.uniques .uname { color: var(--c-unique); }
.bar h1 { font-family: var(--font-caps); color: var(--text-light); font-size: 20px; margin: 0 12px 0 0; font-weight: 500; }
.bar label { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--text-muted); }
.bar select, .bar input { background: var(--input-bg); color: var(--text-bright); border: 1px solid var(--input-border); padding: 4px 6px; }
.bar input[type=number] { width: 70px; }
.bar button { background: var(--blue-bg); border: 1px solid var(--blue-border); color: var(--text-bright); padding: 5px 16px; cursor: pointer; }
.bar button:hover:not(:disabled) { background: var(--blue-hover); }
.muted { color: var(--text-muted); font-size: 11px; }
.error { color: var(--bad, #c55); padding: 0 16px; }
.body { display: grid; grid-template-columns: 300px 1fr; min-height: calc(100vh - 60px); }
.list { list-style: none; margin: 0; padding: 0; border-right: 1px solid var(--panel-line); overflow-y: auto; max-height: calc(100vh - 60px); }
.list li { display: flex; justify-content: space-between; gap: 8px; padding: 6px 12px; cursor: pointer; }
.list li:nth-child(odd) { background: var(--row-a); }
.list li:nth-child(even) { background: var(--row-b); }
.list li.on { outline: 1px solid var(--gold); outline-offset: -1px; }
.list .name { color: var(--text-light); display: flex; flex-direction: column; }
.list small { color: var(--text-muted); }
.list .price { color: var(--text-bright); white-space: nowrap; }
.detail { padding: 16px 20px; overflow-y: auto; max-height: calc(100vh - 60px); }
.top { display: flex; gap: 24px; align-items: flex-start; flex-wrap: wrap; }
.summary .big { font-size: 28px; color: var(--text-bright); margin-bottom: 8px; }
h2 { font-family: var(--font-caps); color: var(--text-light); font-size: 15px; font-weight: 500; margin: 20px 0 6px; }
.kv th { text-align: left; font-weight: normal; color: var(--text-muted); padding: 2px 12px 2px 0; }
.kv td { color: var(--text-bright); padding: 2px 12px 2px 0; }
.mods { border-collapse: collapse; width: 100%; }
.mods th { text-align: left; font-weight: normal; color: var(--text-muted); border-bottom: 1px solid var(--panel-line); padding: 3px 8px; }
.mods td { padding: 4px 8px; color: var(--text-bright); border-bottom: 1px solid var(--hairline); }
.mods tr.off td { color: var(--text-dim); }
.mods tr.dead td { text-decoration: line-through; color: var(--text-muted); }
.mods small { color: var(--text-muted); }
.share { white-space: nowrap; }
.barbg { display: inline-block; width: 80px; height: 6px; background: var(--cell-bg); margin-right: 6px; vertical-align: middle; }
.barfg { display: block; height: 100%; background: var(--gold); }
.why { margin: 0; padding-left: 18px; color: var(--text-bright); line-height: 1.6; }
.paths td.muted { color: var(--text-muted); }
details summary { cursor: pointer; color: var(--text-light); font-family: var(--font-caps); font-size: 15px; margin-top: 20px; }
.f { font-family: monospace; font-size: 11px; white-space: pre-wrap; padding-left: 8px; color: var(--text); }
</style>
