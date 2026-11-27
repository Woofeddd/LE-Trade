<script setup lang="ts">
// Price history of one item kind: the hourly average sale price (line) inside its lowest-highest band, in chaos.
import { computed, onMounted, ref } from 'vue'
import { priceHistory, type History } from './api'

const props = defineProps<{ historyKey: string; fair?: number }>()
const emit = defineEmits<{ close: [] }>()
const hours = ref(168)
const h = ref<History | null>(null)
const error = ref('')
async function load() {
  error.value = ''
  try { h.value = await priceHistory(props.historyKey, hours.value) } catch (e) { error.value = (e as Error).message }
}
onMounted(load)
function range(n: number) { hours.value = n; void load() }

const W = 520, H = 200, PAD = { l: 48, r: 10, t: 10, b: 24 }
const chart = computed(() => {
  const pts = h.value?.points ?? []
  if (!pts.length) return null
  const t0 = Date.now() - hours.value * 3_600_000, t1 = Date.now()
  const lo = Math.max(0.5, Math.min(...pts.map(p => p.min), props.fair ?? Infinity) * 0.9)
  const hi = Math.max(...pts.map(p => p.max), props.fair ?? 0) * 1.1
  // Prices span orders of magnitude: a log scale keeps a 2c and a 2 div sale readable together.
  const ly = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - (Math.log(v) - Math.log(lo)) / Math.max(1e-9, Math.log(hi) - Math.log(lo)))
  const x = (t: number) => PAD.l + (W - PAD.l - PAD.r) * (t - t0) / (t1 - t0)
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${ly(p.avg).toFixed(1)}`).join(' ')
  const band = pts.map(p => `${x(p.t).toFixed(1)},${ly(p.max).toFixed(1)}`).concat(pts.slice().reverse().map(p => `${x(p.t).toFixed(1)},${ly(p.min).toFixed(1)}`)).join(' ')
  const ticks = [lo, Math.sqrt(lo * hi), hi].map(v => ({ y: ly(v), label: v >= 100 ? Math.round(v).toString() : v.toFixed(1) }))
  const sales = pts.reduce((a, p) => a + p.n, 0)
  const last = pts[pts.length - 1], first = pts[0]
  return { line, band, ticks, sales, dots: pts.map(p => ({ x: x(p.t), y: ly(p.avg), p })), fairY: props.fair ? ly(props.fair) : null,
    change: first.avg > 0 ? Math.round((last.avg / first.avg - 1) * 100) : 0, last: last.avg }
})
const fmtTime = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div class="pc" @click.self="emit('close')">
    <div class="pc-box">
      <div class="pc-head">
        <span class="pc-title">{{ h?.label ?? historyKey }} — price history</span>
        <span class="pc-ranges">
          <button v-for="n in [24, 72, 168]" :key="n" type="button" class="btn btn-small" :class="{ 'pc-on': hours === n }" @click="range(n)">{{ n === 168 ? '7 days' : n === 72 ? '3 days' : '24 h' }}</button>
          <button type="button" class="btn btn-small" @click="emit('close')">Close</button>
        </span>
      </div>
      <div v-if="error" class="pc-empty">{{ error }}</div>
      <div v-else-if="!h" class="pc-empty">Loading…</div>
      <div v-else-if="!chart" class="pc-empty">No sales of this kind yet in this time. Sales are recorded from now on.</div>
      <template v-else>
        <svg :viewBox="`0 0 ${W} ${H}`" class="pc-svg">
          <g v-for="t in chart.ticks" :key="t.y"><line :x1="PAD.l" :x2="W - PAD.r" :y1="t.y" :y2="t.y" class="pc-grid" /><text :x="PAD.l - 4" :y="t.y + 4" class="pc-tick">{{ t.label }}c</text></g>
          <polygon :points="chart.band" class="pc-band" />
          <line v-if="chart.fairY" :x1="PAD.l" :x2="W - PAD.r" :y1="chart.fairY" :y2="chart.fairY" class="pc-fair" />
          <path :d="chart.line" class="pc-line" />
          <circle v-for="d in chart.dots" :key="d.p.t" :cx="d.x" :cy="d.y" r="2.5" class="pc-dot"><title>{{ fmtTime(d.p.t) }}: {{ d.p.n }} sold, avg {{ d.p.avg }}c ({{ d.p.min }}–{{ d.p.max }}c)</title></circle>
        </svg>
        <div class="pc-foot">
          {{ chart.sales }} sold · last hour's average {{ chart.last }}c ·
          <span :class="chart.change >= 0 ? 'pc-up' : 'pc-down'">{{ chart.change >= 0 ? '+' : '' }}{{ chart.change }}%</span> over the range
          <span v-if="fair"> · dashed line: what this listing is worth now ({{ Math.round(fair) }}c)</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style>
.pc { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.6); }
.pc-box { width: 560px; max-width: 95vw; padding: 12px 14px; background: #121212; border: 1px solid #4a4232; box-shadow: 0 0 20px #000; }
.pc-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.pc-title { color: var(--text-bright); font-family: var(--font-caps); font-size: 16px; }
.pc-ranges { display: flex; gap: 4px; }
.pc-on { border-color: #c8a85c; }
.pc-svg { width: 100%; height: auto; }
.pc-grid { stroke: #2a2a2a; }
.pc-tick { fill: #888; font-size: 10px; text-anchor: end; }
.pc-band { fill: rgba(200, 168, 92, 0.15); }
.pc-line { fill: none; stroke: #c8a85c; stroke-width: 2; }
.pc-dot { fill: #e8d08c; }
.pc-fair { stroke: #6aa0d8; stroke-dasharray: 5 4; }
.pc-foot { margin-top: 6px; color: var(--text); font-size: 12px; }
.pc-up { color: #4dc64d; }
.pc-down { color: #e05555; }
.pc-empty { padding: 30px; text-align: center; color: #888; }
</style>
