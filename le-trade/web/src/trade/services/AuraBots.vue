<script setup lang="ts">
// Aura bots: pick a role, see what each bot gives, rent it for 30 minutes. Paid at once from your stash in game (Chaos,
// else whole Divines with the change to Faustus's Earnings); the bot appears beside your character and follows you.
import { computed, ref } from 'vue'
import Price from './Price.vue'
import { act, auraName, minutesLeft, type Bot, type BotRole, type Svc } from './svc'

const props = defineProps<{ svc: Svc }>()
const emit = defineEmits<{ changed: [] }>()
const ROLE_LABEL: Record<BotRole, string> = { damage: 'Damage auras', defense: 'Defense auras', utility: 'Utility auras' }
const ROLE_HINT: Record<BotRole, string> = { damage: 'You kill faster.', defense: 'You survive harder maps.', utility: 'Faster, steadier, more mana.' }

const role = ref<BotRole | 'all'>('all')
const busy = ref(false)
const shown = computed(() => props.svc.bots.filter(b => role.value === 'all' || b.role === role.value))
const mine = (b: Bot) => props.svc.myBots.some(m => m.botId === b.id)
function why(b: Bot): string | null {
  if (mine(b)) return 'With you'
  if (props.svc.myBots.length >= props.svc.maxBots) return `You have ${props.svc.maxBots} bots`
  return null
}
async function rent(b: Bot) {
  busy.value = true
  try { if (await act('/bots', { botId: b.id })) emit('changed') } finally { busy.value = false }
}
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Pick what you need: damage, defense or utility.</li>
      <li>Rent it: paid at once from your stash in game.</li>
      <li>It appears beside you, follows you and buffs you for {{ svc.botMinutes }} minutes.</li>
    </ol>

    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: role === 'all' }" @click="role = 'all'">All</button>
      <button v-for="(label, r) in ROLE_LABEL" :key="r" type="button" class="sv-chip" :class="{ active: role === r }" :title="ROLE_HINT[r]" @click="role = r">{{ label }}</button>
      <span class="sv-note">{{ svc.botMinutes }} minutes each · at most {{ svc.maxBots }} at a time</span>
    </div>

    <div v-if="svc.myBots.length" class="ab-mine">
      <span class="ab-mine-title">Your bots</span>
      <span v-for="m in svc.myBots" :key="m.botId" class="ab-mine-bot">{{ m.name }} <span class="sv-muted">· {{ minutesLeft(m.until) }} min left</span></span>
    </div>

    <div class="sv-grid">
      <article v-for="b in shown" :key="b.id" class="sv-card">
        <div class="ab-head">
          <span class="ab-name">{{ b.name }}</span>
          <span class="ab-role" :class="b.role">{{ ROLE_LABEL[b.role] }}</span>
        </div>
        <div class="ab-what">{{ ROLE_HINT[b.role] }}</div>
        <ul class="ab-gives">
          <li v-for="a in b.auras" :key="a">{{ auraName(a) }}</li>
        </ul>
        <div class="ab-facts">
          <span>{{ b.cls }} level <b>{{ b.level }}</b></span>
          <span>Stage <b>{{ b.stage }}</b></span>
          <span>Aura effect <b>+{{ b.auraEffect }}%</b></span>
        </div>
        <div class="ab-buy">
          <Price :amount="b.priceChaos" />
          <span class="sv-muted">for {{ svc.botMinutes }} min</span>
          <button type="button" class="sv-btn" :disabled="busy || !!why(b)" :title="why(b) ?? 'Rent this bot'" @click="rent(b)">{{ why(b) ?? 'Rent' }}</button>
        </div>
      </article>
    </div>
  </div>
</template>

<style>
.ab-mine { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; margin-bottom: 12px; background: rgba(40, 70, 40, 0.25); border: 1px solid #4b6b3c; }
.ab-mine-title { font: 15px var(--font-caps); color: #a8d58f; }
.ab-mine-bot { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; color: var(--text-light); background: #1a1815; border: 1px solid #383024; }
.ab-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.ab-name { font: 17px var(--font-caps); color: #f0d799; }
.ab-role { padding: 1px 7px; font-size: 11px; border: 1px solid; white-space: nowrap; }
.ab-role.damage { color: #e07b5a; border-color: #7a3b28; }
.ab-role.defense { color: #8fb3d9; border-color: #34506e; }
.ab-role.utility { color: #a8d58f; border-color: #4b6b3c; }
.ab-what { font-size: 13px; color: var(--text); }
.ab-gives { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
.ab-gives li { padding: 2px 7px; font-size: 12px; color: #8888ff; background: rgba(20, 20, 40, 0.6); border: 1px solid #2c2c4c; }
.ab-facts { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: #9c8a6c; }
.ab-facts b { color: var(--text-light); font-weight: normal; }
.ab-buy { display: flex; align-items: center; gap: 8px; padding-top: 8px; border-top: 1px solid #2c2418; }
.ab-buy .sv-btn { margin-left: auto; }
</style>
