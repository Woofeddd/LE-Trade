<script setup lang="ts">
// Wanted board (preview): what players want to buy, items and bulk, with what they pay. Sell to a request in one click,
// or post your own request so sellers come to you. Actions here only change this page.
import { computed, reactive, ref } from 'vue'
import { toast } from '../../shared/session'
import Price from './Price.vue'
import { WANTED_BULK, WANTED_ITEMS, type WantedBulk, type WantedItem } from './mock'

const kind = ref<'items' | 'bulk'>('items')
const canFillOnly = ref(false)
const items = ref([...WANTED_ITEMS])
const bulk = ref([...WANTED_BULK])
const shownItems = computed(() => items.value.filter(w => !canFillOnly.value || w.canFill).sort((a, b) => Number(b.canFill) - Number(a.canFill) || a.expiresMin - b.expiresMin))
const shownBulk = computed(() => bulk.value.filter(w => !canFillOnly.value || w.have > 0))

function sellItem(w: WantedItem) {
  items.value = items.value.filter(x => x !== w)
  toast(`Preview: sold your matching ${w.slot.toLowerCase()} to ${w.buyer} for ${w.maxChaos} Chaos (not real)`, 'info')
}
function sellBulk(w: WantedBulk) {
  const n = Math.min(w.have, w.amount)
  w.amount -= n; w.have -= n
  toast(`Preview: sold ${n} × ${w.what} to ${w.buyer} for ${+(n * w.eachChaos).toFixed(1)} Chaos (not real)`, 'info')
}

const SLOTS = ['Helmet', 'Body Armour', 'Gloves', 'Boots', 'Belt', 'Amulet', 'Ring', 'Weapon', 'Shield', 'Quiver', 'Jewel']
const posting = ref(false)
const form = reactive({ slot: 'Boots', mods: '', maxChaos: 50, hours: 1 })
const mine = ref<{ slot: string; mods: string[]; maxChaos: number; hours: number }[]>([])
function post() {
  const mods = form.mods.split('\n').map(s => s.trim()).filter(Boolean)
  if (!mods.length) { toast('Write at least one mod you want, one per line', 'error'); return }
  mine.value.push({ slot: form.slot, mods, maxChaos: form.maxChaos, hours: form.hours })
  posting.value = false; form.mods = ''
  toast('Preview: your request would now be visible to sellers (not posted)', 'info')
}
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Find a request that matches something you have.</li>
      <li>Click Sell: the buyer pays the price shown, at once.</li>
      <li>Or post your own request and let sellers come to you.</li>
    </ol>

    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: kind === 'items' }" @click="kind = 'items'">Items ({{ items.length }})</button>
      <button type="button" class="sv-chip" :class="{ active: kind === 'bulk' }" @click="kind = 'bulk'">Bulk ({{ bulk.length }})</button>
      <label class="sv-check"><input v-model="canFillOnly" type="checkbox"> Only what I can sell now</label>
      <button type="button" class="sv-btn sec wb-post" @click="posting = !posting">{{ posting ? 'Cancel' : 'Post a request' }}</button>
    </div>

    <form v-if="posting" class="wb-form" @submit.prevent="post">
      <label>I want a
        <select v-model="form.slot" class="sv-select"><option v-for="s in SLOTS" :key="s">{{ s }}</option></select>
      </label>
      <label class="wb-mods">with these mods (one per line)
        <textarea v-model="form.mods" class="sv-input" rows="3" placeholder="+70 to maximum Life&#10;25% increased Movement Speed" />
      </label>
      <label>I pay up to (Chaos)
        <input v-model.number="form.maxChaos" class="sv-input" type="number" min="1">
      </label>
      <label>for
        <select v-model.number="form.hours" class="sv-select"><option :value="1">1 hour</option><option :value="3">3 hours</option><option :value="12">12 hours</option></select>
      </label>
      <button type="submit" class="sv-btn">Post</button>
    </form>

    <template v-if="mine.length">
      <h3 class="sv-h3">Your requests</h3>
      <table class="sv-table">
        <tbody>
          <tr v-for="(r, i) in mine" :key="i">
            <td>{{ r.slot }}</td>
            <td><ul class="sv-mods"><li v-for="m in r.mods" :key="m">{{ m }}</li></ul></td>
            <td>up to <Price :amount="r.maxChaos" /></td>
            <td class="sv-muted">open for {{ r.hours }} h · no seller yet</td>
            <td><button type="button" class="sv-btn sec" @click="mine.splice(i, 1)">Cancel</button></td>
          </tr>
        </tbody>
      </table>
      <h3 class="sv-h3">Requests from others</h3>
    </template>

    <template v-if="kind === 'items'">
      <div v-if="!shownItems.length" class="sv-empty">Nothing you own matches a request right now.</div>
      <table v-else class="sv-table">
        <thead><tr><th>Wanted</th><th>Mods</th><th>Pays</th><th>Buyer</th><th>Ends in</th><th /></tr></thead>
        <tbody>
          <tr v-for="w in shownItems" :key="w.id" :class="{ dim: !w.canFill }">
            <td><b>{{ w.slot }}</b><div v-if="w.base" class="sv-muted">{{ w.base }}</div></td>
            <td><ul class="sv-mods"><li v-for="m in w.mods" :key="m">{{ m }}</li></ul></td>
            <td><Price :amount="w.maxChaos" /></td>
            <td>{{ w.buyer }}</td>
            <td class="sv-muted">{{ w.expiresMin }} min</td>
            <td>
              <button type="button" class="sv-btn" :disabled="!w.canFill" :title="w.canFill ? 'You have a matching item in your stash' : 'Nothing in your stash matches'" @click="sellItem(w)">
                {{ w.canFill ? 'Sell' : 'No match' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-else>
      <div v-if="!shownBulk.length" class="sv-empty">You have none of the wanted bulk items.</div>
      <table v-else class="sv-table">
        <thead><tr><th>Wanted</th><th>Amount</th><th>Pays each</th><th>vs market</th><th>You have</th><th>Buyer</th><th>Ends in</th><th /></tr></thead>
        <tbody>
          <tr v-for="w in shownBulk" :key="w.id" :class="{ dim: !w.have }">
            <td><b>{{ w.what }}</b></td>
            <td>{{ w.amount.toLocaleString('en-US') }}</td>
            <td><Price :amount="w.eachChaos" /></td>
            <td :class="w.eachChaos >= w.marketEachChaos ? 'sv-good' : 'sv-warn'">{{ w.eachChaos >= w.marketEachChaos ? 'at market' : `${Math.round(100 * (1 - w.eachChaos / w.marketEachChaos))}% below` }}</td>
            <td>{{ w.have.toLocaleString('en-US') }}</td>
            <td>{{ w.buyer }}</td>
            <td class="sv-muted">{{ w.expiresMin }} min</td>
            <td>
              <button type="button" class="sv-btn" :disabled="!w.have || !w.amount" @click="sellBulk(w)">
                {{ w.have && w.amount ? `Sell ${Math.min(w.have, w.amount)}` : 'None to sell' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>

<style>
.wb-post { margin-left: auto; }
.wb-form { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 12px; background: rgba(15, 14, 12, 0.7); border: 1px solid #5c4824; }
.wb-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #9c8a6c; }
.wb-form .wb-mods { flex: 1 1 280px; }
.wb-form textarea { resize: vertical; font-family: inherit; }
.wb-form input[type=number] { width: 90px; }
</style>
