// One-shot offline snapshot importer for poe.fashion MTX showcases (Task 5).
// Never called at runtime: pulls public showcase pages once, decodes their Astro props,
// verifies every cosmetic item against LocalExile 3.29.3c MtxTypes + MtxTypeGameSpecific +
// ItemisedVisualEffect + MicrotransactionSlot SQL tables, and writes server/src/data/poe-fashion.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../src/paths.ts'

const LOCALEXILE_SQL = process.argv[2] ?? 'E:/LocalExile/main-c23d/sql/updates/client'
const OUT = join(DATA_DIR, 'poe-fashion.json')

function decodeHtml(s: string): string {
  return s
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
}

function unwrapAstro(v: unknown): unknown {
  if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number') return v
  const [tag, payload] = v
  if (tag === 0) {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const out: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(payload as Record<string, unknown>)) out[k] = unwrapAstro(val)
      return out
    }
    return payload
  }
  if (tag === 1 && Array.isArray(payload)) return payload.map(unwrapAstro)
  return payload
}

interface VerifiedMtx {
  name: string
  hash: number
  mtxId: string
  recordId: number
  slotGroups: number[]
  hasVisual: boolean
}

function loadLocalExileMtx(): { byName: Map<string, VerifiedMtx>; slotGroupOf: Map<number, number> } {
  const slotSql = readFileSync(join(LOCALEXILE_SQL, '2026_11_09_162805_MicrotransactionSlot.sql'), 'utf8')
  const slotGroupOf = new Map<number, number>()
  for (const m of slotSql.matchAll(/^\(\d+,\s*(\d+),\s*\d+,\s*'[^']*',\s*(?:\d+|NULL),\s*\d+,\s*\d+,\s*\d+,\s*\d+,\s*\d+,\s*(\d+)\)/gm)) {
    slotGroupOf.set(Number(m[1]), Number(m[2]))
  }

  // ItemisedVisualEffect: (_row, Mtx, VisualEffect, VisualIdentity, Stats, ItemClasses, BaseItemTypes, __col6, __col7, __col8, ...)
  const iveSql = readFileSync(join(LOCALEXILE_SQL, '2026_11_09_162805_ItemisedVisualEffect.sql'), 'utf8')
  const iveByMtxRow = new Map<number, { slotGroups: number[]; hasVisual: boolean }>()
  for (const m of iveSql.matchAll(/^\(\d+,\s*(\d+),\s*(\d+|NULL),\s*(\d+|NULL),\s*'(\[[^\]]*\])',\s*'\[[^\]]*\]',\s*'\[[^\]]*\]',\s*\d+,\s*'\[[^\]]*\]',\s*'(\[[^\]]*\])'/gm)) {
    const mtxRow = Number(m[1])
    const hasVisual = m[2] !== 'NULL' || m[3] !== 'NULL' || m[4] !== '[]'
    const slotGroups = (JSON.parse(m[5]) as number[])
    iveByMtxRow.set(mtxRow, { slotGroups, hasVisual })
  }

  const gsSql = readFileSync(join(LOCALEXILE_SQL, '2026_11_09_162805_MtxTypeGameSpecific.sql'), 'utf8')
  const gsByTypeRow = new Map<number, { gsRow: number; hash: number }>()
  for (const m of gsSql.matchAll(/^\((\d+),\s*(\d+),\s*(\d+),/gm)) {
    const gsRow = Number(m[1])
    const typeRow = Number(m[2])
    const hash = Number(m[3])
    if (!gsByTypeRow.has(typeRow)) gsByTypeRow.set(typeRow, { gsRow, hash })
  }

  const mtSql = readFileSync(join(LOCALEXILE_SQL, '2026_11_09_162805_MtxTypes.sql'), 'utf8')
  const byName = new Map<string, VerifiedMtx>()
  for (const m of mtSql.matchAll(/^\((\d+),\s*'((?:[^']|'')*)',\s*(\d+),\s*'((?:[^']|'')*)'/gm)) {
    const row = Number(m[1])
    const mtxId = m[2].replaceAll("''", "'")
    const gs = gsByTypeRow.get(row)
    if (!gs) continue
    const ive = iveByMtxRow.get(gs.gsRow)
    if (!ive || !ive.hasVisual) continue
    const name = m[4].replaceAll("''", "'").trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (!byName.has(key)) {
      byName.set(key, { name, hash: gs.hash, mtxId, recordId: row + 1, slotGroups: ive.slotGroups, hasVisual: ive.hasVisual })
    }
  }
  return { byName, slotGroupOf }
}

function mapSlot(label: string, seenSlots: Set<number>): number | null {
  const s = label.trim().toLowerCase()
  if (s === 'helmet' || s === 'helmet skin') return 7
  if (s.startsWith('helmet attachment')) return seenSlots.has(8) ? (seenSlots.has(21) ? null : 21) : 8
  if (s === 'body armour' || s === 'armour skin') return 9
  if (s === 'back attachment' || s === 'armour attachment') return 10
  if (s === 'gloves' || s === 'gloves skin') return 11
  if (s === 'boots' || s === 'boots skin') return 12
  if (s === 'footprints' || s === 'footprints effect') return 13
  if (s === 'apparition') return 14
  if (s === 'character effect') return 15
  if (s === 'hip attachment') return 33
  if (s === 'weapon skin (left)' || s === 'weapon skin (main hand)' || s === 'weapon skin') return seenSlots.has(1) ? 4 : 1
  if (s === 'weapon skin (right)' || s === 'weapon skin (off hand)' || s === 'shield skin' || s === 'quiver skin') return 4
  if (s === 'weapon effect (left)' || s === 'weapon effect (main hand)' || s === 'weapon effect') return seenSlots.has(2) ? 5 : 2
  if (s === 'weapon effect (right)' || s === 'weapon effect (off hand)') return 5
  return null
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': 'LE.trade offline snapshotter' } })
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.text()
}

interface FashionPiece {
  slot: number
  slotLabel: string
  name: string
  hash: number
  recordId: number
  mtxId: string
}

interface FashionCombo {
  id: string
  title: string
  author: string
  game: string
  theme: string
  url: string
  pieces: FashionPiece[]
  matched: number
  total: number
  unmatched: string[]
}

async function main() {
  const { byName, slotGroupOf } = loadLocalExileMtx()
  console.log(`Loaded ${byName.size} LocalExile 3.29.3c renderable ItemisedVisualEffect MTX names`)

  const browseUrls = [
    'https://poe.fashion/browse-showcases?game=poe1&sort=viewCount_desc',
    'https://poe.fashion/browse-showcases?sort=viewCount_desc',
    'https://poe.fashion/browse-showcases?sort=createdAt_desc',
  ]
  const ids = new Set<string>()
  for (const url of browseUrls) {
    const html = await fetchText(url)
    for (const m of html.matchAll(/\/showcase\/([a-z0-9]+)/g)) ids.add(m[1])
  }
  const allIds = [...ids]
  console.log(`Discovered ${allIds.length} unique showcase IDs on poe.fashion`)

  const combos: FashionCombo[] = []
  let idx = 0
  const workers = Array.from({ length: 4 }, async () => {
    while (idx < allIds.length) {
      const id = allIds[idx++]
      const url = `https://poe.fashion/showcase/${id}`
      try {
        const html = await fetchText(url)
        let data: { title?: string; authorName?: string; gameTag?: string; themeLabel?: string; cosmetics?: { slotLabel: string; name: string }[] } | null = null
        for (const m of html.matchAll(/props="([^"]+)"/g)) {
          if (!m[1].includes('cosmetics')) continue
          const parsed = JSON.parse(decodeHtml(m[1])) as Record<string, unknown>
          const unwrapped = unwrapAstro([0, parsed]) as Record<string, unknown>
          if (Array.isArray(unwrapped.cosmetics)) {
            data = unwrapped as typeof data
            break
          }
        }
        if (!data || !data.cosmetics?.length) continue
        const seenSlots = new Set<number>()
        const pieces: FashionPiece[] = []
        const unmatched: string[] = []
        let wearableTotal = 0
        for (const c of data.cosmetics) {
          const name = decodeHtml(String(c.name ?? '')).trim()
          const slotLabel = decodeHtml(String(c.slotLabel ?? '')).trim()
          const slot = mapSlot(slotLabel, seenSlots)
          if (slot === null || seenSlots.has(slot)) continue
          wearableTotal++
          const hit = byName.get(name.toLowerCase())
          const expectedGroup = slotGroupOf.get(slot)
          if (hit && (expectedGroup === undefined || hit.slotGroups.includes(expectedGroup))) {
            seenSlots.add(slot)
            pieces.push({ slot, slotLabel, name: hit.name, hash: hit.hash, recordId: hit.recordId, mtxId: hit.mtxId })
          } else {
            unmatched.push(`${slotLabel}: ${name}`)
          }
        }
        // Require at least 4 verified renderable pieces including body armour (slot 9).
        if (pieces.length >= 4 && seenSlots.has(9)) {
          combos.push({
            id,
            title: decodeHtml(String(data.title ?? id)).trim(),
            author: decodeHtml(String(data.authorName ?? '')).trim(),
            game: decodeHtml(String(data.gameTag ?? '')).trim(),
            theme: decodeHtml(String(data.themeLabel ?? '')).trim(),
            url,
            pieces,
            matched: pieces.length,
            total: wearableTotal,
            unmatched,
          })
        }
      } catch (e) {
        console.warn(`skip ${id}: ${(e as Error).message}`)
      }
    }
  })
  await Promise.all(workers)

  combos.sort((a, b) => b.matched - a.matched || a.unmatched.length - b.unmatched.length || a.title.localeCompare(b.title))
  const snapshot = {
    source: 'https://poe.fashion',
    fetchedAt: new Date().toISOString(),
    clientVersion: '3.29.3c',
    count: combos.length,
    combos,
  }
  writeFileSync(OUT, JSON.stringify(snapshot, null, 2) + '\n')
  console.log(`Wrote ${combos.length} verified renderable combos (${combos.filter(c => c.unmatched.length === 0).length} 100% matched) to ${OUT}`)
  for (const c of combos.slice(0, 20)) {
    console.log(`  ${c.id} "${c.title}" (${c.theme || '-'}) by ${c.author}: ${c.matched}/${c.total} | ${c.pieces.map(p => `${p.slot}:${p.name}`).join(', ')}`)
  }
}

void main()
