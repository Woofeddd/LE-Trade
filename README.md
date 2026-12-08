## THANKS TO LootSloot ([marshmellion](https://github.com/marshmellion)) for helping!

# LE.trade

A local, simulated league trade market for [LocalExile](https://github.com/LocalExile/LocalExile). LocalExile is not an
official Grinding Gear Games product, and neither is LE.trade.

> **LocalExile is not part of LE.trade:** get LocalExile yourself. LE.trade needs LocalExile's development build
> (`main` at commit `c23dcebab`, after v0.7.2-beta, built as `0.7.3-dev`); older builds are not supported. LocalExile's own files
> stay as they are. **One client patch:** the mod turns off the game client's Trade Market rate limit by changing 5 bytes
> of LocalExile's client copy `Client\Game.patched.exe` (setting "Turn off the client's Trade Market rate limit", on by
> default): [CLIENT-PATCH.md](CLIENT-PATCH.md).

## Status: public test (0.4.1, pre-release)

Back up your LocalExile folder before installing, and please report what you run into.

## What it does

- **Trade site** at `http://localhost:3100/` (or `/letrade` in game chat), modeled after the Path of Exile trade site:
  categories, bases, rarity (incl. Unique Relic), stat groups (and / not / if / count / weight), pseudo stats,
  weapon, armour, socket, requirement and misc filters.
- **Simulated league market:** sellers and buyers of several kinds, repricing, price history, a League Clock
  (`League day: N` in the header; `/letrade day <n>` to jump). Prices follow Path of Exile 3.29 data, a little
  different each league.
- **In game:** the Trade Market panel searches LE.trade, items you buy arrive in the game; list your own items in
  Faustus's Merchant Tab (Ctrl + click with a price), collect earnings from Faustus.
- **Currency Exchange:** Faustus trades every currency item at LE.trade's 3.29 prices for the league day.
- **Services:** rent aura bots that join your party in game, follow you, buff you with native buff-bar icons (30 minutes),
  and apply full party scaling (extra monster life with solo-life stun/ailment thresholds, difficulty & MF party panel
  indicators, currency/IIQ/IIR loot bonuses, and flask charge gains); sell items and bulk currency to Wanted requests,
  take crafting jobs with a deadline, and kill bosses for clients (bring your own key). Rewards go to Faustus's Merchant
  earnings.
- **Wealth:** net worth from your stash, inventory and unclaimed Merchant earnings, with history.
- **Sign-in and chat:** sign in with your LocalExile account; global chat and direct messages for everyone on the same
  server (LAN is off by default, setting "Reachable on the LAN").

## Install

In **Waypoint**, open Browse, add this repository by its URL, and install LE.trade Bridge from there.

By hand: download `le-trade-bridge-<version>.zip` from the [releases](../../releases) and unpack it into
`Mods/Binaries/le-trade-bridge/` of your LocalExile folder.

Uninstall: delete `Mods/Binaries/le-trade-bridge/`. To undo the client patch first, turn the setting off and start
the game once. Market data stays in `data/mods/le-trade-bridge/`.

## Settings (Waypoint)

- **Performance:** Low end / Normal / High end / Custom. Low end for weak CPUs or little RAM; Custom shows the single
  values (offers, market size, tick, memory limit, history days).
- **Faustus trades at LE.trade's economy** (on), **Reachable on the LAN** (off), **Port** (3100).

## Known limits in 0.4.1

- Services are new: aura bots wear no gear, and boss-kill clients do not scale boss life. Ordering a craft and posting a
  Wanted request are not built yet (marked WIP).
- Heist contracts, Heist gear, Heist objectives and the Mirrored Tablet cannot be traded (LocalExile cannot store them).
- Some item groups (incubators, memories, charms, many Necropolis embers) are estimated from similar items.
- Sign-in runs over plain HTTP: use the LAN option only on a network you trust.

## Report a bug / suggest something

Open an [issue](../../issues) with the form. Please give LE.trade and LocalExile versions, what you did, what happened,
and the lines from `logs/live-gateway.log` or the mod's `server.log`. LE.trade must work offline: suggestions that need
live internet services at runtime are out of scope.

## Source

- `le-trade/server`: the LE.trade server (market simulation, trade API), `le-trade/web`: its web UI
- `le-trade/mod/le-trade-bridge`: the LocalExile mod; `mods.json`: the index Waypoint reads
- Development: `le-trade/README.md`

## Releases

Each mod is released on its own, from the tag `<id>-v<version>`, with the asset `<id>-<version>.zip`: the folder that
goes into `Mods/Binaries/<id>/`. Releases marked as pre-release are test builds.
