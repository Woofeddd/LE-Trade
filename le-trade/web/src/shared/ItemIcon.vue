<script setup lang="ts">
// An item's picture in its w x h cells, with its sockets and links drawn on top as SVG (snake order, as in game):
// each socket is a bevelled metal ring around a dark recess holding a coloured gem; links are gold bars that
// bridge the rings of linked neighbours. Drawn order: rings, links, gems, so the links sit between the gems.
import { computed, useId } from 'vue'
import type { ApiItem } from './api'

const props = withDefaults(defineProps<{ item: ApiItem; cell?: number; sockets?: boolean }>(), { cell: 47, sockets: true })
const uid = useId()

/** Gem colours: highlight, body, edge. */
const GEM: Record<string, [string, string, string]> = {
  R: ['#ffc2b0', '#d8301f', '#3d0603'],
  G: ['#dcffc0', '#4bbf2c', '#0b3305'],
  B: ['#c4dcff', '#2f6ee8', '#061444'],
  W: ['#ffffff', '#dcdcdc', '#5a5a5a'],
  A: ['#b0b0b0', '#3c3c3c', '#080808'],
  DV: ['#e6c8ff', '#7a3cc4', '#1c0838'],
}
const gem = (c: string) => GEM[c] ?? GEM.W

const pos = (i: number, w: number) => {
  if (w < 2) return { col: 0, row: i }
  const row = Math.floor(i / 2)
  return { col: row % 2 === 0 ? i % 2 : 1 - (i % 2), row }
}

const layout = computed(() => {
  const s = props.item.sockets ?? []
  if (!props.sockets || !s.length) return null
  const c = props.cell
  const w = Math.min(props.item.w || 1, 2)
  const rows = Math.ceil(s.length / w)
  const offX = ((props.item.w || 1) - w) * c / 2
  const offY = ((props.item.h || 1) - rows) * c / 2
  const centre = (i: number) => { const p = pos(i, w); return { x: offX + p.col * c + c / 2, y: offY + p.row * c + c / 2 } }
  const r = c * 0.3 // outer radius of the ring
  const sockets = s.map((sk, i) => ({ ...centre(i), colour: sk.sColour in GEM ? sk.sColour : 'W' }))
  const thick = c * 0.2
  const links = s.slice(1).flatMap((sk, k) => {
    if (sk.group !== s[k].group) return []
    const a = centre(k), b = centre(k + 1)
    const horizontal = Math.abs(a.y - b.y) < 1
    // from ring to ring, overlapping each ring a little
    const len = (horizontal ? Math.abs(a.x - b.x) : Math.abs(a.y - b.y)) - 2 * r * 0.55
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y)
    return [horizontal
      ? { horizontal, x: x0 + r * 0.55, y: y0 - thick / 2, w: len, h: thick }
      : { horizontal, x: x0 - thick / 2, y: y0 + r * 0.55, w: thick, h: len }]
  })
  return { r, sockets, links, thick, width: (props.item.w || 1) * c, height: (props.item.h || 1) * c }
})
</script>

<template>
  <div class="item-icon" :style="{ width: item.w * cell + 'px', height: item.h * cell + 'px' }">
    <img :src="item.icon" :alt="item.typeLine" draggable="false" loading="lazy">
    <svg v-if="layout" class="sockets" :width="layout.width" :height="layout.height" :viewBox="`0 0 ${layout.width} ${layout.height}`" aria-hidden="true">
      <defs>
        <linearGradient :id="uid + 'rim'" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#b9a47a" />
          <stop offset="0.45" stop-color="#5e5240" />
          <stop offset="1" stop-color="#1c1710" />
        </linearGradient>
        <radialGradient :id="uid + 'hole'" cx="0.5" cy="0.42" r="0.6">
          <stop offset="0" stop-color="#1e1b17" />
          <stop offset="1" stop-color="#030303" />
        </radialGradient>
        <linearGradient :id="uid + 'linkv'" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#2e2109" />
          <stop offset="0.28" stop-color="#a77f33" />
          <stop offset="0.5" stop-color="#f6dc93" />
          <stop offset="0.72" stop-color="#a77f33" />
          <stop offset="1" stop-color="#2e2109" />
        </linearGradient>
        <linearGradient :id="uid + 'linkh'" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#2e2109" />
          <stop offset="0.28" stop-color="#a77f33" />
          <stop offset="0.5" stop-color="#f6dc93" />
          <stop offset="0.72" stop-color="#a77f33" />
          <stop offset="1" stop-color="#2e2109" />
        </linearGradient>
        <radialGradient v-for="(g, c) in GEM" :id="uid + 'gem' + c" :key="c" cx="0.36" cy="0.32" r="0.75">
          <stop offset="0" :stop-color="g[0]" />
          <stop offset="0.45" :stop-color="g[1]" />
          <stop offset="1" :stop-color="g[2]" />
        </radialGradient>
      </defs>

      <!-- rings with their recess -->
      <g v-for="(s, i) in layout.sockets" :key="'r' + i">
        <circle :cx="s.x" :cy="s.y + 1" :r="layout.r + 1" fill="rgba(0,0,0,0.65)" />
        <circle :cx="s.x" :cy="s.y" :r="layout.r" :fill="`url(#${uid}rim)`" stroke="#0b0905" stroke-width="1" />
        <circle :cx="s.x" :cy="s.y" :r="layout.r * 0.74" :fill="`url(#${uid}hole)`" stroke="rgba(255,235,190,0.18)" stroke-width="0.8" />
      </g>

      <!-- links -->
      <g v-for="(l, i) in layout.links" :key="'l' + i">
        <rect :x="l.x - 0.5" :y="l.y - 0.5" :width="l.w + 1" :height="l.h + 1" :rx="layout.thick / 2 + 0.5" fill="#120c03" />
        <rect :x="l.x" :y="l.y" :width="l.w" :height="l.h" :rx="layout.thick / 2" :fill="`url(#${uid}${l.horizontal ? 'linkh' : 'linkv'})`" />
        <!-- a groove down the middle, so it reads as a forged bar -->
        <line v-if="l.horizontal" :x1="l.x + layout.thick / 2" :y1="l.y + l.h / 2" :x2="l.x + l.w - layout.thick / 2" :y2="l.y + l.h / 2" stroke="rgba(70,45,10,0.55)" stroke-width="1" />
        <line v-else :x1="l.x + l.w / 2" :y1="l.y + layout.thick / 2" :x2="l.x + l.w / 2" :y2="l.y + l.h - layout.thick / 2" stroke="rgba(70,45,10,0.55)" stroke-width="1" />
      </g>

      <!-- gems -->
      <g v-for="(s, i) in layout.sockets" :key="'g' + i">
        <circle :cx="s.x" :cy="s.y" :r="layout.r * 0.58" :fill="`url(#${uid}gem${s.colour})`" stroke="rgba(0,0,0,0.7)" stroke-width="0.8" />
        <ellipse :cx="s.x - layout.r * 0.2" :cy="s.y - layout.r * 0.24" :rx="layout.r * 0.2" :ry="layout.r * 0.12"
          fill="rgba(255,255,255,0.75)" :transform="`rotate(-35 ${s.x - layout.r * 0.2} ${s.y - layout.r * 0.24})`" />
      </g>
    </svg>
  </div>
</template>

<style>
.item-icon { position: relative; display: inline-block; }
.item-icon img { width: 100%; height: 100%; object-fit: contain; display: block; }
.item-icon .sockets { position: absolute; left: 0; top: 0; pointer-events: none; opacity: 0; transition: opacity 0.12s; }
.item-icon:hover .sockets, .show-sockets .item-icon .sockets { opacity: 1; }
</style>
