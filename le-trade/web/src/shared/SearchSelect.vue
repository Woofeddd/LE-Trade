<script setup lang="ts">
// A dropdown with a search field: type to narrow the list (every word must match), arrows + Enter to pick.
// `reset` clears the box after a pick (for "+ Add …" pickers); `free` lets Enter submit the typed text itself.
// `alt` is extra search text per option, so a Chinese name can find its English entry.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface SelectOption { id: string | number | null; text: string; group?: string; hint?: string; alt?: string }

const props = withDefaults(defineProps<{
  options: SelectOption[]
  modelValue?: string | number | null
  placeholder?: string
  searchable?: boolean
  reset?: boolean
  free?: boolean
  freeText?: string
  clearable?: boolean
  limit?: number
  centred?: boolean
}>(), { modelValue: null, placeholder: 'Select option', searchable: true, limit: 150 })

const emit = defineEmits<{ 'update:modelValue': [id: string | number | null]; pick: [option: SelectOption]; free: [text: string] }>()

const open = ref(false)
const query = ref('')
const active = ref(0)
const root = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()

const selected = computed(() => props.options.find(o => o.id === props.modelValue) ?? null)
const label = computed(() => (props.reset ? '' : selected.value?.text) || props.freeText || '')

const matches = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean)
  const all = words.length
    ? props.options.filter(o => {
      // `alt` holds the other language of the same entry, so either one narrows the list
      const t = `${o.text} ${o.alt ?? ''}`.toLowerCase()
      return words.every(w => t.includes(w))
    })
    : props.options
  return all.slice(0, props.limit)
})
const more = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return props.options.length - matches.value.length
  return 0
})

watch(matches, () => { active.value = 0 })

async function show() {
  if (open.value) return
  open.value = true
  query.value = props.searchable && props.free ? props.freeText ?? '' : ''
  const i = selected.value ? matches.value.indexOf(selected.value) : -1
  active.value = i >= 0 ? i : 0
  await nextTick()
  input.value?.focus()
  input.value?.select()
  scrollToActive()
}
function hide() { open.value = false; query.value = '' }

function pick(o: SelectOption) {
  emit('update:modelValue', o.id)
  emit('pick', o)
  hide()
}

function scrollToActive() {
  const el = list.value?.children[active.value] as HTMLElement | undefined
  el?.scrollIntoView({ block: 'nearest' })
}
function key(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); active.value = Math.min(active.value + 1, matches.value.length - 1); scrollToActive() }
  else if (e.key === 'ArrowUp') { e.preventDefault(); active.value = Math.max(active.value - 1, 0); scrollToActive() }
  else if (e.key === 'Enter') {
    e.preventDefault()
    if (props.free && (!query.value.trim() || !matches.value.length || (e.ctrlKey || e.shiftKey))) { emit('free', query.value.trim()); hide(); return }
    const o = matches.value[active.value]
    if (o) pick(o)
    else if (props.free) { emit('free', query.value.trim()); hide() }
  } else if (e.key === 'Escape') hide()
  else if (e.key === 'Tab') hide()
}

function outside(e: MouseEvent) { if (open.value && root.value && !root.value.contains(e.target as Node)) hide() }
onMounted(() => document.addEventListener('mousedown', outside))
onBeforeUnmount(() => document.removeEventListener('mousedown', outside))

function clear() { emit('update:modelValue', null); if (props.free) emit('free', '') }
</script>

<template>
  <div ref="root" class="ss" :class="{ 'ss-open': open, 'ss-centred': centred }">
    <div class="ss-box" @mousedown.prevent="show">
      <input v-if="open && searchable" ref="input" v-model="query" class="ss-input" :placeholder="label || placeholder" @keydown="key" @mousedown.stop>
      <span v-else class="ss-label" :class="{ 'ss-placeholder': !label }" tabindex="0" @keydown.enter.prevent="show" @keydown.down.prevent="show">{{ label || placeholder }}</span>
      <button v-if="clearable && (selected || freeText) && !open" type="button" class="ss-clear" title="Clear" @mousedown.stop.prevent="clear">×</button>
      <span class="ss-caret" />
    </div>
    <div v-if="open" class="ss-drop">
      <input v-if="!searchable" ref="input" class="ss-hidden-input" readonly @keydown="key">
      <ul ref="list" class="ss-list">
        <li v-for="(o, i) in matches" :key="String(o.id) + i" class="ss-option"
          :class="{ 'ss-active': i === active, 'ss-selected': o === selected }"
          @mouseenter="active = i" @mousedown.prevent="pick(o)">
          <span class="ss-text">{{ o.text }}</span>
          <span v-if="o.group" class="ss-group">{{ o.group }}</span>
        </li>
        <li v-if="!matches.length" class="ss-empty">{{ free && query ? 'Press Enter to search for "' + query + '"' : 'No matches' }}</li>
        <li v-else-if="more > 0" class="ss-empty">… {{ more }} more, type to narrow down</li>
      </ul>
    </div>
  </div>
</template>

<style>
.ss { position: relative; min-width: 0; font-family: var(--font-caps); font-size: 16px; }
.ss-box {
  position: relative; display: flex; align-items: center; height: 100%; min-height: 32px; padding: 0 28px 0 8px;
  color: var(--text-bright); background: var(--input-bg); border: 1px solid var(--input-border); cursor: pointer;
}
.ss-centred .ss-box { justify-content: center; }
.ss-open .ss-box { border-color: #5c5240; }
.ss-label { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; outline: none; }
.ss-placeholder { color: #9a9a9a; }
.ss-input { width: 100%; padding: 0; color: var(--text-bright); background: none; border: 0; outline: none; font: inherit; }
.ss-input::placeholder { color: #8a8a8a; }
.ss-caret { position: absolute; right: 10px; top: 50%; margin-top: -2px; border: 5px solid transparent; border-top-color: #999; border-bottom: 0; }
.ss-open .ss-caret { transform: rotate(180deg); }
.ss-clear { position: absolute; right: 24px; top: 50%; transform: translateY(-50%); padding: 0 4px; color: #999; background: none; border: 0; font-size: 18px; line-height: 1; }
.ss-clear:hover { color: #fff; }
.ss-drop { position: absolute; left: 0; right: 0; top: 100%; z-index: 200; min-width: 100%; background: #16181a; border: 1px solid #5c5240; border-top: 0; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6); }
.ss-hidden-input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.ss-list { max-height: 320px; overflow-y: auto; margin: 0; padding: 0; list-style: none; }
.ss-option { display: flex; justify-content: space-between; gap: 12px; padding: 4px 12px; color: #d6d6d6; cursor: pointer; text-align: left; }
.ss-active { background: #2c2a24; color: #fff; }
.ss-selected .ss-text { color: var(--text-light); }
.ss-group { flex: none; color: var(--text-muted); font-size: 14px; }
.ss-empty { padding: 8px 12px; color: var(--text-muted); }
</style>
