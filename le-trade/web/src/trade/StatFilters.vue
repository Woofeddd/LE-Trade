<script setup lang="ts">
// The right half of the filter pane: groups of stat filters (And, Not, If, Count, Weighted Sum).
import { computed } from 'vue'
import type { RangeValue, StatFilterGroup } from '../shared/api'
import Icon from '../shared/Icon.vue'
import SearchSelect, { type SelectOption } from '../shared/SearchSelect.vue'
import { data, search, STAT_GROUP_TYPES, statById } from './store'
import { cnMod } from '../cn/data'

const emit = defineEmits<{ submit: [] }>()

const statOptions = computed<SelectOption[]>(() => data.stats.flatMap(g => g.entries.map(e => ({
  id: e.id,
  text: e.text,
  // the box narrows on either language, so 生命 finds "# to maximum Life"
  alt: cnMod(e.text) ?? undefined,
  group: g.label,
}))))

function addStat(group: StatFilterGroup | null, id: string | number | null) {
  if (typeof id !== 'string') return
  if (!group) { group = { type: 'and', filters: [], value: {} }; search.stats.push(group) }
  group.filters.push({ id, value: {}, disabled: false })
}
function addGroup(type: string | number | null) {
  if (typeof type !== 'string') return
  search.stats.push({ type, filters: [], value: {}, disabled: false })
}
function removeGroup(i: number) { search.stats.splice(i, 1) }

function numOf(v: RangeValue | undefined, key: keyof RangeValue) {
  const x = v?.[key]
  return x === null || x === undefined ? '' : String(x)
}
function setNum(owner: { value?: RangeValue }, key: keyof RangeValue, e: Event) {
  const raw = (e.target as HTMLInputElement).value.trim().replace(',', '.')
  owner.value ??= {}
  ;(owner.value as Record<string, unknown>)[key] = raw === '' ? null : Number(raw)
}

const label = (id: string) => statById(id)?.text ?? id
const typeOf = (id: string) => statById(id)?.type ?? id.split('.')[0]
const optionsOf = (id: string) => (statById(id)?.options ?? []).map(o => ({ id: o.id, text: o.text }))
const groupName = (t: string) => STAT_GROUP_TYPES.find(x => x.id === t)?.text ?? t
</script>

<template>
  <div class="sf">
    <header class="fg-head sf-head">
      <span class="fg-title">Stat Filters</span>
      <button v-if="search.stats.length" type="button" class="icon-btn" title="Remove all stat filters" @click="search.stats = []"><Icon name="close" /></button>
    </header>

    <div v-if="!search.stats.length" class="sf-group">
      <SearchSelect class="sf-add" :options="statOptions" reset centred placeholder="+ Add Stat Filter" @pick="addStat(null, $event.id)" />
    </div>

    <section v-for="(g, gi) in search.stats" :key="gi" class="sf-group" :class="{ 'sf-off': g.disabled }" @keydown.enter="emit('submit')">
      <div v-if="search.stats.length > 1 || g.type !== 'and'" class="sf-ghead">
        <button type="button" class="fg-toggle" :class="{ on: !g.disabled }" :title="g.disabled ? 'Enable group' : 'Disable group'" @click="g.disabled = !g.disabled" />
        <SearchSelect class="sf-type" :options="STAT_GROUP_TYPES" :model-value="g.type" :searchable="false" @update:model-value="g.type = String($event)" />
        <template v-if="g.type === 'count' || g.type === 'weight'">
          <input class="field fl-num" type="number" placeholder="min" :value="numOf(g.value, 'min')" @input="setNum(g, 'min', $event)">
          <input class="field fl-num" type="number" placeholder="max" :value="numOf(g.value, 'max')" @input="setNum(g, 'max', $event)">
        </template>
        <span v-else class="sf-gname">{{ groupName(g.type) }}</span>
        <button type="button" class="icon-btn" title="Remove group" @click="removeGroup(gi)"><Icon name="close" /></button>
      </div>

      <div v-for="(f, fi) in g.filters" :key="fi" class="sf-row" :class="{ 'sf-off': f.disabled }">
        <button type="button" class="fg-toggle" :class="{ on: !f.disabled }" :title="f.disabled ? 'Enable' : 'Disable'" @click="f.disabled = !f.disabled" />
        <div class="sf-label" :title="label(f.id)"><span class="sf-kind">{{ typeOf(f.id) }}</span> {{ label(f.id) }}</div>
        <template v-if="optionsOf(f.id).length">
          <SearchSelect class="sf-option" :options="optionsOf(f.id)" :model-value="(f.value?.option as string | number | null) ?? null" centred
            @update:model-value="(f.value ??= {}).option = $event" />
        </template>
        <template v-else>
          <input v-if="g.type === 'weight'" class="field fl-num" type="number" placeholder="weight" :value="numOf(f.value, 'weight')" @input="setNum(f, 'weight', $event)">
          <input class="field fl-num" type="number" placeholder="min" :value="numOf(f.value, 'min')" @input="setNum(f, 'min', $event)">
          <input class="field fl-num" type="number" placeholder="max" :value="numOf(f.value, 'max')" @input="setNum(f, 'max', $event)">
        </template>
        <button type="button" class="icon-btn" title="Remove" @click="g.filters.splice(fi, 1)"><Icon name="close" /></button>
      </div>

      <SearchSelect class="sf-add" :options="statOptions" reset centred placeholder="+ Add Stat Filter" @pick="addStat(g, $event.id)" />
    </section>

    <div class="sf-addgroup">
      <SearchSelect :options="STAT_GROUP_TYPES" :searchable="false" reset centred placeholder="+ Add Stat Group" @pick="addGroup($event.id)" />
    </div>
  </div>
</template>

<style>
.sf-head { cursor: default; }
.sf-head .fg-title { padding-left: 41px; }
.sf-group { margin: 4px 0 8px; padding-left: 39px; }
.sf-ghead, .sf-row { display: flex; align-items: center; gap: 3px; min-height: 30px; margin-bottom: 3px; }
.sf-ghead { margin-left: -39px; }
.sf-row { margin-left: -39px; }
.sf-ghead .fg-toggle, .sf-row .fg-toggle { margin-right: 6px; }
.fg-toggle.on::before { background: #d8d0c0; box-shadow: inset 0 0 0 2px #0c0c0c; }
.sf-type { flex: 0 0 160px; height: 30px; }
.sf-gname { flex: 1; }
.sf-ghead .fl-num:first-of-type { margin-left: auto; }
.sf-label {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 8px; overflow: hidden; white-space: nowrap;
  color: #c9c3ff; background: var(--cell-bg); font-family: var(--font-caps); font-size: 15px;
}
.sf-kind { flex: none; color: #8d8475; font-size: 12px; text-transform: lowercase; }
.sf-option { flex: 0 0 160px; height: 30px; }
.sf-off .sf-label, .sf-off.sf-row .sf-label { opacity: 0.45; text-decoration: line-through; }
.sf-add { height: 30px; }
.sf-add .ss-box { background: #2a2c2e; }
.sf-addgroup { display: flex; justify-content: flex-end; margin-top: 10px; }
.sf-addgroup .ss { width: 260px; height: 30px; }
.sf-addgroup .ss-box { background: #2a2c2e; }
</style>
