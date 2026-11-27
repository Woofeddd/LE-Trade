// Seeded RNG (mulberry32) so the Market Stock is reproducible for tests.
export class Rng {
  private s: number
  constructor(seed: number) { this.s = seed >>> 0 }
  /** The generator's position: `new Rng(r.state)` continues exactly where `r` is (saved with the Market Stock). */
  get state(): number { return this.s >>> 0 }
  next(): number {
    let t = (this.s += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)) }
  pick<T>(arr: readonly T[]): T { return arr[Math.floor(this.next() * arr.length)] }
  weighted<T>(items: readonly T[], weight: (t: T) => number): T | undefined {
    const total = items.reduce((s, i) => s + weight(i), 0)
    if (total <= 0) return undefined
    let r = this.next() * total
    for (const i of items) { r -= weight(i); if (r <= 0) return i }
    return items[items.length - 1]
  }
  /** Exponentially distributed sample with the given mean. */
  exp(mean: number): number { return -Math.log(1 - this.next()) * mean }
  /** Log-normal factor around 1. */
  logNormal(sigma: number): number {
    const u = 1 - this.next(), v = this.next()
    return Math.exp(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v))
  }
}

/** Walker / Vose alias table: O(1) weighted draws from a fixed list (one rng.next() per draw). */
export class AliasTable<T> {
  private prob: Float64Array
  private alias: Int32Array
  readonly empty: boolean
  constructor(readonly items: readonly T[], weights: readonly number[]) {
    const n = items.length, total = weights.reduce((a, b) => a + Math.max(0, b), 0)
    this.prob = new Float64Array(n); this.alias = new Int32Array(n); this.empty = !(total > 0)
    if (this.empty) return
    const p = weights.map(w => (Math.max(0, w) * n) / total), small: number[] = [], large: number[] = []
    p.forEach((x, i) => (x < 1 ? small : large).push(i))
    while (small.length && large.length) {
      const s = small.pop()!, l = large.pop()!
      this.prob[s] = p[s]; this.alias[s] = l
      p[l] += p[s] - 1
      ;(p[l] < 1 ? small : large).push(l)
    }
    for (const i of [...small, ...large]) this.prob[i] = 1
  }
  sample(rng: Rng): T | undefined {
    if (this.empty) return undefined
    const x = rng.next() * this.items.length, i = Math.floor(x)
    return this.items[x - i < this.prob[i] ? i : this.alias[i]]
  }
}
