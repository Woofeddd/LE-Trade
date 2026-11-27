// Opens the Market console (le-cli.ts watch) in its own window when the server starts (Windows), once per port: a
// console still open from an earlier start (node --watch restarts, mod restarts) is reused, not doubled.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const consoleLockFile = (port: string | number) => join(tmpdir(), `le-trade-market-console-${port}.pid`)

function alive(pid: number): boolean { try { process.kill(pid, 0); return true } catch { return false } }

/** Opens the console window unless one for this port is already open. Returns what happened, for the log. */
export function openMarketConsole(port: number): string {
  if (process.platform !== 'win32') return 'market console: only on Windows (run "npm run le -w server -- watch")'
  const lock = consoleLockFile(port)
  if (existsSync(lock)) { const pid = Number(readFileSync(lock, 'utf8')); if (pid && alive(pid)) return `market console already open (pid ${pid})` }
  const q = (s: string) => `"${s}"`
  // Same Node and loader as this server (tsx from source), without --watch; the bundle runs as plain node.
  const execArgs = process.execArgv.filter(a => a !== '--watch' && !a.startsWith('--watch-'))
  const line = ['start', q('LE.trade Market'), q(process.execPath), ...execArgs.map(a => (/[\s"]/.test(a) ? q(a) : a)), q(process.argv[1]),
    '--le-cli', 'watch', '--url', `http://localhost:${port}`].join(' ')
  const child = spawn('cmd.exe', ['/d', '/s', '/c', line], { cwd: process.cwd(), detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
  child.unref()
  return 'market console opened (set LE_MARKET_CONSOLE=0 to turn it off)'
}
