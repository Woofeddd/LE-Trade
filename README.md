# LE.trade

A local, simulated league trade market for [LocalExile](https://github.com/LocalExile/LocalExile): search, buy and sell
on a Path of Exile 3.29 league market that runs on your own PC, in the browser and in game. LocalExile is not an
official Grinding Gear Games product, and neither is LE.trade.

Thanks to LootSloot ([marshmellion](https://github.com/marshmellion)) for helping.

| | |
|---|---|
| **Mod** | `le-trade-bridge` (LE.trade Bridge) |
| **Release** | 0.4.1.a, mod version 0.4.2 (public test) |
| **Needs** | LocalExile development build `main` at `c23dcebab` (`0.7.3-dev`), game client 3.29.3c or 3.29.3d |
| **Optional** | LECE (LocalExile Client Extender) for the price menu, the map overlay and Autoprice |
| **Internet** | none at runtime: everything runs locally |

> **Back up your LocalExile folder before installing**, and please report what you run into.

## Install

### Waypoint (recommended, with updates)

1. Open **Waypoint -> Mods -> Browse**.
2. In **"Another mod repository"** enter `github.com/Woofeddd/LE-Trade` and add it.
3. Install **LE.trade Bridge** from the list. Waypoint installs the mod and, with LECE turned on, its client half, and
   offers new versions when they are released.
4. Start the game. LE.trade starts with it; open `http://localhost:3100/` or type `/letrade` in game chat.

For the in-game features (F8, F9, Autoprice) turn LECE on in **Waypoint -> Settings -> LECE** first, then install or
update LE.trade Bridge.

### By hand

Download `le-trade-bridge-<version>.zip` from the [releases](../../releases) and unpack it into
`Mods/Binaries/le-trade-bridge/` of your LocalExile folder. The LECE client half (`client/`, `client-assets/`) is
installed by Waypoint only; by hand you get the trade site and everything server-side.

### Uninstall

Remove the mod in Waypoint (or delete `Mods/Binaries/le-trade-bridge/`). To undo the client patch first, turn the
setting "Client rate limit off" off and start the game once. Market data stays in `data/mods/le-trade-bridge/`.

## What it does

### Trade site (`http://localhost:3100/`, in game `/letrade`)

- Search modelled on the official trade site: item and base search, every stat, pseudo sums, weapon, armour, socket,
  requirement, map, gem and misc filters, stat groups (and, not, if, count, weight), sorting.
- **Buy** puts the item straight into the game.
- Inventory and stash viewer: list an item for sale, equip and unequip by click or drag.
- Price history per item kind, market news, a **Wealth** page (your net worth with history), market chat and sign-in
  with your LocalExile account, and a **Price Lab** that shows how a price comes about.
- **Services:** rent aura bots, hand in items or bulk currency to Wanted requests, take crafting jobs with a deadline,
  and kill bosses for clients (bring your own key). Rewards go to Faustus's Merchant earnings.
- **Mirror Service:** mirror-tier rares from simulated mirror shops, with fee, filters and "Copy for PoB".

### In game

- **Trade Market panel** searches LE.trade; travel to the seller's hideout or the shared Market Hideout to buy.
- **Selling:** price items in Faustus's Merchant Tab; simulated buyers buy them, also while you are offline.
- **Faustus's Currency Exchange** at Path of Exile 3.29 prices for the league day, every one of 1,053 exchange items.
- **Price-check overlay (Ctrl+D)** over an item: Fair Value, mods as filters, cheapest offers, price trend.
- **Aura bots** join your party, follow you and share their auras through the game's own aura system, with Path of
  Exile's party scaling.
- **Boss kills always pay:** one client already pays more than the key; in the arena each client counts as a party
  member (more boss life, as in a real carry).

### With LECE

- **Autoprice:** "Autoprice" is the first entry of the Set Item Price currency list. Pick it and LE.trade sets its own
  price as the item's note, shown as if you had set it: whole Mirrors from 1 Mirror, whole Divines from 1 Divine,
  else Chaos.
- **Map overlay (F9):** map outline, dotted trace lines to waypoints, checkpoints, exits, objectives and bosses,
  monsters by rarity and packs with their size. Off by default; switches in LECE's mod menu.
- **Price menu (F8):** price factors per item class or item, with the average listing price now and with the factor,
  and a Rebuild market button.

### The simulated market

- Every 3.29 item: all bases, all uniques with their rolls and variants, gems (transfigured too), maps, flasks,
  tinctures, jewels and every misc group.
- Real item generation from the game's own mod pools and weights: influence, fractured, synthesised, crafted, corrupted.
- A league that moves: league phases, a league clock you can speed up, pause or jump, market events, buyers and sellers
  of several kinds. Each league rolls a different meta.
- Prices: uniques and gems from the 3.29 Allflame league for the league day, rares by what it costs to craft them,
  misc items from the 3.29 exchange history.

What changed in each version: the notes of the [releases](../../releases).

## Commands

| Command | What it does |
|---|---|
| `/letrade` | opens LE.trade in the browser |
| `/letrade time` | the market's league day and time speed |
| `/letrade day <n> [fresh]` | jump to league day n; `fresh` builds the market for it from scratch |
| `/letrade speed <x>`, `pause`, `resume` | market time at x real time, stopped, running again |
| `/letrade rebuild` | the market built again at today's league day |
| `/letrade reset confirm` | a new league from day 1; wallets, inventory and own listings stay |

## Settings (Waypoint -> Mods -> LE.trade Bridge)

- **Performance:** Low end / Normal / High end / Custom. Low end for weak CPUs or little RAM.
- **Faustus Currency Exchange** (on), **Reachable on the LAN** (off), **Port** (3100), **Price-check overlay** (on).
- **Client rate limit off** (on): see [the client patch](CLIENT-PATCH.md).
- Map overlay switches: LECE's mod menu in game.

## Known limitations

- **LocalExile version:** only the development build at `c23dcebab` (`0.7.3-dev`) is supported; LocalExile releases
  (`0.7.2-beta` and older) are not.
- **One client patch:** "Client rate limit off" changes 5 bytes of LocalExile's own client copy
  `Client\Game.patched.exe` to turn off the client's Trade Market rate limit ([details](CLIENT-PATCH.md)).
- **LECE features** (F8, F9, Autoprice) need LECE and a Waypoint install. Autoprice comes from a patch of the game's
  currency list: if another installed mod adds currency items too, the entry may show another name.
- **Autoprice** prices only items worth 1 chaos or more that LE.trade can read; otherwise chat tells you to set the
  price yourself.
- **Services:** ordering a craft and posting your own Wanted request are not built yet (marked WIP).
- **Not tradeable:** Heist contracts, Heist gear, Heist objectives and the Mirrored Tablet (LocalExile cannot store them).
- **Estimated prices:** some item groups (incubators, memories, charms, many Necropolis embers) are priced from similar
  items.
- **Sign-in runs over plain HTTP:** use the LAN option only on a network you trust.
- **Price-check overlay:** Windows (WebView2) and Linux (WebKitGTK).

## Report a bug / suggest something

Open an [issue](../../issues). Please give the LE.trade and LocalExile versions, what you did, what happened, and the
lines from `logs/live-gateway.log` or the mod's `server.log`. LE.trade must work offline: suggestions that need live
internet services at runtime are out of scope.

## Source

- `le-trade/server`: the LE.trade server (market simulation, trade API); `le-trade/web`: its web UI
- `le-trade/mod/le-trade-bridge`: the LocalExile mod; `le-trade/mod/le-trade-client`: its LECE client half
- `le-trade/tools/autoprice-patch`: builds the Autoprice entry of the game's currency list
- `mods.json`: the index Waypoint reads (its entry `mods/le-trade-bridge` only holds a README: Waypoint wants that
  path; the mod itself is `le-trade/mod/le-trade-bridge`); development: `le-trade/README.md`

## Releases

Each release is tagged `le-trade-bridge-v<version>` and carries `le-trade-bridge-<version>.zip` (with its `.sha256`):
the folder that goes into `Mods/Binaries/le-trade-bridge/`, plus the LECE client half Waypoint installs. Waypoint
only offers full releases: pre-releases are test builds it does not show.
