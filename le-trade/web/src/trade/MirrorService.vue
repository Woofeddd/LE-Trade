<script setup lang="ts">
// Mirror Service tab: rotating curated perfect 3.29.3 rares. As on the public mirror-shop sites: a card per item with the
// shop fee in Divines (plus the Mirror of Kalandra that makes the copy), the item's owner and the shop's contact
// character, online/AFK status, search over name/base/mods/owner, category counts, a low-fee filter and sorting.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api, profileUrl, type ApiItem } from '../shared/api'
import Icon from '../shared/Icon.vue'
import ItemIcon from '../shared/ItemIcon.vue'
import ItemPopup from '../shared/ItemPopup.vue'
import { ensureProfile, refresh, session, toast } from '../shared/session'
import { itemText } from './itemText'
import { data, settings } from './store'

interface MirrorServiceItem {
  id: string
  templateId: string
  title: string
  build: string
  slot: string
  shop: string
  crafter: string
  owner: string
  status: 'online' | 'afk'
  feeDivines: number
  totalChaos: number
  copiesMirrored: number
  item: ApiItem
}

interface MirrorServiceResponse {
  rotationId: number
  rotationHours: number
  startedAt: number
  nextRotationAt: number
  leagueDay: number
  mirrorChaos: number
  divineChaos: number
  lowFeeDivines: number
  builds: string[]
  slots: string[]
  items: MirrorServiceItem[]
}

const SLOT_LABELS: Record<string, string> = {
  weapon: 'Weapons', body: 'Body Armours', helmet: 'Helmets', boots: 'Boots', gloves: 'Gloves', shield: 'Shields',
  quiver: 'Quivers', amulet: 'Amulets', ring: 'Rings', belt: 'Belts', jewel: 'Jewels',
}
const SLOT_ORDER = Object.keys(SLOT_LABELS)
type SortKey = 'fee-asc' | 'fee-desc' | 'copies' | 'name'

const rotation = ref<MirrorServiceResponse | null>(null)
const loading = ref(false)
const error = ref('')
const busyId = ref<string | null>(null)
const query = ref('')
const selectedSlot = ref('all')
const selectedBuild = ref('all')
const lowFeeOnly = ref(false)
const onlineOnly = ref(false)
const sortBy = ref<SortKey>('fee-asc')
const now = ref(Date.now())
let timer: number | null = null

const mirrorCurrency = computed(() => data.currencies.find(c => c.id === 'mirror'))
const divineCurrency = computed(() => data.currencies.find(c => c.id === 'divine'))

/** Everything the search box matches: names, base, build line, mods, owner, contact and shop. */
function haystack(e: MirrorServiceItem): string {
  const it = e.item
  return [it.name, it.typeLine, e.title, e.build, e.owner, e.crafter, e.shop,
    ...(it.implicitMods ?? []), ...(it.explicitMods ?? []), ...(it.enchantMods ?? [])].join('\n').toLowerCase()
}

const base = computed(() => (rotation.value?.items ?? []).filter(e =>
  (selectedBuild.value === 'all' || e.build === selectedBuild.value)
  && (!lowFeeOnly.value || e.feeDivines <= (rotation.value?.lowFeeDivines ?? 0))
  && (!onlineOnly.value || e.status === 'online')
  && (!query.value.trim() || query.value.toLowerCase().trim().split(/\s+/).every(w => haystack(e).includes(w)))))

/** Category chips with the count of items each would show (the other filters applied). */
const slotCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const e of base.value) counts.set(e.slot, (counts.get(e.slot) ?? 0) + 1)
  return [...(rotation.value?.slots ?? [])].sort((a, b) => SLOT_ORDER.indexOf(a) - SLOT_ORDER.indexOf(b))
    .map(s => ({ slot: s, count: counts.get(s) ?? 0 }))
})

const shown = computed(() => {
  const list = base.value.filter(e => selectedSlot.value === 'all' || e.slot === selectedSlot.value)
  const by: Record<SortKey, (a: MirrorServiceItem, b: MirrorServiceItem) => number> = {
    'fee-asc': (a, b) => a.feeDivines - b.feeDivines,
    'fee-desc': (a, b) => b.feeDivines - a.feeDivines,
    copies: (a, b) => b.copiesMirrored - a.copiesMirrored,
    name: (a, b) => a.item.name.localeCompare(b.item.name),
  }
  return [...list].sort(by[sortBy.value])
})

const countdown = computed(() => {
  if (!rotation.value) return ''
  const left = Math.max(0, rotation.value.nextRotationAt - now.value)
  const mins = Math.floor(left / 60_000)
  const hrs = Math.floor(mins / 60)
  const secs = Math.floor((left % 60_000) / 1000)
  return hrs > 0 ? `${hrs}h ${String(mins % 60).padStart(2, '0')}m` : `${mins % 60}m ${String(secs).padStart(2, '0')}s`
})

const mirrorInDiv = computed(() =>
  rotation.value?.divineChaos ? Math.round(rotation.value.mirrorChaos / rotation.value.divineChaos) : 0)

async function load() {
  loading.value = true
  error.value = ''
  try {
    rotation.value = await api<MirrorServiceResponse>('GET', '/api/le/mirror-service')
    if (selectedBuild.value !== 'all' && !rotation.value.builds.includes(selectedBuild.value)) selectedBuild.value = 'all'
    if (selectedSlot.value !== 'all' && !rotation.value.slots.includes(selectedSlot.value)) selectedSlot.value = 'all'
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}

/** The item as the game's Ctrl+C text: Path of Building imports it with "Create custom" / paste. */
async function copyForPob(item: ApiItem) {
  try {
    await navigator.clipboard.writeText(itemText(item))
    toast('Item text copied: paste it into Path of Building (Items, Create custom)', 'info')
  } catch {
    toast('Clipboard not available', 'error')
  }
}

async function mirrorSimulated(entry: MirrorServiceItem) {
  if (!ensureProfile()) return
  if (settings.confirmBuy
    && !confirm(`Mirror "${entry.item.name} ${entry.item.typeLine}" for 1 Mirror of Kalandra + ${entry.feeDivines} Divine Orbs (fee)? The copy you get is Mirrored.`)) return
  busyId.value = entry.id
  try {
    const res = await api<{ message: string; copiesMirrored: number }>(
      'POST', profileUrl(session.profile, '/mirror-service'), { serviceId: entry.id })
    entry.copiesMirrored = res.copiesMirrored
    toast(res.message)
    await refresh()
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    busyId.value = null
  }
}

async function travelToShop(entry: MirrorServiceItem) {
  if (!ensureProfile()) return
  busyId.value = entry.id
  try {
    const res = await api<{ message: string }>('POST', profileUrl(session.profile, '/mirror-service/travel'), { serviceId: entry.id })
    toast(`${res.message}: buy the Mirrored copy at Faustus (1 Mirror + ${entry.feeDivines} Divines)`)
  } catch (e) {
    toast((e as Error).message, 'error')
  } finally {
    busyId.value = null
  }
}

function resetFilters() {
  query.value = ''
  selectedSlot.value = 'all'
  selectedBuild.value = 'all'
  lowFeeOnly.value = false
  onlineOnly.value = false
}

onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    const before = Math.floor(now.value / 3_600_000)
    now.value = Date.now()
    // A new rotation, or a new hour (shops come back from AFK or go AFK): fetch again.
    const due = rotation.value && (now.value >= rotation.value.nextRotationAt || Math.floor(now.value / 3_600_000) !== before)
    if (due && !loading.value) void load()
  }, 1000)
})

onUnmounted(() => {
  if (timer !== null) clearInterval(timer)
})
</script>

<template>
  <section class="ms-wrap">
    <header class="ms-header">
      <div class="ms-head-main">
        <div class="ms-title-row">
          <Icon name="mirror" class="ms-title-icon" />
          <h2 class="ms-title">Mirror Service</h2>
          <span v-if="rotation" class="ms-badge">New items every {{ rotation.rotationHours }}h · next in {{ countdown }}</span>
        </div>
        <p class="ms-sub">
          Perfect 3.29.3 crafts and famous Standard items held by mirror shops. You pay the shop its <strong>fee</strong> and bring the
          <strong>Mirror of Kalandra</strong> that makes your copy; the copy is <strong>Mirrored</strong> and cannot be modified.
        </p>
      </div>
      <div v-if="rotation" class="ms-rates">
        <div>League Day <strong>{{ rotation.leagueDay }}</strong></div>
        <div>1 Mirror ≈ <strong>{{ mirrorInDiv.toLocaleString('en-US') }} Div</strong></div>
        <button type="button" class="btn btn-small" :disabled="loading" @click="load">
          <Icon name="refresh" class="ms-btn-ico" /> Refresh
        </button>
      </div>
    </header>

    <div v-if="rotation" class="ms-filters">
      <div class="ms-cats">
        <button type="button" class="ms-cat" :class="{ active: selectedSlot === 'all' }" @click="selectedSlot = 'all'">
          All items <span class="ms-count">({{ base.length }})</span>
        </button>
        <button v-for="c in slotCounts" :key="c.slot" type="button" class="ms-cat"
          :class="{ active: selectedSlot === c.slot, empty: !c.count }" @click="selectedSlot = c.slot">
          {{ SLOT_LABELS[c.slot] ?? c.slot }} <span class="ms-count">({{ c.count }})</span>
        </button>
      </div>
      <div class="ms-toolbar">
        <input v-model="query" class="ms-search" type="search" placeholder="Search name, base, mods, owner …" aria-label="Search the Mirror Service">
        <select v-model="selectedBuild" class="ms-select" aria-label="Build">
          <option value="all">All builds</option>
          <option v-for="b in rotation.builds" :key="b" :value="b">{{ b }}</option>
        </select>
        <select v-model="sortBy" class="ms-select" aria-label="Sort">
          <option value="fee-asc">Fee: lowest first</option>
          <option value="fee-desc">Fee: highest first</option>
          <option value="copies">Most copied</option>
          <option value="name">Name</option>
        </select>
        <label class="ms-check"><input v-model="lowFeeOnly" type="checkbox"> Low fee (≤ {{ rotation.lowFeeDivines }} Div)</label>
        <label class="ms-check"><input v-model="onlineOnly" type="checkbox"> Online only</label>
        <span class="ms-total">{{ shown.length }} {{ shown.length === 1 ? 'item' : 'items' }}</span>
      </div>
    </div>

    <div v-if="error" class="ms-error">{{ error }}</div>
    <div v-else-if="loading && !rotation" class="ms-empty">Loading the Mirror Service …</div>
    <div v-else-if="!shown.length" class="ms-empty">
      No item matches these filters.
      <button type="button" class="btn btn-small" @click="resetFilters">Clear filters</button>
    </div>

    <div v-else class="ms-grid">
      <article v-for="entry in shown" :key="entry.id" class="ms-card" :class="{ afk: entry.status === 'afk' }">
        <div class="ms-card-head">
          <span class="ms-build-line" :title="entry.build">{{ entry.title }}</span>
          <span class="ms-status" :class="entry.status">
            <i class="ms-dot" />{{ entry.status === 'online' ? 'Online now' : 'AFK' }}
          </span>
        </div>

        <div class="ms-card-item show-sockets">
          <ItemIcon :item="entry.item" />
          <ItemPopup :item="entry.item" />
        </div>

        <div class="ms-fee">
          <div class="ms-fee-main">
            Fee: <span class="ms-amount">{{ entry.feeDivines }}</span><span class="ms-times">×</span>
            <img v-if="divineCurrency?.image" :src="divineCurrency.image" alt="Divine Orb" title="Divine Orb" class="ms-cur-img">
            <span v-else>Divine Orb</span>
          </div>
          <div class="ms-fee-sub">
            (and 1<span class="ms-times">×</span><img v-if="mirrorCurrency?.image" :src="mirrorCurrency.image" alt="Mirror of Kalandra" title="Mirror of Kalandra" class="ms-cur-img ms-cur-small"><span v-else>Mirror</span>
            to copy the item)
          </div>
          <div v-if="rotation?.divineChaos" class="ms-total-eq" title="Fee plus the Mirror at today's exchange rate">
            ≈ {{ Math.round(entry.totalChaos / rotation.divineChaos).toLocaleString('en-US') }} Div in total
          </div>
        </div>

        <dl class="ms-people">
          <div><dt>Owner</dt><dd>{{ entry.owner }}</dd></div>
          <div><dt>Contact</dt><dd :title="entry.shop">{{ entry.crafter }}</dd></div>
        </dl>
        <div class="ms-shop-line">{{ entry.shop }} · {{ entry.copiesMirrored }} {{ entry.copiesMirrored === 1 ? 'copy' : 'copies' }} made</div>

        <div class="ms-actions">
          <button type="button" class="btn btn-small ms-btn-sec" title="Copy the item text for Path of Building" @click="copyForPob(entry.item)">
            <Icon name="copy" class="ms-btn-ico" /> Copy for PoB
          </button>
          <button v-if="session.state?.game" type="button" class="btn ms-btn-primary"
            :disabled="busyId === entry.id || entry.status === 'afk'"
            :title="entry.status === 'afk' ? 'The shop is AFK: back after the full hour' : 'Travel to the shop\'s hideout and buy the Mirrored copy from Faustus'"
            @click="travelToShop(entry)">
            {{ busyId === entry.id ? 'Travelling …' : 'Travel to Shop' }}
          </button>
          <button v-else type="button" class="btn ms-btn-primary"
            :disabled="busyId === entry.id || entry.status === 'afk'"
            :title="entry.status === 'afk' ? 'The shop is AFK: back after the full hour' : 'Pay 1 Mirror + the fee from your wallet and get a Mirrored copy'"
            @click="mirrorSimulated(entry)">
            {{ busyId === entry.id ? 'Mirroring …' : 'Request Service' }}
          </button>
        </div>
      </article>
    </div>
  </section>
</template>

<style>
.ms-wrap { padding: 14px 18px 28px; }
.ms-header {
  display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap;
  padding: 12px 16px; margin-bottom: 12px;
  background: linear-gradient(135deg, rgba(65, 48, 22, 0.55), rgba(20, 18, 15, 0.85));
  border: 1px solid var(--brown-border);
}
.ms-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ms-title-icon { width: 22px; height: 22px; color: #e8c77b; }
.ms-title { margin: 0; color: #f0d799; font: 400 22px var(--font-caps); letter-spacing: 0.4px; }
.ms-badge { padding: 2px 8px; font-size: 12px; color: #e8c77b; background: rgba(120, 88, 30, 0.35); border: 1px solid #6b5326; }
.ms-sub { margin: 6px 0 0; font-size: 13px; color: var(--text); max-width: 760px; }
.ms-sub strong { color: var(--text-light); }
.ms-rates { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; font-size: 13px; color: var(--text); }
.ms-rates strong { color: #f0d799; }
.ms-btn-ico { width: 13px; height: 13px; vertical-align: -2px; margin-right: 4px; }

.ms-filters {
  display: flex; flex-direction: column; gap: 10px; padding: 10px 12px; margin-bottom: 14px;
  background: rgba(15, 14, 12, 0.7); border: 1px solid var(--panel-line);
}
.ms-cats { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 6px; }
.ms-cat {
  padding: 6px 8px; font: 14px var(--font-caps); color: var(--text); text-align: left; cursor: pointer;
  background: #1a1815; border: 1px solid #383024;
}
.ms-cat:hover { border-color: #7c6233; color: var(--text-light); }
.ms-cat.active { background: var(--brown-bg); border-color: #b48a3e; color: #f7e4b4; }
.ms-cat.empty { opacity: 0.5; }
.ms-count { font-family: sans-serif; font-size: 11px; color: #9c8a6c; }
.ms-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ms-search {
  flex: 1 1 260px; min-width: 0; padding: 6px 10px; font-size: 13px; color: var(--text-light);
  background: #0d0c0a; border: 1px solid #383024;
}
.ms-search:focus { outline: none; border-color: #b48a3e; }
.ms-select { padding: 5px 6px; font-size: 13px; color: var(--text-light); background: #0d0c0a; border: 1px solid #383024; }
.ms-check { display: flex; align-items: center; gap: 5px; font-size: 13px; color: var(--text); cursor: pointer; white-space: nowrap; }
.ms-total { margin-left: auto; font-size: 12px; color: #9c8a6c; }

.ms-error { padding: 12px; color: #e05555; background: rgba(80, 0, 0, 0.35); text-align: center; }
.ms-empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 32px; color: #888; font-style: italic; }

.ms-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr)); gap: 12px; align-items: start; }
.ms-card {
  display: flex; flex-direction: column; gap: 10px; padding: 10px 12px 12px;
  background: var(--row-a); border: 1px solid #3a2f1d; box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.45);
}
.ms-card:hover { border-color: #7c6233; }
.ms-card.afk { opacity: 0.6; }
.ms-card-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.ms-build-line { font-family: var(--font-caps); font-size: 14px; color: #9db7c9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ms-status { display: flex; align-items: center; gap: 5px; font-size: 11px; white-space: nowrap; }
.ms-status.online { color: #7fbf6a; }
.ms-status.afk { color: #c9a45a; }
.ms-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.ms-card-item { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.ms-card-item .item-icon { background: radial-gradient(rgba(180, 140, 50, 0.22), rgba(0, 0, 0, 0.3) 50%, transparent 75%); }
.ms-card-item .item-popup { width: 100%; max-width: 100%; }

.ms-fee { padding: 8px; text-align: center; background: rgba(26, 22, 16, 0.85); border: 1px solid #5c4824; }
.ms-fee-main { display: flex; align-items: center; justify-content: center; gap: 4px; font: 18px var(--font-caps); color: #e2c799; }
.ms-fee-sub { display: flex; align-items: center; justify-content: center; gap: 3px; margin-top: 2px; font-size: 12px; color: #a89370; }
.ms-amount { color: #fff; font-weight: 600; }
.ms-times { color: #8c7b5f; }
.ms-cur-img { width: 24px; height: 24px; object-fit: contain; }
.ms-cur-small { width: 18px; height: 18px; }
.ms-total-eq { margin-top: 4px; font-size: 11px; color: #8c7b5f; }

.ms-people { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin: 0; text-align: center; }
.ms-people dt { font-size: 10px; letter-spacing: 0.6px; text-transform: uppercase; color: #8c7b5f; }
.ms-people dd { margin: 0; font-family: var(--font-caps); font-size: 14px; color: var(--text-light); }
.ms-shop-line { font-size: 11px; color: #8c7b5f; text-align: center; }

.ms-actions { display: grid; grid-template-columns: auto 1fr; gap: 8px; }
.ms-btn-sec { white-space: nowrap; }
.ms-btn-primary {
  padding: 7px 10px; font-family: var(--font-caps); font-size: 14px;
  background: linear-gradient(180deg, #5e4418, #3b2a0e); border-color: #9e7832; color: #f8e6bc;
}
.ms-btn-primary:hover:not(:disabled) { background: linear-gradient(180deg, #76561f, #4c3612); }
.ms-btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
</style>
