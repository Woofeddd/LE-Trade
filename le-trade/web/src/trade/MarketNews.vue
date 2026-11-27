<script setup lang="ts">
// Market news: the market events going on now (events.json) — what spikes, crashes or floods, and for how long.
import { onMounted, onUnmounted, ref } from 'vue'
import { marketEvents, type MarketEvent } from '../shared/api'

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
    <button type="button" class="mn-toggle" @click="open = !open">Market news ({{ events.length }}) {{ open ? '▲' : '▼' }}</button>
    <ul v-if="open" class="mn-list">
      <li v-for="e in events" :key="e.id" :class="up(e) ? 'mn-up' : 'mn-down'">
        <span class="mn-label">{{ up(e) ? '▲' : '▼' }} {{ e.label }}</span>
        <span class="mn-text">{{ e.headline }}</span>
        <span class="mn-left">{{ left(e) }}</span>
      </li>
    </ul>
  </div>
</template>

<style>
.mn { padding: 4px 10px; background: rgba(20, 16, 8, 0.85); border-bottom: 1px solid #4a4232; }
.mn-toggle { color: #c8a85c; background: none; border: 0; cursor: pointer; font-family: var(--font-caps); font-size: 13px; }
.mn-list { margin: 2px 0 4px; padding: 0; list-style: none; }
.mn-list li { display: flex; gap: 10px; padding: 2px 0; font-size: 13px; }
.mn-label { min-width: 110px; font-weight: bold; }
.mn-up .mn-label { color: #4dc64d; }
.mn-down .mn-label { color: #e05555; }
.mn-text { flex: 1; color: var(--text-light); }
.mn-left { color: #888; font-size: 12px; }
</style>
