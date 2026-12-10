<script setup lang="ts">
// Page header: the LE.trade wordmark, and in the top-left corner the status bar
// (Profile; on the trade page the league day the market is on and the divine rate).
import { computed } from 'vue'
import LoginDialog from './LoginDialog.vue'
import { chooseProfile, requireProfile, session } from './session'

const props = defineProps<{ page: 'trade' | 'inventory' | 'wealth' }>()
const emit = defineEmits<{ showSales: [] }>()

/** The league day shown: the day the market is on now (whole days, as the game counts them). */
const leagueDay = computed(() => Math.max(1, Math.floor(session.state?.day ?? Number(session.state?.phase.leagueDay ?? 1))))

void props
</script>

<template>
  <header class="masthead">
    <div class="status-bar">
      <div class="status-row">
        <template v-if="session.profile">
          <span>Logged in as <a href="#" class="status-profile" :title="session.fromGame ? 'Your character in game on this computer' : 'Change profile'" @click.prevent="chooseProfile()">{{ session.profile }}</a><span v-if="session.fromGame" class="status-game"> (in game)</span></span>
        </template>
        <a v-else href="#" @click.prevent="requireProfile()">{{ session.auth ? 'Log in' : 'Choose profile' }}</a>
      </div>
      <div class="status-row status-row-small">
        <template v-if="page === 'trade' && session.state">
          <span title="The day of the league the market is on now (in game: /letrade day <n> moves it)">League day: <b class="status-day">{{ leagueDay }}</b></span>
          <span>1 Divine = {{ Math.round(session.state.rates.divine ?? 0) }}c</span>
          <span v-if="session.state.filling !== undefined" title="The market is being built; searches already find what is listed so far">Market building: {{ Math.floor(session.state.filling * 100) }}%</span>
        </template>
        <template v-if="page === 'wealth'">
          <a href="/trade">Back to trade</a>
          <span v-if="session.state">1 Divine = {{ Math.round(session.state.rates.divine ?? 0) }}c</span>
        </template>
        <template v-if="page === 'inventory'">
          <a href="/trade">Back to trade</a>
          <a href="#" @click.prevent="emit('showSales')">Sales ({{ session.data?.sales.length ?? 0 }})</a>
        </template>
      </div>
    </div>
    <a class="wordmark" href="/trade" title="LE.trade">
      <span class="wordmark-crest" aria-hidden="true" />
      <span class="wordmark-title">LE<span class="wordmark-dot">.</span>trade</span>
      <span class="wordmark-sub">Market of LocalExile</span>
    </a>
    <LoginDialog v-if="session.loginOpen" />
  </header>
</template>

<style>
.masthead { position: relative; height: 160px; display: flex; align-items: center; justify-content: center; }
.status-bar { position: absolute; left: 0; top: 0; z-index: 2; padding: 8px 16px; color: var(--text); font-size: 12px; }
.status-row { display: flex; gap: 16px; align-items: center; min-height: 20px; }
.status-row-small { font-family: var(--font-caps); font-size: 14px; color: var(--text-muted); }
.status-row a { color: var(--link); }
.status-profile { color: var(--text-light) !important; }
.status-game { color: var(--ok); }
.status-day { color: var(--text-light); font-weight: normal; }

.wordmark { display: flex; flex-direction: column; align-items: center; gap: 8px; text-decoration: none !important; }
.wordmark-crest {
  width: 24px; height: 24px; margin-bottom: 4px; transform: rotate(45deg);
  border: 1px solid var(--gold); box-shadow: inset 0 0 0 4px var(--page-bg), inset 0 0 0 5px var(--gold);
}
.wordmark-title { color: var(--text-light); font: 600 56px/1 var(--font-title); letter-spacing: 0.02em; }
.wordmark-dot { color: inherit; }
.wordmark-sub { color: var(--text); font: 400 18px/1 var(--font-caps); letter-spacing: 0.04em; }
</style>
