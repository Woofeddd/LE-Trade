<script setup lang="ts">
// Search bar (item, realm, league, seller status), the filter pane and the Search / Clear / Show Filters buttons.
import { computed } from 'vue'
import Icon from '../shared/Icon.vue'
import SearchSelect, { type SelectOption } from '../shared/SearchSelect.vue'
import FilterGroups from './FilterGroups.vue'
import StatFilters from './StatFilters.vue'
import { runSearch } from './run'
import { clearSearch, data, results, search, STATUS_OPTIONS } from './store'
import { cnItemLine, enWords } from '../cn/data'
import { startLang } from '../cn/lang'

const itemOptions = computed<(SelectOption & { entry: { type?: string; name?: string; disc?: string } })[]>(() =>
  data.items.flatMap(g => g.entries.map(e => {
    const text = e.text ?? (e.name ? `${e.name} ${e.type}` : e.type)
    return {
      id: `${e.name ?? ''}|${e.type}|${e.disc ?? ''}`,
      text,
      // the dropdown narrows on either language, so 法师之血 finds Mageblood
      // English mode is the untouched original, so it keeps matching English only
      alt: startLang === 'cn' ? cnItemLine(text) ?? undefined : undefined,
      group: e.flags?.unique ? 'Unique' : g.label,
      entry: { type: e.type, name: e.name, disc: e.disc },
    }
  })))

function pickItem(o: SelectOption) {
  const e = (o as SelectOption & { entry: { type?: string; name?: string; disc?: string } }).entry
  search.item = { key: String(o.id), type: e.type, name: e.name, disc: e.disc, text: o.text }
  search.term = ''
}
function freeText(text: string) {
  const typed = text.trim()
  // A Chinese name typed straight into the box: resolve it to the entry the server knows, so the
  // result is the same as picking it from the list.
  if (startLang === 'cn' && typed && !/[A-Za-z]/.test(typed)) {
    // 法师之血 matches the unique, 重革腰带 matches every item on that base
    const hit = itemOptions.value.find(o => o.alt === typed || o.alt?.split(/\s+/).includes(typed))
    if (hit) { pickItem(hit); return }
  }
  search.item = null
  // English mode passes the text through untouched, exactly like the original page
  search.term = startLang === 'cn' ? enWords(typed) : typed
}
const leagueOptions = computed(() => search.leagues.map(l => ({ id: l, text: l })))
const submit = () => void runSearch()
function clear() { clearSearch() }
</script>

<template>
  <div class="search-panel">
    <div class="search-bar">
      <SearchSelect class="sb-item" :options="itemOptions" :model-value="search.item?.key ?? null" :free-text="search.item?.text || search.term"
        free clearable placeholder="Search Items..." @pick="pickItem" @free="freeText" />
      <div class="sb-realm" title="Realm">PC</div>
      <SearchSelect class="sb-league" :options="leagueOptions" :model-value="search.league" :searchable="false" @update:model-value="search.league = String($event)" />
      <SearchSelect class="sb-status" :options="STATUS_OPTIONS" :model-value="search.status" :searchable="false" @update:model-value="search.status = String($event)" />
    </div>

    <div v-if="search.showFilters" class="filter-pane">
      <FilterGroups class="filter-pane-left" @submit="submit" />
      <StatFilters class="filter-pane-right" @submit="submit" />
    </div>

    <div class="controls">
      <div class="controls-left" />
      <button type="button" class="btn btn-blue controls-search" :disabled="results.searching" @click="submit">
        {{ results.searching ? 'Searching…' : 'Search' }}
      </button>
      <div class="controls-right">
        <button type="button" class="btn" @click="clear">Clear</button>
        <button type="button" class="btn btn-blue controls-toggle" @click="search.showFilters = !search.showFilters">
          {{ search.showFilters ? 'Hide Filters' : 'Show Filters' }} <Icon :name="search.showFilters ? 'up' : 'down'" class="btn-icon" />
        </button>
      </div>
    </div>
  </div>
</template>

<style>
.search-bar { display: flex; gap: 5px; height: 42px; padding: 8px 8px 0; }
.search-bar > * { height: 34px; }
.sb-item { flex: 1 1 auto; }
.sb-item .ss-box { padding-left: 12px; }
.sb-realm { flex: 0 0 90px; display: flex; align-items: center; justify-content: center; color: var(--text-bright); background: var(--input-bg); border: 1px solid #000; font-family: var(--font-caps); font-size: 15px; }
.sb-league { flex: 0 0 200px; }
.sb-status { flex: 0 0 200px; }

.filter-pane { display: grid; grid-template-columns: 1fr 1fr; gap: 0 20px; padding: 10px 8px 2px; }

.controls { display: grid; grid-template-columns: 1fr minmax(240px, 370px) 1fr; gap: 10px; align-items: center; padding: 8px 8px; }
.controls-search { width: 100%; }
.controls-right { display: flex; justify-content: flex-end; gap: 6px; }
.controls-right .btn { min-width: 96px; }
.controls-toggle { min-width: 128px !important; }
.btn-icon { width: 16px; height: 16px; }

@media (max-width: 900px) {
  .filter-pane { grid-template-columns: 1fr; }
  .search-bar { flex-wrap: wrap; height: auto; }
  .sb-item { flex-basis: 100%; }
}
</style>
