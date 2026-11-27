// Dev command for a running LE.trade server: npm run le -w server -- <command> (see src/dev/le-cli.ts).
import { runCli } from '../src/dev/le-cli.ts'
try { await runCli(process.argv.slice(2)) } catch (e) {
  console.error(`error: ${(e as Error).message}${(e as Error).message.includes('fetch failed') ? ' (is the server running? --url / LE_TRADE_URL)' : ''}`)
  process.exit(1)
}
