// LE.trade's own web UI: the trade search (/trade/...), the inventory (/account/inventory), the wealth tracker
// (/account/wealth), the price-check overlay (/overlay, PLAN-OVERLAY.md) and the Price Lab (/pricelab).
// Built into web/dist and served by the LE.trade server; in development the server runs Vite as middleware.
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const page = (name: string) => fileURLToPath(new URL(`./${name}.html`, import.meta.url))

export default defineConfig({
  plugins: [vue()],
  base: '/',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: { input: { trade: page('trade'), inventory: page('inventory'), wealth: page('wealth'), overlay: page('overlay'), pricelab: page('pricelab') } },
  },
})
