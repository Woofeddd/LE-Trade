<script setup lang="ts">
// Boss kills: clients pay you to kill a boss. Accept up to the limit for one boss, bring your own key, kill it in game:
// every accepted client pays into Faustus's Earnings. A death or leaving the boss's area fails them all (no pay; accept
// again). The mod watches the fight.
import { computed, ref } from 'vue'
import Price from './Price.vue'
import { act, minutesLeft, type Boss, type Svc } from './svc'

const props = defineProps<{ svc: Svc }>()
const emit = defineEmits<{ changed: [] }>()
const bosses = computed(() => {
  const m = new Map<string, Boss[]>()
  for (const j of props.svc.bosses) m.set(j.boss, [...(m.get(j.boss) ?? []), j])
  return [...m.entries()].map(([boss, list]) => ({ boss, list: list.sort((a, b) => b.rewardChaos - a.rewardChaos) }))
})
const accepted = computed(() => props.svc.bosses.filter(j => j.status === 'accepted'))
const boss = ref(accepted.value[0]?.boss ?? bosses.value[0]?.boss ?? '')
const current = computed(() => bosses.value.find(b => b.boss === boss.value) ?? bosses.value[0])
const busy = ref(false)

function why(j: Boss): string | null {
  if (j.status === 'accepted') return null
  if (accepted.value.length >= props.svc.maxBossJobs) return `At most ${props.svc.maxBossJobs} at a time`
  if (accepted.value.some(a => a.boss !== j.boss)) return 'You accepted another boss'
  return null
}
async function accept(j: Boss) {
  busy.value = true
  try { if (await act(`/bosses/${j.id}/accept`)) emit('changed') } finally { busy.value = false }
}
const run = computed(() => {
  const list = accepted.value
  const reward = list.reduce((s, j) => s + j.rewardChaos, 0)
  const keyChaos = list[0]?.keyChaos ?? 0
  return { list, reward, keyChaos, net: reward - keyChaos, key: list[0]?.key ?? '', boss: list[0]?.boss ?? '' }
})
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Pick a boss and accept up to {{ svc.maxBossJobs }} clients for one run.</li>
      <li>Bring your own key and fight the boss in game.</li>
      <li>Kill it: every client pays into Faustus's Earnings. Die or leave the area: no pay, accept again.</li>
    </ol>

    <div class="sv-bar">
      <button v-for="b in bosses" :key="b.boss" type="button" class="sv-chip" :class="{ active: current?.boss === b.boss }" @click="boss = b.boss">
        {{ b.boss }} ({{ b.list.length }})
      </button>
    </div>

    <div v-if="!current" class="sv-empty">No boss kill requests right now.</div>
    <div v-else class="bo-layout">
      <table class="sv-table">
        <thead><tr><th>Client</th><th>Pays you</th><th>Ends in</th><th /></tr></thead>
        <tbody>
          <tr v-for="j in current.list" :key="j.id" :class="{ on: j.status === 'accepted', dim: !!why(j) }">
            <td>{{ j.client }}<div v-if="j.status === 'failed'" class="sv-warn">failed: {{ j.note }}</div></td>
            <td><Price :amount="j.rewardChaos" /></td>
            <td class="sv-muted">{{ minutesLeft(j.status === 'accepted' && j.due ? j.due : j.expiresAt) }} min</td>
            <td>
              <span v-if="j.status === 'accepted'" class="sv-good">Accepted</span>
              <button v-else type="button" class="sv-btn" :disabled="busy || !!why(j)" :title="why(j) ?? 'Accept this client'" @click="accept(j)">{{ j.status === 'failed' ? 'Accept again' : 'Accept' }}</button>
            </td>
          </tr>
        </tbody>
      </table>

      <aside class="bo-run">
        <div class="bo-run-title">Your run</div>
        <template v-if="run.list.length">
          <div class="bo-line"><span>Boss</span><b>{{ run.boss }}</b></div>
          <div class="bo-line"><span>Clients</span><b>{{ run.list.length }} of {{ svc.maxBossJobs }}</b></div>
          <div class="bo-line"><span>They pay you</span><Price :amount="run.reward" /></div>
          <div class="bo-line"><span>Your key</span><span class="bo-key">{{ run.key }} <Price :amount="run.keyChaos" /></span></div>
          <div class="bo-line bo-net"><span>You keep</span><span :class="run.net > 0 ? 'sv-good' : 'sv-warn'">{{ run.net > 0 ? '' : '-' }}<Price :amount="Math.abs(run.net)" /></span></div>
          <p class="sv-muted bo-hint">Plus the boss's drops. The key is yours to bring: buy it at Faustus's exchange.</p>
        </template>
        <p v-else class="sv-muted">Accept one or more clients on the left.</p>
      </aside>
    </div>
  </div>
</template>

<style>
.bo-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 12px; align-items: start; }
@media (max-width: 800px) { .bo-layout { grid-template-columns: 1fr; } }
.sv-table tr.on td { background: rgba(120, 88, 30, 0.25) !important; }
.bo-run { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: rgba(26, 22, 16, 0.85); border: 1px solid #5c4824; }
.bo-run-title { font: 17px var(--font-caps); color: #f0d799; margin-bottom: 4px; }
.bo-line { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 13px; color: var(--text); }
.bo-line b { color: var(--text-light); font-weight: normal; }
.bo-key { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #9c8a6c; }
.bo-net { padding-top: 6px; border-top: 1px solid #3a2f1d; font-family: var(--font-caps); font-size: 15px; }
.bo-net > span:last-child { display: inline-flex; align-items: center; }
.bo-hint { margin: 4px 0; }
</style>
