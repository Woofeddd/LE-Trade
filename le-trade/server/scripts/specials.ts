// Special listings (specials.json): shows one of each kind and how premium bases and Delve minion bases are valued.
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { generateForced, generateItem, withMod } from '../src/domain/generator.ts'
import { bug, floorDivines, reflect, specials } from '../src/domain/specials.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { farmItem } from '../src/domain/farmers.ts'
import type { Item } from '../src/domain/types.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const rng = new Rng(7)
const show = (title: string, it: Item | null) => {
  if (!it) { console.log(`== ${title}: (none)`); return }
  console.log(`== ${title}: ${it.name} ${it.baseType} [${it.rarity}] fair ${fairValueChaos(it, phase)}c floor ${floorDivines(it)} div ${it.special ? '| ' + it.special.label : ''}${it.mirrored ? ' | Mirrored' : ''}${it.influences ? ' | ' + Object.keys(it.influences).join('+') : ''}${it.synthesised ? ' | synth' : ''}${it.fractured ? ' | fractured' : ''}${it.sockets ? ' | sockets ' + it.sockets.join(' ') : ''}`)
  for (const m of it.implicits ?? []) console.log('   (i) ' + m.lines.map(l => l.text).join(' / '))
  for (const m of it.mods ?? []) console.log(`   ${m.kind[0]} ${m.lines.map(l => l.text).join(' / ')}${m.fractured ? ' (fractured)' : ''}`)
}
const rare = (category: string, base?: string) => generateForced(rng, phase, { category, base, ilvl: 86, normal: false, magic: false })
show('Simplex rare', rare('accessory.amulet', 'Simplex Amulet'))
show('Helical rare', rare('accessory.ring', 'Helical Ring'))
let r = rare('accessory.ring'); while (r.influences || r.synthesised || r.veiled || r.fractured || r.corrupted) r = rare('accessory.ring')
show('Reflected ring', reflect(rng, r))
for (const k of Object.keys(specials.bugged.kinds)) {
  const cat = k === 'abyssSocket' ? 'accessory.belt' : k === 'extraSockets' ? 'armour.gloves' : k === 'extraAffix' ? 'accessory.amulet' : 'armour.chest'
  let it = rare(cat, k === 'extraAffix' ? 'Simplex Amulet' : undefined)
  for (let t = 0; t < 20 && it.baseType === 'Stygian Vise'; t++) it = rare(cat)
  show('bugged ' + k, bug(rng, it, k))
}
const chest = rare('armour.chest'); withMod(rng, chest, 'MaximumMinionCountSpectreDelve'); show('+1 spectre chest', chest)
// How often premium bases come up among generated rings / amulets.
const n = 20000, seen = new Map<string, number>()
for (let i = 0; i < n; i++) { const it = generateItem(rng, phase); if (it.slot === 'ring' || it.slot === 'amulet') seen.set(it.baseType, (seen.get(it.baseType) ?? 0) + 1) }
console.log('premium bases in', n, 'listings:', Object.keys(specials.premiumBases).map(b => `${b} ${seen.get(b) ?? 0}`).join(', '))
// Mirror-tier crafts.
let shown = 0
for (let i = 0; i < 40000 && shown < 3; i++) { const f = farmItem(rng, phase, 0.3); if (f?.farmer === 'mirrorCrafter') { show(`mirror craft (floor ${f.minDivines} div, toward 1 mirror ${f.towardTop?.toFixed(2)})`, f.item); shown++ } }
