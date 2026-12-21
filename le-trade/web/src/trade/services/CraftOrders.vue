<script setup lang="ts">
// Crafting orders, two ways round. Craft for others (in game): take a job, craft the item with your own currency and hand
// it in from your stash or bag before the time runs out; the client pays into Faustus's Earnings. Order a craft (a
// crafter does it for you) is work in progress: sample data, nothing is booked.
import { computed, reactive, ref } from 'vue'
import { toast } from '../../shared/session'
import { trMod, trName } from '../../i18n/data'
import Price from './Price.vue'
import { MY_BASES, MY_CRAFT_ORDERS, TARGET_MODS, type MyCraftOrder } from './mock'
import { act, minutesLeft, type Craft, type Svc } from './svc'

const props = defineProps<{ svc: Svc }>()
const emit = defineEmits<{ changed: [] }>()
const mode = ref<'order' | 'take'>('take')

// ---- Order a craft (WIP: sample data) ----
const FEE = 0.15
const form = reactive({ base: MY_BASES[0], targets: [TARGET_MODS[0], '', ''] })
const picked = computed(() => form.targets.filter(Boolean))
// shortcut: preview estimate only (each extra target mod roughly triples the cost), until C2R prices the order.
const estimate = computed(() => Math.round(25 * Math.pow(3, Math.max(0, picked.value.length - 1))))
const fee = computed(() => Math.max(5, Math.round(estimate.value * FEE)))
const orders = ref<MyCraftOrder[]>([...MY_CRAFT_ORDERS])
function placeOrder() {
  if (!picked.value.length) { toast('Pick at least one mod you want', 'error'); return }
  orders.value.unshift({ id: String(Date.now()), base: form.base, targets: [...picked.value], feeChaos: fee.value, status: 'waiting' })
  toast('Preview: your order would now wait for a crafter (not placed)', 'info')
}
const STATUS: Record<MyCraftOrder['status'], string> = { waiting: 'Waiting for a crafter', crafting: 'Being crafted', done: 'Done: in your stash', failed: 'Missed: base back in your stash' }
/** "Titan Greaves (ilvl 84)" -> Chinese base type plus item level. */
function baseLabel(raw: string): string {
  const m = /^(.*) \(ilvl (\d+)\)$/.exec(raw)
  return m ? `${trName(m[1])}（物品等级 ${m[2]}）` : trName(raw)
}

// ---- Craft for others ----
const busy = ref(false)
const pick = reactive<Record<string, number>>({})
const accepted = computed(() => props.svc.crafts.filter(c => c.status === 'accepted'))
const open = computed(() => props.svc.crafts.filter(c => c.status !== 'accepted'))
async function run(path: string, body?: unknown) {
  busy.value = true
  try { if (await act(path, body)) emit('changed') } finally { busy.value = false }
}
const accept = (c: Craft) => run(`/crafts/${c.id}/accept`)
const handIn = (c: Craft) => run(`/crafts/${c.id}`, { itemId: pick[c.id] ?? c.candidates[0]?.itemId })
</script>

<template>
  <div>
    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: mode === 'take' }" @click="mode = 'take'">Craft for others ({{ open.length }})</button>
      <button type="button" class="sv-chip" :class="{ active: mode === 'order' }" @click="mode = 'order'">Order a craft <span class="sv-wip">WIP</span></button>
      <span class="sv-note">{{ mode === 'order' ? 'A crafter makes it for you' : 'You craft, the client pays' }}</span>
    </div>

    <template v-if="mode === 'order'">
      <div class="sv-empty">Work in progress: this part comes later. What you see below is sample data; nothing is ordered or paid.</div>
      <ol class="sv-steps">
        <li>Pick a base from your stash and the mods you want.</li>
        <li>Pay the materials and the crafter's fee up front.</li>
        <li>Get the item back in 5 to 30 minutes. A craft can miss.</li>
      </ol>

      <form class="co-form" @submit.prevent="placeOrder">
        <label>Base
          <select v-model="form.base" class="sv-select"><option v-for="b in MY_BASES" :key="b" :value="b">{{ baseLabel(b) }}</option></select>
        </label>
        <label v-for="(_, i) in form.targets" :key="i">{{ i === 0 ? 'Mod I want' : 'and (optional)' }}
          <select v-model="form.targets[i]" class="sv-select">
            <option v-if="i > 0" value="">(none)</option>
            <option v-for="m in TARGET_MODS" :key="m" :value="m">{{ trMod(m) ?? m }}</option>
          </select>
        </label>
        <div class="co-cost">
          <div>Materials about <Price :amount="estimate" /></div>
          <div>Crafter's fee <Price :amount="fee" /> <span class="sv-muted">({{ Math.round(FEE * 100) }}%)</span></div>
          <div class="co-total">You pay <Price :amount="estimate + fee" /></div>
        </div>
        <button type="submit" class="sv-btn">Place order</button>
      </form>

      <h3 class="sv-h3">Your orders</h3>
      <div v-if="!orders.length" class="sv-empty">No orders yet.</div>
      <table v-else class="sv-table">
        <thead><tr><th>Base</th><th>Wanted mods</th><th>Fee</th><th>Status</th><th /></tr></thead>
        <tbody>
          <tr v-for="o in orders" :key="o.id">
            <td>{{ baseLabel(o.base) }}</td>
            <td><ul class="sv-mods"><li v-for="m in o.targets" :key="m">{{ m }}</li></ul></td>
            <td><Price :amount="o.feeChaos" /></td>
            <td :class="o.status === 'done' ? 'sv-good' : o.status === 'failed' ? 'sv-warn' : ''">
              {{ STATUS[o.status] }}<div v-if="o.crafter" class="sv-muted">{{ o.crafter }}<template v-if="o.leftMin"> · 约剩 {{ o.leftMin }} 分钟</template></div>
            </td>
            <td><button v-if="o.status === 'waiting'" type="button" class="sv-btn sec" @click="orders = orders.filter(x => x !== o)">Cancel</button></td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-else>
      <ol class="sv-steps">
        <li>Take a job: the clock starts.</li>
        <li>Craft the item in game with your own currency.</li>
        <li>Hand it in before the time runs out and the client pays. Too late: nothing.</li>
      </ol>

      <template v-if="accepted.length">
        <h3 class="sv-h3">Your job</h3>
        <table class="sv-table">
          <tbody>
            <tr v-for="j in accepted" :key="j.id">
              <td>{{ j.base }} <span class="sv-muted">(ilvl {{ j.ilvl }})</span><div class="sv-muted">for {{ j.client }}</div></td>
              <td><ul class="sv-mods"><li v-for="m in j.mods" :key="m.trade">{{ m.text }}</li></ul></td>
              <td>reward <Price :amount="j.rewardChaos" /></td>
              <td class="sv-warn">{{ minutesLeft(j.due ?? 0) }} min left</td>
              <td>
                <select v-if="j.candidates.length > 1" v-model.number="pick[j.id]" class="sv-select">
                  <option v-for="c in j.candidates" :key="c.itemId" :value="c.itemId">{{ c.name }} ({{ c.where }})</option>
                </select>
                <span v-else-if="j.candidates.length" class="sv-muted">{{ j.candidates[0].name }} ({{ j.candidates[0].where }})</span>
                <span v-else class="sv-muted">no item reaches the target yet</span>
              </td>
              <td><button type="button" class="sv-btn" :disabled="busy || !j.candidates.length" @click="handIn(j)">Hand in</button></td>
            </tr>
          </tbody>
        </table>
        <h3 class="sv-h3">Open jobs</h3>
      </template>

      <div v-if="!open.length" class="sv-empty">No open jobs right now.</div>
      <div v-else class="sv-grid">
        <article v-for="j in open" :key="j.id" class="sv-card">
          <div class="co-head"><span class="co-base">{{ j.base }}</span><span class="sv-muted">{{ j.client }}</span></div>
          <div class="sv-muted">{{ trName(j.slot) }}, item level {{ j.ilvl }} or more useful. Target:</div>
          <ul class="sv-mods"><li v-for="m in j.mods" :key="m.trade">{{ m.text }}</li></ul>
          <div class="co-facts">
            <div><span class="sv-muted">Time once taken</span> {{ j.minutes }} min</div>
            <div v-if="j.status === 'failed'" class="sv-warn">You missed it before: take it again for a new try.</div>
          </div>
          <div class="ab-buy">
            <span class="sv-muted">Reward</span> <Price :amount="j.rewardChaos" />
            <button type="button" class="sv-btn" :disabled="busy || !!accepted.length" :title="accepted.length ? 'Finish your current job first' : 'Take this job'" @click="accept(j)">Take job</button>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<style>
.co-form { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; padding: 10px 12px; background: rgba(15, 14, 12, 0.7); border: 1px solid #5c4824; }
.co-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #9c8a6c; }
.co-cost { display: flex; flex-direction: column; gap: 2px; padding: 4px 10px; font-size: 13px; color: var(--text); border-left: 1px solid #383024; }
.co-total { font-family: var(--font-caps); font-size: 15px; color: #f0d799; }
.co-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.co-base { font: 16px var(--font-caps); color: #f0d799; }
.co-facts { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--text-light); }
</style>
