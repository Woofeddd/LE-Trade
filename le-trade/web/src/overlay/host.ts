// The overlay page and its native host (le-trade/overlay-host: WebView2 on Windows, WebKitGTK on Linux), PLAN-OVERLAY.md.
// Host -> page: window.leOverlay.receive({ type: 'item-text', rawText, x, y, pinned }) (evaluated script).
// Page -> host: window.ipc.postMessage(JSON) with { type: 'close' | 'open-url' | 'set-interactive' | 'size' }.
// Without a host (a plain browser: Wayland fallback, Steam Deck, second monitor) the page takes pasted item text.

/** maxHeight: the monitor's height in CSS pixels (the card's highest). */
export interface ItemTextMessage { type: 'item-text'; rawText: string; x?: number; y?: number; pinned?: boolean; maxHeight?: number }
/** hidden: the host hid the card (Esc in the game). */
export type HostMessage = ItemTextMessage | { type: 'pin'; pinned: boolean } | { type: 'hidden' }
/** size: the card's size in CSS pixels, 0 x 0 when there is none (the host then hides its window). */
type ToHost = { type: 'close' } | { type: 'open-url'; url: string } | { type: 'set-interactive'; value: boolean } | { type: 'size'; w: number; h: number }

declare global {
  interface Window {
    ipc?: { postMessage(message: string): void }
    leOverlay?: { receive(message: HostMessage): void }
  }
}

/** Whether a native host runs this page. */
export const hosted = () => typeof window.ipc?.postMessage === 'function' || new URLSearchParams(location.search).has('host')

export function toHost(m: ToHost): boolean {
  if (typeof window.ipc?.postMessage !== 'function') return false
  window.ipc.postMessage(JSON.stringify(m))
  return true
}

export function onHostMessage(fn: (m: HostMessage) => void): void {
  const queued: HostMessage[] = (window as unknown as { __leOverlayQueue?: HostMessage[] }).__leOverlayQueue ?? []
  window.leOverlay = { receive: fn }
  for (const m of queued) fn(m)
}
