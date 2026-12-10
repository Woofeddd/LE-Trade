<script setup lang="ts">
// Shop tab: things bought for in-game currency, paid from the stash in game (le-trade-bridge). Sub-tabs as on the
// Services page; for now only Stash Tabs.
import { ref, watch } from 'vue'
import Icon from '../../shared/Icon.vue'
import StashTabs from './StashTabs.vue'

type ShopTab = 'stashtabs'
const TABS: { id: ShopTab; label: string; line: string }[] = [
  { id: 'stashtabs', label: 'Stash Tabs', line: 'More room: normal, premium, quad and Merchant Tabs.' },
]
const props = defineProps<{ sub?: string }>()
const tab = ref<ShopTab>('stashtabs')
watch(() => props.sub, s => { if (TABS.some(t => t.id === s)) tab.value = s as ShopTab })

function open(t: ShopTab) {
  tab.value = t
  history.replaceState(null, '', `/trade/shop/${t}`)
}
</script>

<template>
  <section class="sv-wrap">
    <header class="sv-header">
      <div class="sv-title-row">
        <Icon name="shop" class="sv-title-icon" />
        <h2 class="sv-title">Shop</h2>
        <span class="sv-preview">Paid from your stash in game: Chaos Orbs, else Divine Orbs</span>
      </div>
      <nav class="sv-tabs">
        <button v-for="t in TABS" :key="t.id" type="button" class="sv-tab" :class="{ active: tab === t.id }" @click="open(t.id)">
          <span class="sv-tab-label">{{ t.label }}</span>
          <span class="sv-tab-line">{{ t.line }}</span>
        </button>
      </nav>
    </header>
    <StashTabs v-if="tab === 'stashtabs'" />
  </section>
</template>
