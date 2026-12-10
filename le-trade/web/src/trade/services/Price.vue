<script setup lang="ts">
// An amount with its currency icon: "2.5 × [Divine]" or "40 × [Chaos]".
import { computed } from 'vue'
import { data } from '../store'

const props = defineProps<{ amount: number; cur?: 'divine' | 'chaos' }>()
const c = computed(() => data.currencies.find(x => x.id === (props.cur ?? 'chaos')))
const text = computed(() => (props.amount >= 100 ? Math.round(props.amount).toLocaleString('en-US') : String(+props.amount.toFixed(2))))
</script>

<template>
  <span class="sv-price"><b>{{ text }}</b><span class="sv-times">×</span><img v-if="c?.image" :src="c.image" :alt="c.text" :title="c.text"><span v-else>{{ cur === 'divine' ? 'Divine' : 'Chaos' }}</span></span>
</template>

<style>
.sv-price { display: inline-flex; align-items: center; gap: 3px; white-space: nowrap; }
.sv-price b { color: #fff; font-weight: 600; }
.sv-price img { width: 20px; height: 20px; object-fit: contain; }
.sv-times { color: #8c7b5f; }
</style>
