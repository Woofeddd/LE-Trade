<script setup lang="ts">
// The result list: a summary line, then the listings, fetched in pages of 10 as the bottom comes into view.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ResultRow from './ResultRow.vue'
import { loadMore, sortBy } from './run'
import { ignored, results, search, settings, statById } from './store'

const visible = computed(() => results.items.filter(r => !ignored.accounts.includes(r.listing.account.name)))
const hidden = computed(() => results.items.length - visible.value.length)
const more = computed(() => results.items.length < results.ids.length)

const sortKey = computed(() => Object.keys(search.sort)[0] ?? 'price')
const sortText = computed(() => {
  const k = sortKey.value
  if (k === 'price') return null
  if (k.startsWith('stat.')) return statById(k.slice(5))?.text ?? k.slice(5)
  return k
})

const sentinel = ref<HTMLElement>()
let observer: IntersectionObserver | null = null
onMounted(() => {
  observer = new IntersectionObserver(entries => { if (settings.autoLoad && entries.some(e => e.isIntersecting)) void loadMore() }, { rootMargin: '400px' })
  watch(sentinel, (el, old) => { if (old) observer?.unobserve(old); if (el) observer?.observe(el) }, { immediate: true })
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="results">
    <div v-if="results.error" class="results-head results-error">Search failed: {{ results.error }}</div>
    <template v-else-if="results.searched">
      <div class="results-head">
        <span v-if="results.total">Showing {{ results.ids.length }} results ({{ results.total }} matched)</span>
        <span v-else>No results found</span>
        <span v-if="hidden" class="results-note">· {{ hidden }} from ignored players hidden</span>
        <span v-if="sortText" class="results-note">· sorted by {{ sortText }} ({{ search.sort[sortKey] === 'asc' ? 'ascending' : 'descending' }})
          <a href="#" @click.prevent="sortBy('price')">sort by price</a></span>
      </div>
      <div class="resultset">
        <ResultRow v-for="r in visible" :key="r.id" :r="r" />
      </div>
      <div v-if="more" ref="sentinel" class="results-more">
        <button type="button" class="btn" :disabled="results.loading" @click="loadMore()">{{ results.loading ? 'Loading…' : 'Load more' }}</button>
      </div>
    </template>
  </div>
</template>

<style>
.results-head { padding: 8px; text-align: center; background: var(--row-a); font-family: var(--font-caps); font-size: 16px; color: var(--text); border-top: 1px solid var(--hairline); }
.results-note { margin-left: 8px; color: var(--text-muted); font-size: 14px; }
.results-error { color: var(--bad); }
.resultset { margin-bottom: 12px; }
.results-more { display: flex; justify-content: center; padding: 12px 0 24px; }
.results-more .btn { min-width: 200px; }
</style>
