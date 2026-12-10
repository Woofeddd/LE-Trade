<script setup lang="ts">
// Sign-in with the LocalExile account (server: api/auth.ts): account or character name and the password the game
// client uses. Signed in, it shows the account's characters to switch between, and Log out. A character in game on
// this computer signs in by itself (auto login), so this dialog is for other computers and for switching.
import { nextTick, onMounted, ref } from 'vue'
import { login, loginClosed, logout, session, useProfile } from './session'

const name = ref(session.profile || '')
const password = ref('')
const error = ref('')
const busy = ref(false)
const first = ref<HTMLInputElement>()

async function submit() {
  if (!name.value.trim() || busy.value) return
  busy.value = true; error.value = ''
  try { await login(name.value.trim(), password.value); password.value = ''; loginClosed() } catch (e) { error.value = (e as Error).message } finally { busy.value = false }
}
function pick(p: string) { useProfile(p); loginClosed() }
function key(e: KeyboardEvent) { if (e.key === 'Escape') loginClosed() }
onMounted(() => { void nextTick(() => first.value?.focus()) })
</script>

<template>
  <div class="ld-backdrop" @mousedown.self="loginClosed" @keydown="key">
    <section class="ld" role="dialog" aria-modal="true" aria-labelledby="ld-title">
      <header id="ld-title" class="ld-title">{{ session.account ? 'Your account' : 'Log in' }}</header>
      <div v-if="session.account" class="ld-body">
        <p class="ld-text">Logged in as <b>{{ session.account }}</b><template v-if="session.fromGame"> (your character is in game on this computer)</template>.</p>
        <div class="ld-label">Trade as</div>
        <div class="ld-profiles">
          <button v-for="p in session.profiles" :key="p" type="button" class="btn btn-small" :class="{ 'ld-on': p.toLowerCase() === session.profile.toLowerCase() }" @click="pick(p)">{{ p }}</button>
        </div>
        <div class="ld-buttons">
          <button type="button" class="btn" @click="loginClosed">Close</button>
          <button type="button" class="btn btn-brown" @click="logout">Log out</button>
        </div>
      </div>
      <form v-else class="ld-body" @submit.prevent="submit">
        <p class="ld-text">Use your LocalExile account, the one you log in to the game with.</p>
        <label class="ld-label" for="ld-name">Account or character name</label>
        <input id="ld-name" ref="first" v-model="name" class="field ld-field" autocomplete="username" maxlength="32">
        <label class="ld-label" for="ld-pass">Password</label>
        <input id="ld-pass" v-model="password" class="field ld-field" type="password" autocomplete="current-password">
        <p v-if="error" class="ld-error" role="alert">{{ error }}</p>
        <div class="ld-buttons">
          <button type="button" class="btn" @click="loginClosed">Cancel</button>
          <button type="submit" class="btn btn-brown" :disabled="busy || !name.trim()">{{ busy ? 'Checking…' : 'Log in' }}</button>
        </div>
      </form>
    </section>
  </div>
</template>

<style>
.ld-backdrop { position: fixed; inset: 0; z-index: 950; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0, 0, 0, 0.7); }
.ld {
  width: 380px; max-width: 100%; border: 1px solid #3a3226; background: #100f0d; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.7);
}
.ld-title { padding: 8px 0; text-align: center; color: var(--text-light); font: 20px var(--font-caps); background: #1a1712; border-bottom: 1px solid var(--brown-border); }
.ld-body { display: flex; flex-direction: column; gap: 8px; padding: 16px 20px; }
.ld-text { margin: 0 0 6px; color: var(--text); font-size: 12px; }
.ld-text b { color: var(--text-light); }
.ld-label { color: var(--text); font: 14px var(--font-caps); }
.ld-field { width: 100%; }
.ld-error { margin: 4px 0 0; color: var(--bad); font-size: 12px; }
.ld-profiles { display: flex; flex-wrap: wrap; gap: 4px; }
.ld-on { border-color: #c8a85c; color: #fff; }
.ld-buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
</style>
