<script setup lang="ts">
// Crafting orders (preview), two ways round: order a craft (hand over a base, a crafter does the work for a fee) or craft
// for others (a client hands over base and currency, you get the reward if you reach the target). Only this page changes.
import { computed, reactive, ref } from 'vue'
import { toast } from '../../shared/session'
import Price from './Price.vue'
import { CRAFT_JOBS, MY_BASES, MY_CRAFT_ORDERS, TARGET_MODS, type CraftJob, type MyCraftOrder } from './mock'

const mode = ref<'order' | 'take'>('order')

// ---- Order a craft ----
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

// ---- Craft for others ----
const jobs = ref<CraftJob[]>([...CRAFT_JOBS])
const accepted = ref<CraftJob[]>([])
function accept(j: CraftJob) {
  jobs.value = jobs.value.filter(x => x !== j)
  accepted.value.push(j)
  toast(`Preview: ${j.client} would send you the base and currency (not real)`, 'info')
}
</script>

<template>
  <div>
    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: mode === 'order' }" @click="mode = 'order'">Order a craft</button>
      <button type="button" class="sv-chip" :class="{ active: mode === 'take' }" @click="mode = 'take'">Craft for others ({{ jobs.length }})</button>
      <span class="sv-note">{{ mode === 'order' ? 'A crafter makes it for you' : 'You craft, the client pays' }}</span>
    </div>

    <template v-if="mode === 'order'">
      <ol class="sv-steps">
        <li>Pick a base from your stash and the mods you want.</li>
        <li>Pay the materials and the crafter's fee up front.</li>
        <li>Get the item back in 5 to 30 minutes. A craft can miss.</li>
      </ol>

      <form class="co-form" @submit.prevent="placeOrder">
        <label>Base
          <select v-model="form.base" class="sv-select"><option v-for="b in MY_BASES" :key="b">{{ b }}</option></select>
        </label>
        <label v-for="(_, i) in form.targets" :key="i">{{ i === 0 ? 'Mod I want' : 'and (optional)' }}
          <select v-model="form.targets[i]" class="sv-select">
            <option v-if="i > 0" value="">(none)</option>
            <option v-for="m in TARGET_MODS" :key="m" :value="m">{{ m }}</option>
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
            <td>{{ o.base }}</td>
            <td><ul class="sv-mods"><li v-for="m in o.targets" :key="m">{{ m }}</li></ul></td>
            <td><Price :amount="o.feeChaos" /></td>
            <td :class="o.status === 'done' ? 'sv-good' : o.status === 'failed' ? 'sv-warn' : ''">
              {{ STATUS[o.status] }}<div v-if="o.crafter" class="sv-muted">{{ o.crafter }}{{ o.leftMin ? ` · about ${o.leftMin} min left` : '' }}</div>
            </td>
            <td><button v-if="o.status === 'waiting'" type="button" class="sv-btn sec" @click="orders = orders.filter(x => x !== o)">Cancel</button></td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-else>
      <ol class="sv-steps">
        <li>Pick a job: the client gives you the base and the currency.</li>
        <li>Craft it in game with exactly that currency.</li>
        <li>Hit the target and keep the reward. Miss and the client keeps the item.</li>
      </ol>

      <template v-if="accepted.length">
        <h3 class="sv-h3">Jobs you took</h3>
        <table class="sv-table">
          <tbody>
            <tr v-for="j in accepted" :key="j.id">
              <td>{{ j.base }}<div class="sv-muted">for {{ j.client }}</div></td>
              <td><ul class="sv-mods"><li v-for="m in j.targets" :key="m">{{ m }}</li></ul></td>
              <td>reward <Price :amount="j.rewardChaos" /></td>
              <td class="sv-muted">materials are in your stash tab "Craft jobs"</td>
            </tr>
          </tbody>
        </table>
        <h3 class="sv-h3">Open jobs</h3>
      </template>

      <div v-if="!jobs.length" class="sv-empty">No open jobs right now.</div>
      <div v-else class="sv-grid">
        <article v-for="j in jobs" :key="j.id" class="sv-card">
          <div class="co-head"><span class="co-base">{{ j.base }}</span><span class="sv-muted">{{ j.client }}</span></div>
          <div class="sv-muted">Target</div>
          <ul class="sv-mods"><li v-for="m in j.targets" :key="m">{{ m }}</li></ul>
          <div class="co-facts">
            <div><span class="sv-muted">You get to use</span> {{ j.materials }} <span class="sv-muted">(about <Price :amount="j.materialsChaos" />)</span></div>
            <div><span class="sv-muted">Chance to hit</span> about {{ j.chancePct }}% · <span class="sv-muted">time</span> {{ j.minutes }} min</div>
          </div>
          <div class="ab-buy">
            <span class="sv-muted">Reward</span> <Price :amount="j.rewardChaos" />
            <button type="button" class="sv-btn" @click="accept(j)">Take job</button>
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
