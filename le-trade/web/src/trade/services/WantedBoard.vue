<script setup lang="ts">
// Wanted board: what simulated buyers want, items and bulk, and what they pay. A matching item from your stash or bag (or
// the amount from your stash) is handed in at once in game; the pay goes to Faustus's Earnings.
import { computed, reactive, ref } from 'vue'
import Price from './Price.vue'
import { act, minutesLeft, type Bulk, type Svc, type Wanted } from './svc'

const props = defineProps<{ svc: Svc }>()
const emit = defineEmits<{ changed: [] }>()
const kind = ref<'items' | 'bulk'>('items')
const canFillOnly = ref(false)
const busy = ref(false)
/** The item picked per request (the first that fills it by default). */
const pick = reactive<Record<string, number>>({})
const shownItems = computed(() => props.svc.wanted.filter(w => !canFillOnly.value || w.candidates.length)
  .sort((a, b) => Number(!!b.candidates.length) - Number(!!a.candidates.length) || b.payChaos - a.payChaos))
const shownBulk = computed(() => props.svc.bulk.filter(w => !canFillOnly.value || w.have > 0))

async function run(path: string, body?: unknown) {
  busy.value = true
  try { if (await act(path, body)) emit('changed') } finally { busy.value = false }
}
const sellItem = (w: Wanted) => run(`/wanted/${w.id}`, { itemId: pick[w.id] ?? w.candidates[0]?.itemId })
const sellBulk = (w: Bulk) => run(`/bulk/${w.id}`)
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Find a request that matches something you have.</li>
      <li>Hand it in: the item leaves your stash or bag in game.</li>
      <li>The buyer pays at once into Faustus's Earnings.</li>
    </ol>

    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: kind === 'items' }" @click="kind = 'items'">Items ({{ svc.wanted.length }})</button>
      <button type="button" class="sv-chip" :class="{ active: kind === 'bulk' }" @click="kind = 'bulk'">Bulk ({{ svc.bulk.length }})</button>
      <label class="sv-check"><input v-model="canFillOnly" type="checkbox"> Only what I can sell now</label>
      <button type="button" class="sv-btn sec wb-post" disabled title="Posting your own request comes later">Post a request <span class="sv-wip">WIP</span></button>
    </div>

    <template v-if="kind === 'items'">
      <div v-if="!shownItems.length" class="sv-empty">Nothing you own matches a request right now.</div>
      <table v-else class="sv-table">
        <thead><tr><th>Wanted</th><th>Mods</th><th>Pays</th><th>Buyer</th><th>Ends in</th><th>Your item</th><th /></tr></thead>
        <tbody>
          <tr v-for="w in shownItems" :key="w.id" :class="{ dim: !w.candidates.length }">
            <td><b>{{ w.slot }}</b><div v-if="w.base" class="sv-muted">{{ w.base }}</div></td>
            <td><ul class="sv-mods"><li v-for="m in w.mods" :key="m.trade">{{ m.text }}</li></ul></td>
            <td><Price :amount="w.payChaos" /></td>
            <td>{{ w.buyer }}</td>
            <td class="sv-muted">{{ minutesLeft(w.expiresAt) }} min</td>
            <td>
              <select v-if="w.candidates.length > 1" v-model.number="pick[w.id]" class="sv-select">
                <option v-for="c in w.candidates" :key="c.itemId" :value="c.itemId">{{ c.name }} ({{ c.where }})</option>
              </select>
              <span v-else-if="w.candidates.length" class="sv-muted">{{ w.candidates[0].name }} ({{ w.candidates[0].where }})</span>
              <span v-else class="sv-muted">none matches</span>
            </td>
            <td>
              <button type="button" class="sv-btn" :disabled="busy || !w.candidates.length" @click="sellItem(w)">{{ w.candidates.length ? 'Hand in' : 'No match' }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-else>
      <div v-if="!shownBulk.length" class="sv-empty">You have none of the wanted bulk items.</div>
      <table v-else class="sv-table">
        <thead><tr><th>Wanted</th><th>Still wanted</th><th>Pays each</th><th>vs market</th><th>In your stash</th><th>Buyer</th><th>Ends in</th><th /></tr></thead>
        <tbody>
          <tr v-for="w in shownBulk" :key="w.id" :class="{ dim: !w.have }">
            <td><b>{{ w.what }}</b></td>
            <td>{{ w.amount.toLocaleString('en-US') }}</td>
            <td><Price :amount="w.eachChaos" /></td>
            <td :class="w.eachChaos >= w.marketEachChaos ? 'sv-good' : 'sv-warn'">{{ w.eachChaos >= w.marketEachChaos ? 'at market' : `${Math.round(100 * (1 - w.eachChaos / w.marketEachChaos))}% below` }}</td>
            <td>{{ w.have.toLocaleString('en-US') }}</td>
            <td>{{ w.buyer }}</td>
            <td class="sv-muted">{{ minutesLeft(w.expiresAt) }} min</td>
            <td>
              <button type="button" class="sv-btn" :disabled="busy || !w.have" @click="sellBulk(w)">
                {{ w.have ? `Hand in ${Math.min(w.have, w.amount)}` : 'None to sell' }}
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
</style>
