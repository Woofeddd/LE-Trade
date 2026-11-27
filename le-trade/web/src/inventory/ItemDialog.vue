<script setup lang="ts">
// Clicking an owned item: its tooltip plus what can be done with it.
// Bag / Purchases / equipped items: Fair Value, list for sale, equip (per fitting slot) or unequip, and what
// equipping would change. Shop items (own Listings): remove the listing. A Listing from the Merchant Tab in game (LE mode,
// ADR 0005) is changed only in game: it shows how long it has waited and its Fair Value. In LE mode selling is in game.
import { computed, nextTick, onMounted, ref } from 'vue'
import { api, profileUrl, type ApiItem, type ItemValue, type Profile } from '../shared/api'
import ItemPopup from '../shared/ItemPopup.vue'
import { refresh, session, toast } from '../shared/session'
import { SLOT_NAMES } from './slots'

const props = defineProps<{ item: ApiItem; listing: boolean; currencies: { id: string; text: string }[]; rates: Record<string, number> }>()
const emit = defineEmits<{ close: []; changed: [] }>()

const value = ref<ItemValue | null>(null)
/** The Listing behind a Shop item (loaded for listings): its Merchant Tab place, when it was listed, its Fair Value. */
const listed = ref<Profile['listings'][number] | null>(null)
const loadedListing = ref(false)
/** LE mode: the market is connected to the game; selling goes through Faustus's Manage Shop. */
const inGame = computed(() => !!session.state?.game)
const amount = ref('')
const currency = ref('chaos')
const busy = ref(false)
const amountInput = ref<HTMLInputElement>()

// The listing note is shown below as "Listed: …", not in the tooltip.
const popupItem = computed<ApiItem>(() => ({ ...props.item, note: undefined }))

onMounted(async () => {
  if (props.listing) {
    try { listed.value = (await api<Profile>('GET', profileUrl(session.profile))).listings.find(x => x.item.id === props.item.id) ?? null } catch { /* the plain view */ }
    loadedListing.value = true
    return
  }
  try {
    const v = await api<ItemValue>('GET', profileUrl(session.profile, `/items/${props.item.id}/value`))
    value.value = v
    amount.value = String(v.price.amount)
    currency.value = v.price.currency
    await nextTick()
    amountInput.value?.focus()
    amountInput.value?.select()
  } catch (e) { toast((e as Error).message, 'error'); emit('close') }
})

const rateHint = (id: string) => (props.rates[id] && id !== 'chaos' ? ` (${Math.round(props.rates[id])}c)` : '')
const fmtMin = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`)
/** "3 h", "2 days": how long a Listing has waited. */
const fmtSince = (at: number) => { const m = (Date.now() - at) / 60_000; return m < 60 * 24 ? fmtMin(Math.max(1, m)) : `${Math.floor(m / 60 / 24)} day${m >= 2 * 60 * 24 ? 's' : ''}` }
const equipSlots = computed(() => {
  const v = value.value
  if (!v || v.equipped) return []
  return [...new Set(v.slots)]
})

async function act(job: () => Promise<string>) {
  if (busy.value) return
  busy.value = true
  try { toast(await job()); emit('changed'); emit('close'); void refresh() } catch (e) { toast((e as Error).message, 'error') } finally { busy.value = false }
}

const name = () => [props.item.name, props.item.typeLine].filter(Boolean).join(' ')

function list() {
  // Prices are whole numbers, as in game; v-model on a number field may already hold a number.
  const n = Number(String(amount.value).replace(',', '.'))
  if (!(n > 0)) { toast('Enter a price', 'error'); return }
  if (!Number.isInteger(n)) { toast('Prices are whole numbers (e.g. 3 divine or 450 chaos)', 'error'); return }
  void act(async () => {
    const r = await api<{ expectedMinutes: number | null }>('POST', profileUrl(session.profile, '/listings'), { itemId: props.item.id, price: { amount: n, currency: currency.value } })
    // null: no buyer expected at this price at this point of the league (the listing will only expire).
    return `Listed ${name()}` + (r.expectedMinutes == null ? ' – no buyer expected at this price right now' : ` – expected sale in ~${fmtMin(r.expectedMinutes)}`)
  })
}
function equip(slot: string | null) {
  void act(async () => {
    await api('POST', profileUrl(session.profile, '/equip'), { itemId: props.item.id, slot })
    return slot === null ? `Unequipped ${name()}` : `Equipped ${name()}`
  })
}
function unlist() {
  void act(async () => {
    const p = await api<Profile>('GET', profileUrl(session.profile))
    const l = p.listings.find(x => x.item.id === props.item.id)
    if (!l) throw new Error('Listing not found (maybe already sold)')
    await api('DELETE', profileUrl(session.profile, `/listings/${l.id}`))
    return 'Listing removed, item returned'
  })
}
</script>

<template>
  <div class="modal-backdrop" @mousedown.self="emit('close')" @keydown.esc="emit('close')">
    <div class="dlg" tabindex="-1" @keydown.esc="emit('close')">
      <ItemPopup :item="popupItem" />
      <div class="dlg-body">
        <template v-if="listing && listed?.game">
          <div><span class="dlg-label">Listed: </span><span class="dlg-value">{{ listed.game.note }}</span></div>
          <div><span class="dlg-label">Waiting: </span><span class="dlg-value">{{ fmtSince(listed.indexedAt) }}</span></div>
          <div><span class="dlg-label">Fair Value: </span><span class="dlg-value">{{ Math.round(listed.fairValueChaos) }} Chaos Orb</span></div>
          <div class="dlg-hint">In your Merchant Tab ({{ listed.game.character }}, {{ listed.game.league }}). It never expires and sells while you are offline;
            change its price or take it out at Faustus → Manage Shop in game.</div>
          <div class="dlg-buttons">
            <button type="button" class="btn" @click="emit('close')">Close</button>
          </div>
        </template>
        <template v-else-if="listing && inGame && loadedListing && !listed">
          <div class="dlg-hint">In your Merchant Tab, but <b>not listed</b>: it has no price LE.trade reads. Set one at Faustus → Manage Shop
            (e.g. ~b/o 3 divine); then it appears on LE.trade.</div>
          <div class="dlg-buttons">
            <button type="button" class="btn" @click="emit('close')">Close</button>
          </div>
        </template>
        <template v-else-if="listing">
          <div><span class="dlg-label">Listed: </span><span class="dlg-value">{{ item.note }}</span></div>
          <div class="dlg-hint">Simulated buyers take it after a while; unsold listings expire after 24 h</div>
          <div class="dlg-buttons">
            <button type="button" class="btn btn-brown" :disabled="busy" @click="unlist">Remove listing</button>
            <button type="button" class="btn" @click="emit('close')">Cancel</button>
          </div>
        </template>
        <template v-else-if="value">
          <div><span class="dlg-label">Fair Value: </span><span class="dlg-value">{{ value.fairValueChaos }} Chaos Orb</span></div>
          <div v-if="value.equipped" class="dlg-hint">Equipped: {{ SLOT_NAMES[value.equipped] ?? value.equipped }}</div>
          <div v-if="inGame" class="dlg-hint">Sell in game: Faustus → Manage Shop, put it in your Merchant Tab with a price (e.g. ~price 3 divine).</div>
          <div v-else class="dlg-row">
            <input ref="amountInput" v-model="amount" class="field dlg-amount" type="number" min="1" step="1" inputmode="numeric" @keydown.enter="list">
            <select v-model="currency" class="field">
              <option v-for="c in currencies" :key="c.id" :value="c.id">{{ c.text }}{{ rateHint(c.id) }}</option>
            </select>
          </div>
          <div class="dlg-hint">{{ inGame ? 'The closer to Fair Value, the faster it sells' : 'List for sale – the closer to Fair Value, the faster it sells' }}</div>
          <div v-for="c in value.compare.filter(x => x.changes.length)" :key="c.slot" class="dlg-compare">
            <div class="dlg-label">If equipped<template v-if="value.compare.length > 1"> ({{ SLOT_NAMES[c.slot] ?? c.slot }})</template><template v-if="c.replaces">, replacing {{ c.replaces }}</template>:</div>
            <div v-for="x in c.changes" :key="x.stat" class="dlg-delta" :class="x.after > x.now ? 'up' : 'down'">
              {{ x.after > x.now ? '+' : '' }}{{ x.after - x.now }} {{ x.stat }} <span class="dlg-hint">({{ x.now }} → {{ x.after }})</span>
            </div>
          </div>
          <div class="dlg-buttons">
            <button v-if="!inGame" type="button" class="btn btn-brown" :disabled="busy" @click="list">List for sale</button>
            <button v-if="value.equipped" type="button" class="btn" :disabled="busy" @click="equip(null)">Unequip</button>
            <button v-for="s in equipSlots" :key="s" type="button" class="btn" :disabled="busy" @click="equip(s)">
              {{ s === 'Flask' || equipSlots.length === 1 ? 'Equip' : 'Equip ' + (SLOT_NAMES[s] ?? s) }}
            </button>
            <button type="button" class="btn" @click="emit('close')">Cancel</button>
          </div>
        </template>
        <div v-else class="dlg-hint">Loading…</div>
      </div>
    </div>
  </div>
</template>

<style>
.dlg { width: 400px; max-width: 95vw; max-height: 92vh; overflow-y: auto; outline: none; border: 1px solid #3b3428; box-shadow: 0 10px 40px #000; background: #000; }
.dlg-body { padding: 4px 14px 14px; text-align: center; font-family: var(--font-caps); font-size: 15px; color: var(--text); background: rgba(0, 0, 0, 0.95); }
.dlg-label { color: var(--text-dim); }
.dlg-value { color: #fff; }
.dlg-row { display: flex; gap: 6px; justify-content: center; margin: 10px 0 4px; }
.dlg-amount { width: 100px; text-align: right; }
.dlg-hint { font-size: 13px; color: var(--text-dim); }
.dlg-compare { margin-top: 10px; text-align: left; }
.dlg-delta { font-size: 14px; }
.dlg-delta.up { color: var(--c-mod); }
.dlg-delta.down { color: #d0574e; }
.dlg-buttons { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; margin-top: 14px; }
.dlg-buttons .btn { min-width: 96px; }
</style>
