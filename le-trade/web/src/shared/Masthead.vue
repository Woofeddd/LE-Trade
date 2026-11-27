<script setup lang="ts">
// Page header: the LE.trade wordmark, and in the top-left corner the status bar
// (Profile and wallet; on the trade page the League Phase and the divine rate).
import { api } from './api'
import { chooseProfile, refresh, session, toast, walletText } from './session'

const props = defineProps<{ page: 'trade' | 'inventory' }>()
const emit = defineEmits<{ marketChanged: []; showSales: [] }>()

async function setPhase(e: Event) {
  try {
    await api('PUT', '/api/le/phase', { phase: (e.target as HTMLSelectElement).value })
    toast('League phase changed – market regenerated')
    await refresh()
    emit('marketChanged')
  } catch (err) { toast((err as Error).message, 'error') }
}

async function newLeague() {
  if (!confirm('Start a new offline league? The market is regenerated with a new roll; your items, currency and listings stay.')) return
  try {
    await api('POST', '/api/le/league', {})
    toast('New league started – market regenerated')
    await refresh()
    emit('marketChanged')
  } catch (err) { toast((err as Error).message, 'error') }
}
void props
</script>

<template>
  <header class="masthead">
    <div class="status-bar">
      <div class="status-row">
        <template v-if="session.profile">
          <span>Logged in as <a href="#" class="status-profile" title="Change profile" @click.prevent="chooseProfile()">{{ session.profile }}</a></span>
          <span v-if="session.data" class="status-wallet">{{ walletText(session.data.wallet) }}</span>
        </template>
        <a v-else href="#" @click.prevent="chooseProfile()">Choose profile</a>
      </div>
      <div class="status-row status-row-small">
        <template v-if="page === 'trade' && session.state">
          <label>League phase:
            <select class="status-select" :value="session.state.phase.id" @change="setPhase">
              <option v-for="p in session.state.phases" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </label>
          <a href="#" title="New offline league: new meta prices, luck and first appearances" @click.prevent="newLeague">New league</a>
          <span>1 Divine = {{ Math.round(session.state.rates.divine ?? 0) }}c</span>
        </template>
        <template v-if="page === 'inventory'">
          <a href="/trade">Back to Trade</a>
          <a href="#" @click.prevent="emit('showSales')">Sales ({{ session.data?.sales.length ?? 0 }})</a>
        </template>
      </div>
    </div>
    <a class="wordmark" href="/trade" title="LE.trade">
      <span class="wordmark-crest" aria-hidden="true" />
      <span class="wordmark-title">LE<span class="wordmark-dot">.</span>trade</span>
      <span class="wordmark-sub">Market of LocalExile</span>
    </a>
  </header>
</template>

<style>
.masthead { position: relative; height: 168px; display: flex; align-items: center; justify-content: center; }
.masthead::before {
  /* horizon glow behind the wordmark */
  content: ''; position: absolute; left: 10%; right: 10%; top: 20px; height: 140px; pointer-events: none;
  background: radial-gradient(ellipse at 50% 55%, rgba(200, 166, 90, 0.16), transparent 65%);
}
.status-bar {
  position: absolute; left: 0; top: 0; z-index: 2; padding: 4px 14px 6px; min-width: 300px;
  background: linear-gradient(90deg, rgba(0, 0, 0, 0.85), rgba(0, 0, 0, 0.55) 80%, transparent);
  font-size: 12px; color: #8b7a5e;
}
.status-row { display: flex; gap: 14px; align-items: center; min-height: 18px; }
.status-row-small { font-family: var(--font-caps); font-size: 14px; }
.status-row a { color: #4aa3df; }
.status-profile { font-weight: bold; }
.status-wallet { color: #777; }
.status-select { margin-left: 4px; color: #4aa3df; background: #111; border: 1px solid #333; font: 12px var(--font-body); }

.wordmark { position: relative; display: flex; flex-direction: column; align-items: center; text-decoration: none !important; }
.wordmark-crest {
  width: 30px; height: 30px; margin-bottom: 4px; transform: rotate(45deg);
  border: 2px solid var(--gold); box-shadow: 0 0 12px rgba(200, 166, 90, 0.5), inset 0 0 0 5px #000, inset 0 0 0 7px rgba(200, 166, 90, 0.6);
}
.wordmark-title {
  font: 800 64px/1 var(--font-title); letter-spacing: 0.04em;
  background: linear-gradient(180deg, #fff3cf 0%, #e9cf9f 35%, #b48a3c 65%, #6f4f1c 100%);
  -webkit-background-clip: text; background-clip: text; color: transparent;
  filter: drop-shadow(0 2px 0 #000) drop-shadow(0 0 10px rgba(0, 0, 0, 0.9));
}
.wordmark-dot { color: transparent; }
.wordmark-sub { margin-top: 4px; font: 600 15px var(--font-title); letter-spacing: 0.35em; color: #a38d6d; text-transform: uppercase; }
</style>
