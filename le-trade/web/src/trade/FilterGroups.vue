<script setup lang="ts">
// The left half of the filter pane: Type, Weapon, Armour, Socket, Requirement, Misc and Trade filters.
// A group's square switches it on (opened) or off (closed and ignored by the search).
import type { FilterDef, FilterValue } from '../shared/api'
import SearchSelect from '../shared/SearchSelect.vue'
import { data, search } from './store'

const emit = defineEmits<{ submit: [] }>()

function val(gid: string, fid: string): FilterValue {
  const g = search.groups[gid] ?? (search.groups[gid] = { enabled: true, filters: {} })
  return g.filters[fid] ?? (g.filters[fid] = {})
}
function setNum(gid: string, fid: string, key: keyof FilterValue, e: Event) {
  const raw = (e.target as HTMLInputElement).value.trim().replace(',', '.')
  const v = val(gid, fid) as Record<string, unknown>
  v[key] = raw === '' ? null : Number(raw)
}
const num = (gid: string, fid: string, key: keyof FilterValue) => {
  const v = search.groups[gid]?.filters[fid]?.[key]
  return v === null || v === undefined ? '' : String(v)
}
const options = (f: FilterDef) => (f.option?.options ?? []).map(o => ({ id: o.id, text: o.text }))
const kind = (f: FilterDef) => (f.sockets ? 'sockets' : f.minMax && f.option ? 'priced' : f.minMax ? 'range' : 'option')
const wide = (f: FilterDef) => f.fullSpan || kind(f) === 'sockets' || kind(f) === 'priced'

function toggle(gid: string) {
  const g = search.groups[gid] ?? (search.groups[gid] = { enabled: false, filters: {} })
  g.enabled = !g.enabled
}
/** "Weapon Filters" -> "Weapon filters": the group titles keep the trade API's wording in the data, the page shows them in sentence case. */
const sentence = (t: string) => t.charAt(0) + t.slice(1).toLowerCase()
const hasValues = (gid: string) => Object.values(search.groups[gid]?.filters ?? {}).some(v => Object.values(v).some(x => x !== null && x !== undefined && x !== ''))
</script>

<template>
  <div class="fg-list">
    <section v-for="g in data.filters" :key="g.id" class="fg" :class="{ 'fg-on': search.groups[g.id]?.enabled }">
      <header class="fg-head" @click="toggle(g.id)">
        <button type="button" class="fg-toggle" :aria-pressed="search.groups[g.id]?.enabled" :title="search.groups[g.id]?.enabled ? 'Disable group' : 'Enable group'" />
        <span class="fg-title">{{ sentence(g.title) }}</span>
        <span v-if="!search.groups[g.id]?.enabled && hasValues(g.id)" class="fg-ignored">set, but switched off</span>
      </header>
      <div v-if="search.groups[g.id]?.enabled" class="fg-body" @keydown.enter="emit('submit')">
        <div v-for="f in g.filters" :key="f.id" class="fl" :class="{ 'fl-wide': wide(f) }">
          <div class="fl-title" :title="f.text">{{ f.text }}</div>
          <template v-if="kind(f) === 'range'">
            <input class="field fl-num" type="number" placeholder="min" :value="num(g.id, f.id, 'min')" @input="setNum(g.id, f.id, 'min', $event)">
            <input class="field fl-num" type="number" placeholder="max" :value="num(g.id, f.id, 'max')" @input="setNum(g.id, f.id, 'max', $event)">
          </template>
          <template v-else-if="kind(f) === 'sockets'">
            <input class="field fl-num fl-socket fl-r" type="number" placeholder="R" title="Red" :value="num(g.id, f.id, 'r')" @input="setNum(g.id, f.id, 'r', $event)">
            <input class="field fl-num fl-socket fl-g" type="number" placeholder="G" title="Green" :value="num(g.id, f.id, 'g')" @input="setNum(g.id, f.id, 'g', $event)">
            <input class="field fl-num fl-socket fl-b" type="number" placeholder="B" title="Blue" :value="num(g.id, f.id, 'b')" @input="setNum(g.id, f.id, 'b', $event)">
            <input class="field fl-num fl-socket fl-w" type="number" placeholder="W" title="White" :value="num(g.id, f.id, 'w')" @input="setNum(g.id, f.id, 'w', $event)">
            <input class="field fl-num" type="number" placeholder="min" :value="num(g.id, f.id, 'min')" @input="setNum(g.id, f.id, 'min', $event)">
            <input class="field fl-num" type="number" placeholder="max" :value="num(g.id, f.id, 'max')" @input="setNum(g.id, f.id, 'max', $event)">
          </template>
          <template v-else-if="kind(f) === 'priced'">
            <SearchSelect class="fl-select" :options="options(f)" :model-value="(search.groups[g.id]?.filters[f.id]?.option as string) ?? null" centred
              @update:model-value="val(g.id, f.id).option = $event" />
            <input class="field fl-num" type="number" placeholder="min" :value="num(g.id, f.id, 'min')" @input="setNum(g.id, f.id, 'min', $event)">
            <input class="field fl-num" type="number" placeholder="max" :value="num(g.id, f.id, 'max')" @input="setNum(g.id, f.id, 'max', $event)">
          </template>
          <SearchSelect v-else class="fl-select" :options="options(f)" :model-value="(search.groups[g.id]?.filters[f.id]?.option as string) ?? null"
            :searchable="options(f).length > 8" centred placeholder="Any" @update:model-value="val(g.id, f.id).option = $event" />
        </div>
      </div>
    </section>
  </div>
</template>

<style>
.fg { margin-bottom: 4px; }
.fg-head { display: flex; align-items: center; height: 32px; cursor: pointer; user-select: none; }
.fg-toggle {
  position: relative; flex: none; width: 32px; height: 32px; margin-right: 8px; padding: 0; background: none; border: 0;
}
.fg-toggle::before { content: ''; position: absolute; left: 10px; top: 10px; width: 12px; height: 12px; border: 1px solid #6d6150; background: #0c0c0c; }
.fg-on .fg-toggle::before, .fg-toggle.on::before { background: #d8d0c0; box-shadow: inset 0 0 0 2px #0c0c0c; }
.fg-title {
  flex: 1; align-self: stretch; display: flex; align-items: center;
  color: var(--text); font-family: var(--font-caps); font-size: 16px; border-bottom: 1px solid var(--panel-line);
  transition: color 0.12s var(--ease);
}
.fg-on .fg-title { color: var(--text-light); border-bottom-color: var(--gold); }
.fg-head:hover .fg-title { color: var(--text-light); }
.fg-ignored { margin-left: 8px; color: var(--text-muted); font-size: 12px; }
.fg-body { display: flex; flex-wrap: wrap; gap: 4px 8px; padding: 8px 0 8px 40px; }
.fl { display: flex; width: calc(50% - 4px); height: 32px; gap: 4px; }
.fl-wide { width: 100%; }
.fl-title {
  flex: 1 1 0; min-width: 0; display: flex; align-items: center; padding: 0 8px; overflow: hidden; white-space: nowrap;
  color: var(--text-light); background: var(--cell-bg); font-family: var(--font-caps); font-size: 16px;
}
.fl-wide .fl-title { flex: 0 0 calc(50% - 4px); }
.fl-num { flex: 0 0 64px; width: 64px; text-align: center; }
.fl-socket { flex-basis: 40px; width: 40px; }
.fl-r { color: #f07070; } .fl-g { color: #8be26c; } .fl-b { color: #7aa8ff; } .fl-w { color: #fff; }
.fl-select { flex: 1 1 0; }
.fl:not(.fl-wide) .fl-select { flex: 0 0 132px; }
</style>
