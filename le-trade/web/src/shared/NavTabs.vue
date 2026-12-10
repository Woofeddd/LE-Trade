<script setup lang="ts">
// The tab strip under the header: Search, Mirror service, Services, Shop, Inventory and Wealth on the left; History, Settings and About on the right.
import { requireProfile, session } from './session'
import Icon from './Icon.vue'

defineProps<{ active: string; searchHref: string }>()
const emit = defineEmits<{ tab: [tab: string] }>()

async function inventory(e: MouseEvent) {
  e.preventDefault()
  if (!(await requireProfile())) return
  location.href = `/account/inventory?profile=${encodeURIComponent(session.profile)}`
}
async function wealth(e: MouseEvent) {
  e.preventDefault()
  if (!(await requireProfile())) return
  location.href = `/account/wealth?profile=${encodeURIComponent(session.profile)}`
}
function side(e: MouseEvent, tab: string) {
  e.preventDefault()
  emit('tab', tab)
}
</script>

<template>
  <nav class="nav-tabs">
    <ul class="nav-group">
      <li :class="{ active: active === 'search' }">
        <a :href="searchHref" @click="side($event, 'search')"><Icon name="search" class="nav-icon" />Search listed items</a>
      </li>
      <li :class="{ active: active === 'mirror-service' }">
        <a href="/trade/mirror-service" @click="side($event, 'mirror-service')"><Icon name="mirror" class="nav-icon" />Mirror service</a>
      </li>
      <li :class="{ active: active === 'services' }">
        <a href="/trade/services" @click="side($event, 'services')"><Icon name="scroll" class="nav-icon" />Services</a>
      </li>
      <li :class="{ active: active === 'shop' }">
        <a href="/trade/shop" @click="side($event, 'shop')"><Icon name="shop" class="nav-icon" />Shop</a>
      </li>
      <li :class="{ active: active === 'inventory' }"><a href="/account/inventory" @click="inventory"><Icon name="bag" class="nav-icon" />Inventory</a></li>
      <li :class="{ active: active === 'wealth' }"><a href="/account/wealth" @click="wealth"><Icon name="coins" class="nav-icon" />Wealth</a></li>
    </ul>
    <ul class="nav-group">
      <li :class="{ active: active === 'history' }"><a href="/trade/history" @click="side($event, 'history')"><Icon name="history" class="nav-icon" />History</a></li>
      <li :class="{ active: active === 'settings' }"><a href="/trade/settings" @click="side($event, 'settings')"><Icon name="settings" class="nav-icon" />Settings</a></li>
      <li :class="{ active: active === 'about' }"><a href="/trade/about" @click="side($event, 'about')"><Icon name="about" class="nav-icon" />About</a></li>
    </ul>
  </nav>
</template>

<style>
.nav-tabs { display: flex; justify-content: space-between; border-bottom: 1px solid var(--brown-border); }
.nav-group { display: flex; margin: 0; padding: 0; list-style: none; }
.nav-group a {
  display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 12px;
  color: var(--text-light); font-family: var(--font-caps); font-size: 16px; text-decoration: none !important;
  border: 1px solid transparent; border-bottom: 0;
  transition: background-color 0.12s var(--ease);
}
.nav-group a:hover { background: rgba(90, 56, 6, 0.35); }
.nav-group li.active a { background: var(--brown-bg); border-color: var(--brown-border); border-top-color: var(--gold); }
.nav-icon { width: 16px; height: 16px; color: var(--text); }
.nav-group li.active .nav-icon { color: var(--text-light); }
</style>
