<script setup lang="ts">
// Boss kills (preview): clients pay you to kill a boss with them in your party. Pick a boss, tick up to 3 clients for one
// run, see what you earn, what the key costs and how much tougher the boss gets. Only this page changes.
import { computed, ref } from 'vue'
import { session, toast } from '../../shared/session'
import Price from './Price.vue'
import { BOSS_JOBS, BOSS_LIFE_PER_CLIENT, MAX_CLIENTS_PER_RUN, type BossJob } from './mock'

const jobs = ref<BossJob[]>([...BOSS_JOBS])
const bosses = computed(() => {
  const m = new Map<string, BossJob[]>()
  for (const j of jobs.value) m.set(j.boss, [...(m.get(j.boss) ?? []), j])
  return [...m.entries()].map(([boss, list]) => ({ boss, list: list.sort((a, b) => b.rewardDiv - a.rewardDiv) }))
})
const boss = ref(bosses.value[0]?.boss ?? '')
const current = computed(() => bosses.value.find(b => b.boss === boss.value) ?? bosses.value[0])
const picked = ref<string[]>([])
function pickBoss(b: string) { boss.value = b; picked.value = [] }
function toggle(j: BossJob) {
  if (picked.value.includes(j.id)) picked.value = picked.value.filter(x => x !== j.id)
  else if (picked.value.length < MAX_CLIENTS_PER_RUN) picked.value.push(j.id)
}

const divChaos = computed(() => session.state?.rates.divine || 190)
const run = computed(() => {
  const list = current.value?.list.filter(j => picked.value.includes(j.id)) ?? []
  const reward = list.reduce((s, j) => s + j.rewardDiv, 0)
  const keyChaos = list[0]?.keyChaos ?? 0
  return { list, reward, keyChaos, net: reward - keyChaos / divChaos.value, life: list.length * BOSS_LIFE_PER_CLIENT, key: list[0]?.key ?? '' }
})
function start() {
  jobs.value = jobs.value.filter(j => !picked.value.includes(j.id))
  toast(`Preview: ${run.value.list.length} client(s) would join your party for ${current.value?.boss} (not real)`, 'info')
  picked.value = []
  if (!current.value) boss.value = bosses.value[0]?.boss ?? ''
}
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Pick a boss and tick up to {{ MAX_CLIENTS_PER_RUN }} clients for one run.</li>
      <li>Buy one key yourself. The clients join your party.</li>
      <li>Kill the boss: every client pays you. Die and all of them fail.</li>
    </ol>

    <div class="sv-bar">
      <button v-for="b in bosses" :key="b.boss" type="button" class="sv-chip" :class="{ active: current?.boss === b.boss }" @click="pickBoss(b.boss)">
        {{ b.boss }} ({{ b.list.length }})
      </button>
    </div>

    <div v-if="!current" class="sv-empty">No boss kill requests right now.</div>
    <div v-else class="bo-layout">
      <table class="sv-table">
        <thead><tr><th /><th>Client</th><th>Pays you</th><th>Ends in</th></tr></thead>
        <tbody>
          <tr v-for="j in current.list" :key="j.id" class="bo-row" :class="{ on: picked.includes(j.id), dim: !picked.includes(j.id) && picked.length >= MAX_CLIENTS_PER_RUN }" @click="toggle(j)">
            <td><input type="checkbox" :checked="picked.includes(j.id)" :disabled="!picked.includes(j.id) && picked.length >= MAX_CLIENTS_PER_RUN" @click.stop="toggle(j)"></td>
            <td>{{ j.client }}</td>
            <td><Price :amount="j.rewardDiv" cur="divine" /></td>
            <td class="sv-muted">{{ j.expiresMin }} min</td>
          </tr>
        </tbody>
      </table>

      <aside class="bo-run">
        <div class="bo-run-title">Your run</div>
        <template v-if="run.list.length">
          <div class="bo-line"><span>Clients</span><b>{{ run.list.length }} of {{ MAX_CLIENTS_PER_RUN }}</b></div>
          <div class="bo-line"><span>They pay you</span><Price :amount="run.reward" cur="divine" /></div>
          <div class="bo-line"><span>You buy 1 key</span><span class="bo-key">{{ run.key }} <Price :amount="run.keyChaos" /></span></div>
          <div class="bo-line bo-net"><span>You keep</span><span :class="run.net > 0 ? 'sv-good' : 'sv-warn'">{{ run.net > 0 ? '' : '-' }}<Price :amount="Math.abs(run.net)" cur="divine" /></span></div>
          <div class="bo-line"><span>Boss life</span><b class="sv-warn">+{{ run.life }}%</b></div>
          <p class="sv-muted bo-hint">Each client in your party makes the boss {{ BOSS_LIFE_PER_CLIENT }}% tougher. More clients pay more, but the fight takes longer.</p>
          <button type="button" class="sv-btn bo-start" @click="start">Start run with {{ run.list.length }} {{ run.list.length === 1 ? 'client' : 'clients' }}</button>
        </template>
        <p v-else class="sv-muted">Tick one or more clients on the left.</p>
      </aside>
    </div>
  </div>
</template>

<style>
.bo-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 12px; align-items: start; }
@media (max-width: 800px) { .bo-layout { grid-template-columns: 1fr; } }
.bo-row { cursor: pointer; }
.bo-row.on td { background: rgba(120, 88, 30, 0.25) !important; }
.bo-run { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: rgba(26, 22, 16, 0.85); border: 1px solid #5c4824; }
.bo-run-title { font: 17px var(--font-caps); color: #f0d799; margin-bottom: 4px; }
.bo-line { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 13px; color: var(--text); }
.bo-line b { color: var(--text-light); font-weight: normal; }
.bo-key { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #9c8a6c; }
.bo-net { padding-top: 6px; border-top: 1px solid #3a2f1d; font-family: var(--font-caps); font-size: 15px; }
.bo-net > span:last-child { display: inline-flex; align-items: center; }
.bo-hint { margin: 4px 0; }
.bo-start { margin-top: 4px; }
</style>
