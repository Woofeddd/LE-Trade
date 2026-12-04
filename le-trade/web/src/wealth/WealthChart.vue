<script setup lang="ts">
// Net worth over time: the recorded points (server/src/domain/wealth.ts) as a plain line, in divines or chaos, with the
// session's start marked. The line is green above the range's average (hour, day, week or league) and red below it.
// The current worth is the last point, so the line always ends at "now".
import { computed } from 'vue'
import type { WealthPoint } from '../shared/api'

const props = defineProps<{ points: WealthPoint[]; now: number; total: number; divine: number; unit: 'divine' | 'chaos'; hours: number; sessionAt?: number | null }>()

const W = 760, H = 230, PAD = { l: 56, r: 12, t: 12, b: 26 }
const chart = computed(() => {
  const per = props.unit === 'divine' ? Math.max(1, props.divine) : 1
  const pts = [...props.points, { t: props.now, total: props.total }].map(p => ({ t: p.t, v: p.total / per }))
  if (pts.length < 2) return null
  const t0 = props.hours > 0 ? props.now - props.hours * 3_600_000 : pts[0].t
  const t1 = props.now
  const vs = pts.map(p => p.v)
  let lo = Math.min(...vs), hi = Math.max(...vs)
  if (hi - lo < hi * 0.02 || hi === lo) { const m = Math.max(1, hi * 0.05); lo -= m; hi += m }
  lo = Math.max(0, lo - (hi - lo) * 0.08); hi += (hi - lo) * 0.08
  const x = (t: number) => PAD.l + (W - PAD.l - PAD.r) * Math.max(0, t - t0) / Math.max(1, t1 - t0)
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - lo) / (hi - lo))
  const shown = pts.filter(p => p.t >= t0)
  const first = pts.filter(p => p.t < t0).pop()
  const line = [...(first ? [{ t: t0, v: first.v }] : []), ...shown]
  const d = line.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')
  const avg = average(line)
  const flat = line.every(p => Math.abs(p.v - avg) < 1e-9)
  // offset of the average inside the plot height: the stroke gradient switches from green to red there
  const split = Math.min(1, Math.max(0, (y(avg) - PAD.t) / (H - PAD.t - PAD.b)))
  const ticks = [0, 1].map(f => { const v = lo + (hi - lo) * f; return { y: y(v), label: fmt(v) } })
  const span = t1 - t0
  const times = [0, 0.25, 0.5, 0.75, 1].map(f => { const t = t0 + span * f; return { x: x(t), label: when(t, span) } })
  const s = props.sessionAt && props.sessionAt >= t0 ? x(props.sessionAt) : null
  return { d, avg, avgY: y(avg), flat, split, ticks, times, dots: shown.map(p => ({ x: x(p.t), y: y(p.v), p })), sessionX: s }
})
/** Time-weighted mean of the drawn line (trapezoids, as the segments are drawn straight). */
function average(line: { t: number; v: number }[]) {
  const span = line[line.length - 1].t - line[0].t
  if (span <= 0) return line.reduce((a, p) => a + p.v, 0) / line.length
  let sum = 0
  for (let i = 1; i < line.length; i++) sum += (line[i].t - line[i - 1].t) * (line[i].v + line[i - 1].v) / 2
  return sum / span
}
const AVG_LABEL: Record<number, string> = { 1: 'Hour average', 24: 'Day average', 168: 'Week average', 0: 'League average' }
const avgLabel = computed(() => AVG_LABEL[props.hours] ?? 'Average')
function fmt(v: number) { return props.unit === 'divine' ? (v >= 100 ? Math.round(v).toString() : v.toFixed(1)) : Math.round(v).toLocaleString() }
function when(t: number, span: number) {
  const d = new Date(t)
  return span > 2 * 86_400_000 ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
const unitLabel = computed(() => (props.unit === 'divine' ? 'div' : 'c'))
</script>

<template>
  <div v-if="!chart" class="wc-empty">Not enough history yet. LE.trade records the worth every minute it changes, and at least every 15 minutes.</div>
  <svg v-else :viewBox="`0 0 ${W} ${H}`" class="wc-svg" role="img" aria-label="Net worth over time">
    <defs>
      <!-- hard stop at the average: green above, red below (user space, so a flat stretch still gets a colour) -->
      <linearGradient id="wc-split" gradientUnits="userSpaceOnUse" x1="0" :y1="PAD.t" x2="0" :y2="H - PAD.b">
        <stop :offset="chart.split" class="wc-above" />
        <stop :offset="chart.split" class="wc-below" />
      </linearGradient>
    </defs>
    <rect :x="PAD.l" :y="PAD.t" :width="W - PAD.l - PAD.r" :height="H - PAD.t - PAD.b" class="wc-plot" />
    <text v-for="t in chart.ticks" :key="t.y" :x="PAD.l - 8" :y="t.y + 4" class="wc-tick wc-tick-y">{{ t.label }} {{ unitLabel }}</text>
    <text v-for="t in chart.times" :key="t.x" :x="t.x" :y="H - 8" class="wc-tick wc-tick-x">{{ t.label }}</text>
    <line :x1="PAD.l" :x2="W - PAD.r" :y1="chart.avgY" :y2="chart.avgY" class="wc-avg" />
    <text :x="W - PAD.r - 8" :y="chart.avgY - 6" class="wc-tick wc-tick-avg">{{ avgLabel }} {{ fmt(chart.avg) }} {{ unitLabel }}</text>
    <path :d="chart.d" class="wc-line" :stroke="chart.flat ? 'var(--text-light)' : 'url(#wc-split)'" />
    <g v-if="chart.sessionX !== null">
      <line :x1="chart.sessionX" :x2="chart.sessionX" :y1="PAD.t" :y2="H - PAD.b" class="wc-session" />
      <text :x="chart.sessionX + 4" :y="PAD.t + 10" class="wc-tick">session</text>
    </g>
    <circle v-for="d in chart.dots" :key="d.p.t" :cx="d.x" :cy="d.y" r="6" class="wc-hit">
      <title>{{ new Date(d.p.t).toLocaleString() }}: {{ fmt(d.p.v) }} {{ unitLabel }}</title>
    </circle>
  </svg>
</template>

<style>
.wc-svg { display: block; width: 100%; height: auto; }
.wc-plot { fill: #151412; }
.wc-tick { fill: var(--text-muted); font-size: 10px; font-variant-numeric: tabular-nums; }
.wc-tick-y { text-anchor: end; }
.wc-tick-x { text-anchor: middle; }
.wc-tick-avg { text-anchor: end; fill: var(--text); }
.wc-avg { stroke: var(--text-muted); stroke-dasharray: 4 4; }
.wc-line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.wc-above { stop-color: var(--ok); }
.wc-below { stop-color: var(--bad); }
.wc-hit { fill: transparent; }
.wc-hit:hover { fill: var(--text-light); r: 3; }
.wc-session { stroke: #4aa3df; stroke-dasharray: 4 4; }
.wc-empty { padding: 50px 20px; text-align: center; color: #6e6352; font-family: var(--font-caps); font-size: 16px; }
</style>
