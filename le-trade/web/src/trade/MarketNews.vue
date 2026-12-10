<script setup lang="ts">
// Market news: the market events going on now (events.json) — what spikes, crashes or floods, and for how long.
import { onMounted, onUnmounted, ref } from 'vue'
import { marketEvents, type MarketEvent } from '../shared/api'
import Icon from '../shared/Icon.vue'

const events = ref<MarketEvent[]>([])
const open = ref(true)
let timer: number | undefined
async function load() { try { events.value = (await marketEvents()).events.filter(e => e.active) } catch { /* server without events */ } }
onMounted(() => { void load(); timer = window.setInterval(load, 60_000) })
onUnmounted(() => window.clearInterval(timer))
const left = (e: MarketEvent) => { const h = (e.end - Date.now()) / 3_600_000; return h >= 1 ? `${Math.round(h)} h left` : `${Math.max(1, Math.round(h * 60))} min left` }
const up = (e: MarketEvent) => e.price >= 1
</script>

<template>
  <div v-if="events.length" class="mn">
    <button type="button" class="mn-toggle" @click="open = !open">Market news <span class="mn-count">{{ events.length }}</span><Icon :name="open ? 'up' : 'down'" class="mn-caret" /></button>
    <ul v-if="open" class="mn-list">
      <li v-for="e in events" :key="e.id" :class="up(e) ? 'mn-up' : 'mn-down'">
        <span class="mn-label">{{ e.label }}</span>
        <span class="mn-text">{{ e.headline }}</span>
        <span class="mn-left">{{ left(e) }}</span>
      </li>
    </ul>
  </div>
</template>

<style>
.mn { padding: 4px 12px 8px; border-bottom: 1px solid var(--hairline); }
.mn-toggle { display: inline-flex; align-items: center; gap: 8px; height: 28px; padding: 0; color: var(--text); background: none; border: 0; font-family: var(--font-caps); font-size: 14px; }
.mn-toggle:hover { color: var(--text-light); }
.mn-count { color: var(--text-muted); }
.mn-caret { width: 16px; height: 16px; }
.mn-list { margin: 0; padding: 0; list-style: none; }
.mn-list li { display: flex; gap: 12px; padding: 2px 0; font-size: 13px; }
.mn-label { min-width: 112px; font-family: var(--font-caps); font-size: 14px; }
.mn-up .mn-label { color: var(--ok); }
.mn-down .mn-label { color: var(--bad); }
.mn-text { flex: 1; color: var(--text-light); }
.mn-left { color: var(--text-muted); font-size: 12px; }
</style>
