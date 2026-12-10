<script setup lang="ts">
// Small line icons drawn for LE.trade (24x24, stroke = currentColor).
defineProps<{ name: 'search' | 'history' | 'settings' | 'about' | 'plus' | 'down' | 'up' | 'close' | 'refresh' | 'copy' | 'target' | 'bag' | 'check' | 'chart' | 'coins' | 'mirror' | 'scroll'
  | 'shop' | 'tab-normal' | 'tab-premium' | 'tab-quad' | 'tab-merchant' }>()
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="name === 'search'"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5.5 5.5" /></template>
    <template v-else-if="name === 'history'"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></template>
    <template v-else-if="name === 'settings'"><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></template>
    <template v-else-if="name === 'about'"><circle cx="12" cy="12" r="8.5" /><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6M12 16.8v.2" /></template>
    <template v-else-if="name === 'plus'"><path d="M12 5v14M5 12h14" /></template>
    <template v-else-if="name === 'down'"><path d="m6 9 6 6 6-6" /></template>
    <template v-else-if="name === 'up'"><path d="m6 15 6-6 6 6" /></template>
    <template v-else-if="name === 'close'"><path d="M6 6l12 12M18 6 6 18" /></template>
    <template v-else-if="name === 'refresh'"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></template>
    <template v-else-if="name === 'copy'"><rect x="8" y="8" width="12" height="12" rx="1" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></template>
    <template v-else-if="name === 'target'"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></template>
    <template v-else-if="name === 'bag'"><path d="M5 8h14l-1 12H6Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></template>
    <template v-else-if="name === 'check'"><path d="m5 12 5 5 9-10" /></template>
    <template v-else-if="name === 'coins'"><ellipse cx="9" cy="7" rx="5.5" ry="2.5" /><path d="M3.5 7v4c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5V7" /><path d="M9.5 15.4c.9 1.2 3 2.1 5.5 2.1 3 0 5.5-1.1 5.5-2.5v-4c0-1.4-2.5-2.5-5.5-2.5" /><path d="M20.5 15v4c0 1.4-2.5 2.5-5.5 2.5S9.5 20.4 9.5 19v-3.6" /></template>
    <template v-else-if="name === 'chart'"><path d="M4 4v16h16" /><path d="m7 15 4-4 3 3 5-6" /></template>
    <template v-else-if="name === 'mirror'"><ellipse cx="12" cy="10.5" rx="6" ry="7.5" /><path d="M9.5 7.5 13 11M11 6l3.5 3.5M12 18v3.5M9 21.5h6" /></template>
    <template v-else-if="name === 'scroll'"><path d="M7 4h11a2 2 0 0 1 2 2v1h-3" /><path d="M17 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1h10v1" /><path d="M7 4a2 2 0 0 0-2 2v11M9 9h5M9 12.5h5" /></template>
    <template v-else-if="name === 'shop'"><path d="M3.5 9 5 4h14l1.5 5Z" /><path d="M3.5 9a2.8 2.8 0 0 0 5.7 0 2.8 2.8 0 0 0 5.6 0 2.8 2.8 0 0 0 5.7 0" /><path d="M5 11.5V20h14v-8.5M10 20v-5h4v5" /></template>
    <template v-else-if="name === 'tab-normal'"><rect x="4" y="4" width="16" height="16" rx="1" /><path d="M9.3 4v16M14.7 4v16M4 9.3h16M4 14.7h16" /></template>
    <template v-else-if="name === 'tab-premium'"><path d="M13 5H4v15h15v-8" /><path d="M9 5v15M14 12v8M4 10h15M4 15h15" /><path d="m18.5 2.5 1.1 2.2 2.4.3-1.8 1.7.4 2.4-2.1-1.1-2.1 1.1.4-2.4L15 5l2.4-.3Z" /></template>
    <template v-else-if="name === 'tab-quad'"><rect x="3" y="3" width="8" height="8" /><rect x="13" y="3" width="8" height="8" /><rect x="3" y="13" width="8" height="8" /><rect x="13" y="13" width="8" height="8" /><path d="M7 3v8M3 7h8M17 3v8M13 7h8M7 13v8M3 17h8M17 13v8M13 17h8" /></template>
    <template v-else-if="name === 'tab-merchant'"><path d="M12 3.5V20M8 20.5h8M4.5 6.5h15" /><path d="M4.5 6.5 2 13M4.5 6.5 7 13M19.5 6.5 17 13M19.5 6.5 22 13" /><path d="M2 13a2.5 2.5 0 0 0 5 0ZM17 13a2.5 2.5 0 0 0 5 0Z" /></template>
  </svg>
</template>
