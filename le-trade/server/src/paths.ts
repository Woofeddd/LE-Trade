// Where the server finds its files. From source this file is server/src/paths.ts; bundled (le-trade-server.mjs, ADR 0007)
// it is part of that one file, with data/ and web/dist beside it. Each can be moved by its env variable.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

declare const __LE_BUNDLED__: boolean | undefined
/** True in the bundle (esbuild defines it), false when run from source. */
export const BUNDLED = typeof __LE_BUNDLED__ !== 'undefined' && __LE_BUNDLED__

const here = dirname(fileURLToPath(import.meta.url))

/** The JSON data (items, phases, currencies, ninja, …): server/src/data, or data/ beside the bundle. */
export const DATA_DIR = process.env.LE_DATA_DIR ?? join(here, 'data')
/** The web UI's folder (its build is WEB_DIR/dist): le-trade/web, or web/ beside the bundle. */
export const WEB_DIR = process.env.LE_WEB_DIR ?? (BUNDLED ? join(here, 'web') : join(here, '..', '..', 'web'))
/** The icon mirror: server/cdn-cache, or cdn-cache/ beside the bundle (the mod points it into data/mods). */
export const CDN_CACHE = process.env.LE_CDN_CACHE ?? (BUNDLED ? join(here, 'cdn-cache') : join(here, '..', 'cdn-cache'))
/** The database: server/le-trade.db, or le-trade.db beside the bundle (the mod points it into data/mods). */
export const DB_FILE = process.env.LE_DB ?? (BUNDLED ? join(here, 'le-trade.db') : join(here, '..', 'le-trade.db'))
