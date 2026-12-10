// One language's data for the i18n layer: the UI dictionary, the game's names and mod templates, and the few
// labels ItemPopup draws itself. Loaded on demand (index.ts), so English pages never download a dictionary.
export interface Pack {
  /** html lang attribute. */
  htmlLang: string
  /** A character of the language's script: a query with one is a translated name to resolve to English. */
  script: RegExp
  /** UI strings by their English text. */
  ui: Record<string, string>
  /** English strings shown bilingual, 中文[ENGLISH]; empty: the translation alone, also in the item popup. */
  bilingual: Set<string>
  /** Phrases built by concatenation: the English prefix, its translation; the rest of the line follows. */
  prefix: [string, string][]
  /** Lines with numbers, by pattern. */
  rules: [RegExp, string][]
  /** Base types, uniques and other game names. */
  names: Record<string, string>
  /** Mod line templates, numbers as #: "#% increased maximum Life". */
  statmap: Record<string, string>
  /** What ItemPopup prints itself: influence names, requirement and property names, flags. */
  item: {
    influence: Record<string, string>
    req: Record<string, string>
    prop: Record<string, string>
    requires: string; itemLevel: string; unidentified: string; split: string; mirrored: string; corrupted: string; note: string
    /** "{0} item" for an influence's title. */
    influenceItem: string
  }
  /** A seller's "<league mechanic> farmer" label. */
  farmer: (what: string) => string
}

let current: Pack | null = null

/** The loaded language's data; null on English pages. */
export const pack = (): Pack | null => current
export function setPack(p: Pack | null): void { current = p }
