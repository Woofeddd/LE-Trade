# LE.trade

A local, simulated league trade market for [LocalExile](https://github.com/LocalExile/LocalExile): search, buy and sell
on a Path of Exile 3.29 league market that runs on your own PC, in the browser and in game. LocalExile is not an
official Grinding Gear Games product, and neither is LE.trade.

Thanks to LootSloot ([marshmellion](https://github.com/marshmellion)) for helping.

Thanks to ⎝⎝✧GͥOͣDͫ✧⎠⎠ ([Ashon95](https://github.com/Ashon95)) for the fix that loads the mod on LocalExile 0.7.3-beta ([#15](https://github.com/Woofeddd/LE-Trade/pull/15)).

Thanks to [jienile297-lang](https://github.com/jienile297-lang) for the Chinese translation of the web UI ([#5](https://github.com/Woofeddd/LE-Trade/pull/5)). The site is in English, Chinese and Russian: pick the language at the top right of the page.

The Russian game names and mod lines come from [Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade) (MIT, Alexander Drozdov).

The in-game Simplified Chinese overlay embeds **Noto Sans SC Regular** (weight 400), licensed under the
[SIL Open Font License 1.1](le-trade/mod/le-trade-client/localization/OFL-NotoSansSC.txt). It is used only for the
native overlay's text; the game's own fonts and archives are not modified.

The in-game Trade Market panel also shows its filter group titles, filter labels and option text in Simplified
Chinese. The bridge translates only those display fields of `/api/trade/data/filters`, `/stats` and `/items` with the
embedded `trade-market-zh.json`; IDs, option values, numeric ranges and item/stat search data stay untouched, and the
JSON is returned as raw UTF-8 just like the official API.

| | |
|---|---|
| **Mod** | `le-trade-bridge` (LE.trade Bridge) |
| **Release** | 0.4.9 (public test) |
| **Needs** | LocalExile `0.9.1-beta` (`4069a1d2c`), game client 3.29.3c or 3.29.3d |
| **Optional** | LECE (LocalExile Client Extender, built against 1.8.1) for the price check (Ctrl+D), the price menu (F8) and the map overlay (F9) |
| **Internet** | none at runtime: everything runs locally |

> **Back up your LocalExile folder before installing**, and please report what you run into.

## Install

### Waypoint (recommended, with updates)

1. Open **Waypoint -> Mods -> Browse**.
2. In **"Another mod repository"** enter `github.com/Woofeddd/LE-Trade` and add it.
3. Install **LE.trade Bridge** from the list. Waypoint installs the mod and, with LECE turned on, its client half, and
   offers new versions when they are released.
4. Start the game. LE.trade starts with it; open `http://localhost:3100/` or type `/letrade` in game chat.

For the in-game features (F8, F9) turn LECE on in **Waypoint -> Settings -> LECE** first, then install or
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
- **Services:** rent bots, hand in items or bulk currency to Wanted requests, take crafting jobs with a deadline,
  and kill bosses for clients (bring your own key). Craft and Wanted rewards grow with how hard the asked mods are.
  Rewards go to Faustus's Merchant earnings.
- **Mirror Service:** mirror-tier rares from simulated mirror shops, with fee, filters and "Copy for PoB".
- **Shop:** buy Normal, Premium, Quad and Merchant Stash Tabs for in-game currency. A new tab shows after the next
  area change.
- **Selling:** your own listings sell within a session: minutes at a fair price, hours when overpriced.

### In game

- **Trade Market panel** searches LE.trade; travel to the seller's hideout or the shared Market Hideout to buy.
- **Selling:** price items in Faustus's Merchant Tab; simulated buyers buy them, also while you are offline.
- **Faustus's Currency Exchange** at Path of Exile 3.29 prices for the league day, every one of 1,053 exchange items.
- **Price check in the browser:** copy an item in the game (Ctrl+C) and paste it at `http://localhost:3100/overlay`.
- **Rentable bots** (up to 3 at once), each a real 3.29 build in full gear and MTX, join your party and follow you, with
  Path of Exile's party scaling: **aura bots** share their auras through the game's own aura system, **link bots** link
  Flame, Protective or Destructive Link onto you, **curse bots** curse the monsters around them with Blasphemy, and
  **MF cullers** put their own Item Rarity and Quantity on your rare and unique kills where they beat yours.
- **Boss kills for every pinnacle LocalExile has**, Uber included: one client already pays more than the key; in the
  arena each client counts as a party member (more boss life, as in a real carry).
- **Map sellers** in the Market Hideout sell every map, with a Merchant Tab per tier and one for Special maps.

### With LECE

- **Price check (Ctrl+D)** over an item: Fair Value, mods as filters, cheapest offers, price trend, in a window beside the
  mouse. Esc or moving the mouse away closes it, Ctrl+Alt+D keeps it open. Both keys can be changed in LECE.
- **Map overlay (F9):** map outline, dotted trace lines to waypoints, checkpoints, exits, objectives and bosses,
  monsters by rarity and packs with their size, and a red star on every ground item your item filter marks with a
  Red Star minimap icon. Off by default; switches in LECE's mod menu.
- **Autoprice** as the first entry of Set Item Price: LE.trade prices the item for you (see Known limitations).
- **Price menu (F8):** price factors per item class or item, with the average listing price now and with the factor,
  and a Rebuild market button.

### The simulated market

- Every 3.29 item: all bases, all uniques with their rolls and variants, gems (transfigured too), maps of every tier
  (Nightmare, Originator, 8-mod and unique maps too), flasks,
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

- **Performance:** Low end / Normal / High end / Maximum / Custom. Low end for weak CPUs or little RAM, Maximum for 200,000 items plus maps.
- **Faustus Currency Exchange** (on), **Reachable on the LAN** (off), **Port** (3100).
- **Client rate limit off** (on): see [the client patch](CLIENT-PATCH.md).
- Map overlay switches: LECE's mod menu in game.

## Known limitations

- **LocalExile version:** only `0.9.1-beta` is supported; older LocalExile releases and development builds before it
  are not.
- **One client patch:** "Client rate limit off" changes 5 bytes of LocalExile's own client copy
  `Client\Game.patched.exe` to turn off the client's Trade Market rate limit ([details](CLIENT-PATCH.md)).
- **LECE features** (Ctrl+D, F8, F9) need LECE and a Waypoint install.
- **Autoprice needs a second game start:** the client half (LECE) writes the "Autoprice" entry of Set Item Price into
  `Client\Mods\le-trade-bridge\files\data\` at game start, built from the client's own tables (no new rows, so no
  start crash as in 0.4.2). The game reads its tables before mods load, so the entry shows from the next start on, and
  again one start after each Waypoint update. The entry renames the unused "Infused Engineer's Orb".
- **Services:** ordering a craft and posting your own Wanted request are not built yet (marked WIP).
- **Not tradeable:** Heist contracts, Heist gear, Heist objectives and the Mirrored Tablet (LocalExile cannot store them).
- **Estimated prices:** some item groups (incubators, memories, charms, many Necropolis embers) are priced from similar
  items.
- **Sign-in runs over plain HTTP:** use the LAN option only on a network you trust.

## Report a bug / suggest something

Open an [issue](../../issues). Please give the LE.trade and LocalExile versions, what you did, what happened, and the
lines from `logs/live-gateway.log` or the mod's `server.log`. LE.trade must work offline: suggestions that need live
internet services at runtime are out of scope.

## Source

- `le-trade/server`: the LE.trade server (market simulation, trade API); `le-trade/web`: its web UI
- `le-trade/mod/le-trade-bridge`: the LocalExile mod; `le-trade/mod/le-trade-client`: its LECE client half
- `le-trade/tools/autoprice-patch`: builds the same Autoprice tables as the client half, by hand or as an offline check
- `mods.json`: the index Waypoint reads (its entry `mods/le-trade-bridge` only holds a README: Waypoint wants that
  path; the mod itself is `le-trade/mod/le-trade-bridge`); development: `le-trade/README.md`

## Releases

Each release is tagged `le-trade-bridge-v<version>` and carries `le-trade-bridge-<version>.zip` (with its `.sha256`):
the folder that goes into `Mods/Binaries/le-trade-bridge/`, plus the LECE client half Waypoint installs. Waypoint
only offers full releases: pre-releases are test builds it does not show.
