<script setup lang="ts">
// Shop > Stash Tabs (server/src/api/shop.ts): one card per tab type, with what it costs and how many you have.
import { onMounted, ref, watch } from 'vue'
import Icon from '../../shared/Icon.vue'
import { api } from '../../shared/api'
import { session, toast } from '../../shared/session'
import { tText } from '../../i18n/data'

interface ShopTab { id: string; name: string; size: string; price: number; unit: 'chaos' | 'divine'; max: number; owned: number }
const tabs = ref<ShopTab[]>([])
const error = ref('')
const busy = ref(false)
const url = () => `/api/le/profiles/${encodeURIComponent(session.profile)}/shop/stashtabs`

async function load() {
  if (!session.profile) { error.value = 'Sign in with your character to use the Shop.'; return }
  try { tabs.value = (await api<{ tabs: ShopTab[] }>('GET', url())).tabs; error.value = '' }
  catch (e) { error.value = (e as Error).message }
}
onMounted(load)
watch(() => session.profile, () => void load())

const price = (t: ShopTab) => t.unit === 'divine' ? `${t.price} Divine Orb${t.price === 1 ? '' : 's'}` : `${t.price} Chaos Orbs`
const icon = (id: string) => `tab-${id}` as 'tab-normal'

async function buy(t: ShopTab) {
  const tabName = tText(t.name) ?? t.name
  const priceText = t.unit === 'divine' ? `${t.price} 个神圣石` : `${t.price} 个混沌石`
  if (!confirm(`购买${tabName}，需要 ${priceText}？费用将从你在游戏中的仓库扣除。`)) return
  busy.value = true
  try {
    const r = await api<{ message: string; owned: number }>('POST', url(), { id: t.id })
    toast(r.message, 'success', 6000)
    t.owned = r.owned
  } catch (e) { toast((e as Error).message, 'error', 6000) }
  finally { busy.value = false }
}
</script>

<template>
  <div>
    <ol class="sv-steps">
      <li>Pick a tab. Chaos Orbs pay first; a Divine Orb pays when Chaos run short, the change goes to Faustus's Earnings.</li>
      <li>Buy it while a character of yours is in game.</li>
      <li>Change area once: the new tab shows at the end of your stash.</li>
    </ol>
    <div v-if="error" class="sv-empty">{{ error }}</div>
    <div v-else class="sv-grid">
      <article v-for="t in tabs" :key="t.id" class="sv-card shop-card">
        <div class="shop-head">
          <Icon :name="icon(t.id)" class="shop-icon" />
          <div>
            <h3 class="shop-name">{{ t.name }}</h3>
            <div class="sv-muted">{{ t.size }}</div>
          </div>
        </div>
        <div class="shop-row">
          <span class="shop-price">{{ price(t) }}</span>
          <span class="sv-muted">You have {{ t.owned }} / {{ t.max }}</span>
        </div>
        <button type="button" class="sv-btn" :disabled="busy || t.owned >= t.max" @click="buy(t)">
          {{ t.owned >= t.max ? 'Maximum reached' : 'Buy' }}
        </button>
      </article>
    </div>
  </div>
</template>

<style>
.shop-head { display: flex; align-items: center; gap: 12px; }
.shop-icon { flex: none; width: 40px; height: 40px; padding: 6px; color: #e8c77b; background: #12100d; border: 1px solid #3a2f1d; }
.shop-name { margin: 0; font: 400 17px var(--font-caps); color: #f0d799; }
.shop-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.shop-price { font: 15px var(--font-caps); color: var(--text-light); }
</style>
