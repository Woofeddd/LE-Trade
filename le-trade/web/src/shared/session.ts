// What both pages share: the active Profile (the player name, kept in localStorage), the market state
// (League Phase, rates) and the Profile's wallet and sales, polled from the server; plus toasts.
import { reactive } from 'vue'
import { api, profileUrl, type LeState, type Profile } from './api'

const KEY = 'le.profile'
export const PROFILE_RE = /^[A-Za-z0-9_\- ]{1,32}$/

function readProfile(): string {
  const fromUrl = new URLSearchParams(location.search).get('profile')
  if (fromUrl && PROFILE_RE.test(fromUrl)) { saveProfile(fromUrl); return fromUrl }
  try { return localStorage.getItem(KEY) || '' } catch { return '' }
}
function saveProfile(v: string) { try { localStorage.setItem(KEY, v) } catch { /* private mode */ } }

export interface Toast { id: number; text: string; kind: 'success' | 'error' | 'info' }

export const session = reactive({
  profile: readProfile(),
  state: null as LeState | null,
  data: null as Profile | null,
  toasts: [] as Toast[],
})

let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'success', ms = 3500) {
  const t = { id: ++toastId, text, kind }
  session.toasts.push(t)
  setTimeout(() => { session.toasts.splice(session.toasts.indexOf(t), 1) }, ms)
}

/** Asks for the player name; false when cancelled or invalid. */
export function chooseProfile(): boolean {
  const name = (prompt('Character name (profile):', session.profile) || '').trim()
  if (!PROFILE_RE.test(name)) {
    if (name) toast('Use 1–32 letters, digits, spaces, "-" or "_"', 'error')
    return false
  }
  session.profile = name
  saveProfile(name)
  void refresh()
  return true
}
export const ensureProfile = () => !!session.profile || chooseProfile()

const salesListeners: (() => void)[] = []
/** Called after new sales were announced (the inventory page reloads its stash then). */
export const onSales = (f: () => void) => { salesListeners.push(f) }

/** Toasts for Listings sold since the last look, remembered per Profile so a sale is announced once. */
function announceSales(p: Profile) {
  const key = `le.lastSale.${p.name}`
  let last = 0
  try { last = Number(localStorage.getItem(key) || 0) } catch { /* ignore */ }
  const fresh = (p.sales || []).filter(s => s.at > last)
  if (!fresh.length) return
  try { localStorage.setItem(key, String(fresh[0].at)) } catch { /* ignore */ }
  if (!last) return // first visit: no flood of old sales
  for (const s of fresh.slice(0, 3).reverse()) toast(`Sold: ${s.item} for ${s.price.amount} ${s.price.currency}`)
  if (fresh.length > 3) toast(`${fresh.length - 3} more items sold`)
  salesListeners.forEach(f => f())
}

export async function refresh(): Promise<void> {
  try {
    const jobs: Promise<unknown>[] = [api<LeState>('GET', '/api/le/state').then(s => { session.state = s })]
    if (session.profile) jobs.push(api<Profile>('GET', profileUrl(session.profile)).then(d => { session.data = d; announceSales(d) }))
    else session.data = null
    await Promise.all(jobs)
  } catch { /* server restarting */ }
}

let timer = 0
export function startPolling(ms = 5000) {
  void refresh()
  clearInterval(timer)
  timer = window.setInterval(refresh, ms)
}

export function walletText(w: Record<string, number> | undefined): string {
  return Object.entries(w ?? {}).map(([c, n]) => `${n} ${c}`).join(' · ')
}

export function ago(t: number | string): string {
  const m = (Date.now() - new Date(t).getTime()) / 60000
  if (m < 1) return 'just now'
  if (m < 60) return `${Math.round(m)} minute${Math.round(m) === 1 ? '' : 's'} ago`
  if (m < 1440) return `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? '' : 's'} ago`
  const d = Math.round(m / 1440)
  return d === 1 ? 'yesterday' : `${d} days ago`
}
