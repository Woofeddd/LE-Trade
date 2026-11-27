<script setup lang="ts">
import { session } from './session'
</script>

<template>
  <TransitionGroup tag="div" name="toast" class="toasts">
    <div v-for="t in session.toasts" :key="t.id" class="toast" :class="'toast-' + t.kind">{{ t.text }}</div>
  </TransitionGroup>
</template>
