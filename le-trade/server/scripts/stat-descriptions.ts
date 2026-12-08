// The client's stat description files (English lines, as LocalExile's game-pack writes them): parsed for the importers.
export type Desc = { stats: string[]; variants: { when: string[]; text: string; handlers: [string, number][] }[] }
/** Parses the client's stat_descriptions.txt (English only): "description", stat ids, then one variant per line. */
export function parseDescriptions(text: string): Desc[] {
  const out: Desc[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== 'description') continue
    const head = lines[++i].trim().split(/\s+/)
    const stats = head.slice(1, 1 + Number(head[0]))
    const count = Number(lines[++i].trim())
    const variants: Desc['variants'] = []
    for (let k = 0; k < count; k++) {
      const l = lines[++i].trim()
      const q1 = l.indexOf('"'), q2 = l.lastIndexOf('"')
      const when = l.slice(0, q1).trim().split(/\s+/)
      const tokens = l.slice(q2 + 1).trim().split(/\s+/).filter(Boolean)
      const handlers: [string, number][] = []
      for (let t = 0; t < tokens.length; t++) {
        if (tokens[t] === 'reminderstring') { t++; continue }
        if (/^\d+$/.test(tokens[t + 1] ?? '')) { handlers.push([tokens[t], Number(tokens[t + 1])]); t++ }
      }
      variants.push({ when, text: l.slice(q1 + 1, q2), handlers })
    }
    out.push({ stats, variants })
  }
  return out
}
