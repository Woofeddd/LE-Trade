<script setup lang="ts">
// Aura bots (preview): pick a role, see what each bot gives, rent it for a package. At most 2 bots at once, and a bot at
// most two stages above your character. Renting here only fills the "Your bots" list in this page.
import { computed, ref } from 'vue'
import { toast } from '../../shared/session'
import Price from './Price.vue'
import { AURA_BOTS, MY_STAGE, ROLE_HINT, ROLE_LABEL, STAGES, type AuraBot, type BotRole } from './mock'

const MAX_BOTS = 2
const PACKAGES = [{ id: 30, label: '30 minutes' }, { id: 60, label: '1 hour' }, { id: 120, label: '2 hours' }] as const

const role = ref<BotRole | 'all'>('all')
const fitsOnly = ref(true)
const minutes = ref<number>(30)
const rented = ref<{ bot: AuraBot; minutes: number }[]>([])

const myRank = STAGES.indexOf(MY_STAGE)
const tooHigh = (b: AuraBot) => STAGES.indexOf(b.stage) > myRank + 2
const fits = (b: AuraBot) => Math.abs(STAGES.indexOf(b.stage) - myRank) <= 1

const shown = computed(() => AURA_BOTS
  .filter(b => (role.value === 'all' || b.role === role.value) && (!fitsOnly.value || fits(b)))
  .sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || a.pricePer30MinDiv - b.pricePer30MinDiv))

const priceOf = (b: AuraBot) => b.pricePer30MinDiv * minutes.value / 30
function why(b: AuraBot): string | null {
  if (rented.value.some(r => r.bot.id === b.id)) return 'Already with you'
  if (rented.value.length >= MAX_BOTS) return `You already have ${MAX_BOTS} bots`
  if (!b.free) return 'All busy right now'
  if (tooHigh(b)) return 'Too far above your character'
  return null
}
function rent(b: AuraBot) {
  rented.value.push({ bot: b, minutes: minutes.value })
  toast(`Preview: ${b.name} would join your party for ${minutes.value} minutes (not booked)`, 'info')
}
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Pick what you need: damage, defense, links or curses.</li>
      <li>Rent a bot for a package of play time.</li>
      <li>It joins your party in game and follows you everywhere.</li>
    </ol>

    <div class="sv-bar">
      <button type="button" class="sv-chip" :class="{ active: role === 'all' }" @click="role = 'all'">All</button>
      <button v-for="(label, r) in ROLE_LABEL" :key="r" type="button" class="sv-chip" :class="{ active: role === r }" :title="ROLE_HINT[r]" @click="role = r">{{ label }}</button>
      <label class="sv-check"><input v-model="fitsOnly" type="checkbox"> Fits my character ({{ MY_STAGE }})</label>
      <label class="sv-check">Package
        <select v-model.number="minutes" class="sv-select"><option v-for="p in PACKAGES" :key="p.id" :value="p.id">{{ p.label }}</option></select>
      </label>
      <span class="sv-note">At most {{ MAX_BOTS }} bots at a time</span>
    </div>

    <div v-if="rented.length" class="ab-mine">
      <span class="ab-mine-title">Your bots</span>
      <span v-for="r in rented" :key="r.bot.id" class="ab-mine-bot">
        {{ r.bot.name }} <span class="sv-muted">· {{ r.minutes }} min left</span>
        <button type="button" class="ab-x" title="Send away" @click="rented = rented.filter(x => x !== r)">×</button>
      </span>
    </div>

    <div v-if="!shown.length" class="sv-empty">No bot of this kind fits your character right now. Untick "Fits my character" to see all.</div>
    <div v-else class="sv-grid">
      <article v-for="b in shown" :key="b.id" class="sv-card" :class="{ 'ab-busy': !b.free }">
        <div class="ab-head">
          <span class="ab-name">{{ b.name }}</span>
          <span class="ab-role" :class="b.role">{{ ROLE_LABEL[b.role] }}</span>
        </div>
        <div class="ab-what">{{ ROLE_HINT[b.role] }}</div>
        <ul class="ab-gives">
          <li v-for="g in b.gives" :key="g">{{ g }}</li>
        </ul>
        <div class="ab-facts">
          <span>Stage <b>{{ b.stage }}</b></span>
          <span v-if="b.auraEffect">Aura effect <b>+{{ b.auraEffect }}%</b></span>
          <span :class="b.free ? 'sv-good' : 'sv-warn'">{{ b.free ? `${b.free} of ${b.total} free` : 'All busy' }}</span>
        </div>
        <div class="ab-buy">
          <Price :amount="priceOf(b)" cur="divine" />
          <span class="sv-muted">for {{ minutes }} min</span>
          <button type="button" class="sv-btn" :disabled="!!why(b)" :title="why(b) ?? 'Rent this bot'" @click="rent(b)">{{ why(b) ?? 'Rent' }}</button>
        </div>
      </article>
    </div>
  </div>
</template>

<style>
.ab-mine { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; margin-bottom: 12px; background: rgba(40, 70, 40, 0.25); border: 1px solid #4b6b3c; }
.ab-mine-title { font: 15px var(--font-caps); color: #a8d58f; }
.ab-mine-bot { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; color: var(--text-light); background: #1a1815; border: 1px solid #383024; }
.ab-x { padding: 0 4px; color: #c55; background: none; border: 0; cursor: pointer; font-size: 15px; }
.ab-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.ab-name { font: 17px var(--font-caps); color: #f0d799; }
.ab-role { padding: 1px 7px; font-size: 11px; border: 1px solid; white-space: nowrap; }
.ab-role.damage { color: #e07b5a; border-color: #7a3b28; }
.ab-role.defense { color: #8fb3d9; border-color: #34506e; }
.ab-role.links { color: #b99ae0; border-color: #503c70; }
.ab-role.curses { color: #a8d58f; border-color: #4b6b3c; }
.ab-what { font-size: 13px; color: var(--text); }
.ab-gives { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
.ab-gives li { padding: 2px 7px; font-size: 12px; color: #8888ff; background: rgba(20, 20, 40, 0.6); border: 1px solid #2c2c4c; }
.ab-facts { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: #9c8a6c; }
.ab-facts b { color: var(--text-light); font-weight: normal; }
.ab-buy { display: flex; align-items: center; gap: 8px; padding-top: 8px; border-top: 1px solid #2c2418; }
.ab-buy .sv-btn { margin-left: auto; }
.sv-card.ab-busy { opacity: 0.65; }
</style>
