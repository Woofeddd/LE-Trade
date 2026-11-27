# LE.trade

A local trade market for [LocalExile](https://github.com/LocalExile/LocalExile). LocalExile is not an official Grinding Gear
Games product, and neither is this.

| Mod | What it does |
|---|---|
| [le-trade-bridge](le-trade/mod/le-trade-bridge/) | a local trade market: search, buy and sell equipment on a simulated league market in the browser |

## Install

In **Waypoint**, open Browse, add this repository by its URL, and install LE.trade Bridge from there.

By hand: download `le-trade-bridge-<version>.zip` from the
[releases](../../releases) and unpack it into `Mods/Binaries/le-trade-bridge/` of your LocalExile folder.

## Source

- `le-trade/server`: the LE.trade server (market simulation, trade API), `le-trade/web`: its web UI
- `le-trade/mod/le-trade-bridge`: the LocalExile mod; `mods.json`: the index Waypoint reads
- `le-trade/localexile-patches`: the LocalExile patch for the in-game Trade Market panel and "Leave Hideout"
- Development: `le-trade/README.md`

## Releases

Each mod is released on its own, from the tag `<id>-v<version>`, with the asset `<id>-<version>.zip`: the folder that
goes into `Mods/Binaries/<id>/`. Releases marked as pre-release are test builds.
