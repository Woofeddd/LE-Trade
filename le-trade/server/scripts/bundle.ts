// Bundles the server for the le-trade-bridge mod (ADR 0007): dist/le-trade-server.mjs and its fill worker
// dist/le-trade-worker.mjs, with data/ and web/dist beside it,
// run by LocalExile's own Node (Tools\node\node.exe). No node_modules at the player's: fastify is inside the bundle,
// SQLite is Node's own. Usage: npm run bundle -w server (builds the web UI first when web/dist is missing).
import { cpSync, existsSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const server = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(server, 'dist')
const webDist = join(server, '..', 'web', 'dist')
if (!existsSync(join(webDist, 'trade.html'))) throw new Error('web/dist is missing: run "npm run build" in le-trade first')

rmSync(out, { recursive: true, force: true })
const started = Date.now()
await build({
  // The server, and the worker threads of a market fill (domain/listing-worker.ts), which the server starts beside it.
  entryPoints: { 'le-trade-server': join(server, 'src', 'index.ts'), 'le-trade-worker': join(server, 'src', 'domain', 'listing-worker.ts') },
  outdir: out,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  minify: false,
  sourcemap: 'linked',
  legalComments: 'linked',
  define: { __LE_BUNDLED__: 'true' },
  // Development only (--web-dev): never loaded in the bundle.
  external: ['vite', '@vitejs/plugin-vue'],
  // fastify's packages are CommonJS: give the ESM bundle a require.
  banner: { js: "import { createRequire as __leCreateRequire } from 'node:module'; const require = __leCreateRequire(import.meta.url);" },
  logLevel: 'warning',
})
// data/builds/: raw scrapes for scripts/import-build-demand.ts (44 MB), not read at runtime.
cpSync(join(server, 'src', 'data'), join(out, 'data'), { recursive: true, filter: f => f !== join(server, 'src', 'data', 'builds') })
cpSync(webDist, join(out, 'web', 'dist'), { recursive: true })
const size = statSync(join(out, 'le-trade-server.mjs')).size
console.log(`bundled in ${Date.now() - started} ms: dist/le-trade-server.mjs (${(size / 1024).toFixed(0)} KB), dist/le-trade-worker.mjs, data/, web/dist/`)
