<script setup lang="ts">
// Services tab: rent aura bots, sell to Wanted requests, take crafting jobs, kill bosses for others. Carried out in game
// (le-trade-bridge): rewards go to Faustus's Earnings. One sub-tab per service; each says in one line what it does and
// how it works in three steps.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '../../shared/Icon.vue'
import { session } from '../../shared/session'
import { trServiceError } from '../../i18n/server'
import { load as fetchServices, type Svc } from './svc'
import AuraBots from './AuraBots.vue'
import WantedBoard from './WantedBoard.vue'
import CraftOrders from './CraftOrders.vue'
import BossOrders from './BossOrders.vue'

export type ServiceTab = 'bots' | 'wanted' | 'crafting' | 'bosses'
const TABS: { id: ServiceTab; label: string; line: string }[] = [
  { id: 'bots', label: 'Aura bots', line: 'Rent a support character that follows you and buffs you.' },
  { id: 'wanted', label: 'Wanted', line: 'Players post what they want to buy. Sell to them directly.' },
  { id: 'crafting', label: 'Crafting orders', line: 'Have an item crafted, or craft for others and earn a fee.' },
  { id: 'bosses', label: 'Boss kills', line: 'Kill a boss with clients in your party and get paid.' },
]

const props = defineProps<{ sub?: string }>()
const tab = ref<ServiceTab>(TABS.some(t => t.id === props.sub) ? props.sub as ServiceTab : 'bots')
watch(() => props.sub, s => { if (TABS.some(t => t.id === s)) tab.value = s as ServiceTab })

const svc = ref<Svc | null>(null)
const error = ref('')
async function load() {
  if (!session.profile) { error.value = 'Sign in with your character to use the Services.'; return }
  try { svc.value = await fetchServices(); error.value = '' }
  catch (e) { error.value = trServiceError((e as Error).message) }
}
// The stash snapshot changes while playing (what can be handed in), the bots' and jobs' time runs.
let timer = 0
onMounted(() => { void load(); timer = window.setInterval(load, 10_000) })
onBeforeUnmount(() => clearInterval(timer))
watch(() => session.profile, () => void load())

function open(t: ServiceTab) {
  tab.value = t
  history.replaceState(null, '', `/trade/services/${t}`)
}
</script>

<template>
  <section class="sv-wrap">
    <header class="sv-header">
      <div class="sv-title-row">
        <Icon name="scroll" class="sv-title-icon" />
        <h2 class="sv-title">Services</h2>
        <span v-if="svc" class="sv-preview">In game as {{ svc.character }} · rewards go to Faustus's Earnings</span>
      </div>
      <nav class="sv-tabs">
        <button v-for="t in TABS" :key="t.id" type="button" class="sv-tab" :class="{ active: tab === t.id }" @click="open(t.id)">
          <span class="sv-tab-label">{{ t.label }}</span>
          <span class="sv-tab-line">{{ t.line }}</span>
        </button>
      </nav>
    </header>

    <div v-if="error" class="sv-empty">{{ error }}</div>
    <template v-else-if="svc">
      <AuraBots v-if="tab === 'bots'" :svc="svc" @changed="load" />
      <WantedBoard v-else-if="tab === 'wanted'" :svc="svc" @changed="load" />
      <CraftOrders v-else-if="tab === 'crafting'" :svc="svc" @changed="load" />
      <BossOrders v-else :svc="svc" @changed="load" />

      <template v-if="svc.history.length">
        <h3 class="sv-h3">Recent</h3>
        <table class="sv-table">
          <tbody>
            <tr v-for="h in svc.history" :key="h.id + h.at">
              <td class="sv-muted">{{ new Date(h.at).toLocaleTimeString() }}</td>
              <td>{{ h.job.boss ?? h.job.base ?? h.job.what ?? h.job.slot }}</td>
              <td :class="h.status === 'done' ? 'sv-good' : 'sv-warn'">{{ h.status === 'done' ? 'Paid' : 'Failed' }}</td>
              <td class="sv-muted">{{ h.note }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </template>
  </section>
</template>

<style>
.sv-wrap { padding: 14px 18px 28px; }
.sv-header {
  padding: 12px 16px; margin-bottom: 12px;
  background: linear-gradient(135deg, rgba(65, 48, 22, 0.55), rgba(20, 18, 15, 0.85)); border: 1px solid var(--brown-border);
}
.sv-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.sv-title-icon { width: 22px; height: 22px; color: #e8c77b; }
.sv-title { margin: 0; color: #f0d799; font: 400 22px var(--font-caps); letter-spacing: 0.4px; }
.sv-preview { padding: 2px 8px; font-size: 12px; color: #9db7c9; background: rgba(40, 70, 95, 0.35); border: 1px solid #3c5a72; }
.sv-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 12px; }
@media (max-width: 900px) { .sv-tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.sv-tab {
  display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; text-align: left; cursor: pointer;
  background: #1a1815; border: 1px solid #383024; color: var(--text);
}
.sv-tab:hover { border-color: #7c6233; }
.sv-tab.active { background: var(--brown-bg); border-color: #b48a3e; }
.sv-tab-label { font: 16px var(--font-caps); color: var(--text-light); }
.sv-tab.active .sv-tab-label { color: #f7e4b4; }
.sv-tab-line { font-size: 12px; color: #9c8a6c; }

/* Shared by the four sub-pages */
.sv-steps { display: flex; gap: 8px; margin: 0 0 12px; padding: 0; list-style: none; counter-reset: step; flex-wrap: wrap; }
.sv-steps li {
  flex: 1 1 200px; display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 13px; color: var(--text);
  background: rgba(15, 14, 12, 0.7); border: 1px solid var(--panel-line); counter-increment: step;
}
.sv-steps li::before {
  content: counter(step); flex: none; width: 20px; height: 20px; display: grid; place-items: center;
  font: 13px var(--font-caps); color: #1a1205; background: #c9a45a; border-radius: 50%;
}
.sv-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; margin-bottom: 12px; background: rgba(15, 14, 12, 0.7); border: 1px solid var(--panel-line); }
.sv-chip { padding: 4px 10px; font: 14px var(--font-caps); color: var(--text); cursor: pointer; background: #1a1815; border: 1px solid #383024; }
.sv-chip:hover { border-color: #7c6233; }
.sv-wip { padding: 1px 6px; font-size: 11px; color: #d8b66a; border: 1px dashed #8a6d32; white-space: nowrap; }
.sv-chip.active { background: var(--brown-bg); border-color: #b48a3e; color: #f7e4b4; }
.sv-check { display: flex; align-items: center; gap: 5px; font-size: 13px; color: var(--text); cursor: pointer; white-space: nowrap; }
.sv-note { margin-left: auto; font-size: 12px; color: #9c8a6c; }
.sv-h3 { margin: 16px 0 8px; font: 400 17px var(--font-caps); color: #f0d799; }
.sv-empty { padding: 20px; text-align: center; color: #888; font-style: italic; background: rgba(15, 14, 12, 0.5); border: 1px dashed #383024; }
.sv-table { width: 100%; border-collapse: collapse; }
.sv-table th { padding: 6px 10px; font-weight: normal; font-size: 12px; text-align: left; color: #9c8a6c; border-bottom: 1px solid var(--panel-line); }
.sv-table td { padding: 8px 10px; font-size: 13px; color: var(--text-light); border-bottom: 1px solid var(--hairline); vertical-align: middle; }
.sv-table tr:nth-child(even) td { background: rgba(255, 255, 255, 0.015); }
.sv-table tr.dim td { opacity: 0.55; }
.sv-mods { margin: 0; padding: 0; list-style: none; color: #8888ff; }
.sv-muted { color: #9c8a6c; font-size: 12px; }
.sv-good { color: #7fbf6a; }
.sv-warn { color: #c9a45a; }
.sv-btn {
  padding: 6px 12px; font-family: var(--font-caps); font-size: 14px; white-space: nowrap; cursor: pointer;
  background: linear-gradient(180deg, #5e4418, #3b2a0e); border: 1px solid #9e7832; color: #f8e6bc;
}
.sv-btn:hover:not(:disabled) { background: linear-gradient(180deg, #76561f, #4c3612); }
.sv-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.sv-btn.sec { background: #1a1815; border-color: #383024; color: var(--text-light); }
.sv-card {
  display: flex; flex-direction: column; gap: 8px; padding: 10px 12px 12px;
  background: var(--row-a); border: 1px solid #3a2f1d; box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.45);
}
.sv-card:hover { border-color: #7c6233; }
.sv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap: 12px; align-items: start; }
.sv-input, .sv-select {
  padding: 5px 8px; font-size: 13px; color: var(--text-light); background: #0d0c0a; border: 1px solid #383024;
}
.sv-input:focus, .sv-select:focus { outline: none; border-color: #b48a3e; }
</style>
