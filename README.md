# LE.trade

A local, simulated league trade market for [LocalExile](https://github.com/LocalExile/LocalExile): search, buy and sell
on a Path of Exile 3.29 league market that runs on your own PC, in the browser and in game. LocalExile is not an
official Grinding Gear Games product, and neither is LE.trade.

Thanks to LootSloot ([marshmellion](https://github.com/marshmellion)) for helping.

Thanks to ⎝⎝✧GͥOͣDͫ✧⎠⎠ ([Ashon95](https://github.com/Ashon95)) for the fix that loads the mod on LocalExile 0.7.3-beta ([#15](https://github.com/Woofeddd/LE-Trade/pull/15)).

Thanks to [jienile297-lang](https://github.com/jienile297-lang) for the Chinese translation of the web UI ([#5](https://github.com/Woofeddd/LE-Trade/pull/5)). The site is in English, Chinese and Russian: pick the language at the top right of the page.

The Russian game names and mod lines come from [Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade) (MIT, Alexander Drozdov).

| | |
|---|---|
| **Mod** | `le-trade-bridge` (LE.trade Bridge) |
| **Release** | 0.4.9 (public test) |
| **Needs** | LocalExile `0.9.1-beta` (`4069a1d2c`), game client 3.29.3c or 3.29.3d |
| **Optional** | LECE (LocalExile Client Extender, built against 1.8.1) for the price check (Ctrl+D) and the price menu (F8) |
| **Internet** | none at runtime: everything runs locally |

> **Back up your LocalExile folder before installing**, and please report what you run into.

## Install

### Waypoint (recommended, with updates)

1. Open **Waypoint -> Mods -> Browse**.
2. In **"Another mod repository"** enter `github.com/Woofeddd/LE-Trade` and add it.
3. Install **LE.trade Bridge** from the list. Waypoint installs the mod and, with LECE turned on, its client half, and
   offers new versions when they are released.
4. Start the game. LE.trade starts with it; open `http://localhost:3100/` or type `/letrade` in game chat.

For the in-game features (Ctrl+D, F8) turn LECE on in **Waypoint -> Settings -> LECE** first, then install or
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

## Known limitations

- **LocalExile version:** only `0.9.1-beta` is supported; older LocalExile releases and development builds before it
  are not.
- **One client patch:** "Client rate limit off" changes 5 bytes of LocalExile's own client copy
  `Client\Game.patched.exe` to turn off the client's Trade Market rate limit ([details](CLIENT-PATCH.md)).
- **LECE features** (Ctrl+D, F8) need LECE and a Waypoint install.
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

## 简体中文界面（本地化分支）

本分支在 LE.trade 0.4.11 的桥接与 LECE 客户端上提供简体中文显示：F8 价格菜单、Ctrl+D 询价卡与报价悬浮信息。原 F9 地图透视已拆分到独立的 [filthy-cheater-mod](https://github.com/Woofeddd/filthy-cheater-mod)，本分支不再包含该功能。

- 客户端内嵌 Noto Sans SC Regular（SIL OFL 1.1，许可证随源码保留），在价格菜单和询价卡的窗口及屏幕文字上成对切换字体；Autoprice 的运行时菜单名称为“自动定价”。
- 游戏内市集仅本地化显示文字：筛选组标题、筛选项及选项标签、物品/统计分组标签和按稳定词条 ID 对齐的属性词缀说明。筛选/选项/词条 ID、类型、数值范围、搜索键和协议字段保持原样。
- 市集物品搜索候选内嵌中文名称、类型名和组合显示文本（1,412 个名称映射、1,983 个类型映射、1,638 条组合文案，覆盖当前 3,619 个候选项的全部可见字段）；每个中文候选后紧邻保留一条未改动的英文别名，使原生客户端本地自动补全中英文输入都可命中（响应共 7,238 条）。中文候选提交搜索时，仅将查询中的 `name`、`type`、`term` 回译为上游用于索引的英文原名；英文输入原样提交，ID、枚举值、数值和其他查询条件不变。分类标签同步采用官方中文名“孕育石”“不灭余烬”“回忆”“荒林咒符”“禁域”等。
- 桥接会等待 LE.trade 就绪后再回复市集初始化数据，监视并重启异常的本地服务；缺失游戏物品载荷的报价会重试取回，仍无法构建的条目不发送空图标/空提示行。
