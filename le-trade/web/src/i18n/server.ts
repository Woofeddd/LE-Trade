// The server's JSON, translated at the edge. Only *labels* are touched: ids, item names and stat texts
// stay exactly as the server sent them, because the search and the "click a mod line to filter by it"
// matching work on those. Mod lines get a translated twin in `modsTr`, so a tooltip can show both.
import { trMod, trName, known, t } from './data'
import { startLang } from './lang'
import { pack } from './pack'
import tradeStatsZh from './trade-market-stats-zh.json'
import bulkNamesZh from './zh.bulk-names.json'

interface OptionLike { id?: unknown; text?: string }
interface FilterLike { id: string; text: string; option?: { options: OptionLike[] } }
interface GroupLike { id: string; title: string; filters: FilterLike[] }
interface StatGroupLike { id: string; label: string; entries: unknown[] }
interface ItemGroupLike { id: string; label: string; entries: unknown[] }
interface StaticGroupLike { id: string; label: string; entries: { id: string; text?: string }[] }

const MOD_FIELDS = [
  'enchantMods', 'implicitMods', 'fracturedMods', 'explicitMods', 'mutatedMods', 'craftedMods', 'veiledMods',
] as const

const label = (s: string | undefined): string | undefined => (s && known(s) ? t(s) : s)

// Services payloads contain user-facing game labels alongside ids, state values, search keys and
// numeric fields. Translate only these named display fields; never walk/replace arbitrary strings.
const SERVICE_NAMES: Record<string, string> = {
  'The Shaper': '塑界者', 'The Elder': '裂界者', 'The Uber Elder': '终极裂界者',
  'Sirus, Awakener of Worlds': '赛勒斯，世界觉醒者', 'The Maven': '释界',
  'The Infinite Hunger': '无尽饥饿', 'The Black Star': '黑星',
  'The Searing Exarch': '焚界者', 'The Eater of Worlds': '灭界者',
  'Incarnation of Neglect': '漠视化身', 'Incarnation of Fear': '恐惧化身',
  'Incarnation of Dread': '惊惧化身', 'The King in the Mists': '迷雾之王',
  'Oshabi, Avatar of the Grove': '奥莎比，丛林化身',
  'It That Was Tul and It That Was Esh': '曾为图尔与曾为艾什',
  'A Nightmare Map boss (tier 17)': '梦魇地图首领（T17）',
  'The Uber Shaper': '终极塑界者', 'The Uber Uber Elder': '终极裂界者（极限）',
  'Uber Sirus': '终极赛勒斯', 'The Uber Maven': '终极释界',
  'The Uber Searing Exarch': '终极焚界者', 'The Uber Eater of Worlds': '终极灭界者',
  'Uber Incarnation of Neglect': '终极漠视化身', 'Uber Incarnation of Fear': '终极恐惧化身',
  'Uber Incarnation of Dread': '终极惊惧化身',
  'Duelist': '决斗者', 'Scion': '贵族', 'Shadow': '暗影刺客', 'Templar': '圣堂武僧', 'Witch': '女巫',
  'Ascendant': '升华贵族', 'Assassin': '刺客', 'Champion': '勇士', 'Elementalist': '元素使',
  'Guardian': '守护者', 'Inquisitor': '圣宗', 'Luminary': '辉耀者', 'Necromancer': '召唤师', 'Occultist': '秘术家',
  'Ascendant Necromancer (+2% AS/CS per aura)': '升华贵族·召唤师（每个光环 +2% 攻击/施法速度）',
  'Commander of Darkness (+30% Res, +30% Dmg, +AS/CS)': '黑暗统帅（+30% 抗性、+30% 伤害、攻击/施法速度）',
  'Fortitude (shared Fortification)': '坚毅（共享护体）',
  'Radiant Faith (shared Armour & ES)': '辉耀信仰（共享护甲与能量护盾）',
  'inventory': '背包',
  // item classes and equipment slot ids from the Services payload (internal ids -> display text)
  'BodyArmour': '胸甲', 'Weapon1': '武器 1', 'Offhand1': '副手 1', 'Ring1': '戒指 1', 'Ring2': '戒指 2',
  'MapKey': '地图', 'Thrusting One Hand Sword': '细剑',
  // bulk-exchange names
  'Abyss Scarab of the Consort': '配偶之深渊圣甲虫',
  'Anarchy Scarab of Partnership': '结伴之混乱圣甲虫',
  'Beyond Scarab': '超越圣甲虫',
  'Cartography Scarab of Escalation': '激增之制图者圣甲虫',
  'Divination Scarab of Plenty': '充裕之神恩圣甲虫',
  'Domination Scarab of Terrors': '惊魂之支配圣甲虫',
  'Fine Delirium Orb': '良好的雾魇宝珠',
  'Imbued Catalyst': '灌注催化剂',
  'Incursion Scarab': '穿越圣甲虫',
  'Influencing Scarab of the Elder': '裂界者之影响圣甲虫',
  'Screaming Essence of Hatred': '憎恨之咆哮精华',
  'Screaming Essence of Zeal': '热情之咆哮精华',
  'Shrieking Essence of Rage': '肆虐之尖啸精华',
  'Shrieking Essence of Zeal': '热情之尖啸精华',
  'Torment Scarab of Possession': '附身之苦痛圣甲虫',
  'Trarthan Scarab of Infamy': '特拉森恶名圣甲虫',
  'Deafening Essence of Greed': '贪婪之破空精华',
  'Divine Vessel': '禁灵之瓶',
  // boss-fight keys and the fragment sets they stand for
  'Echo of Loneliness': '孤寂之回响',
  'Echo of Trauma': '创伤之回响',
  'Echo of Reverence': '敬仰之回响',
  'Audience with the King': '谒王之约',
  'Sacred Blossom': '神圣之花',
  'Hivebrain Gland': '巢裔主脑腺体',
  "The Maven's Writ": '贤主敕令',
  "Four Conquerors' Crests": '四征服者纹章',
  'Shaper fragment set': '塑界者碎片套组',
  'Elder fragment set': '裂界者碎片套组',
  'Uber Elder fragment set': '终极裂界者碎片套组',
  'Awakening Fragment': '觉醒碎片', 'Blazing Fragment': '焚焰碎片', 'Cosmic Fragment': '寰宇碎片',
  'Decaying Fragment': '枯败碎片', 'Devouring Fragment': '灭界碎片', 'Lonely Fragment': '孤寂碎片',
  'Reality Fragment': '现实碎片', 'Reverent Fragment': '虔敬碎片', 'Traumatic Fragment': '创伤碎片',
  '4 Awakening Fragments': '4 个觉醒碎片', '4 Blazing Fragments': '4 个焚焰碎片',
  '4 Cosmic Fragments': '4 个寰宇碎片', '4 Decaying Fragments': '4 个枯败碎片',
  '4 Devouring Fragments': '4 个灭界碎片', '4 Lonely Fragments': '4 个孤寂碎片',
  '4 Reality Fragments': '4 个现实碎片', '4 Reverent Fragments': '4 个虔敬碎片',
  '4 Traumatic Fragments': '4 个创伤碎片',
}

// All 271 exchange items that the bulk board can show (official/Tencent names where the glossary
// has them; GGPK zh-TW display names converted to Simplified Chinese for the rest).
const BULK_NAMES = bulkNamesZh as Record<string, string>

// Cosmetics shown under "外观" on the Aura bots cards. These are proper set names from poe.fashion;
// the Chinese captions are display translations of the English set names.
const MTX_NAMES: Record<string, string> = {
  'Frost Mage': '寒霜法师',
  'Nivardens': '尼瓦登斯',
  'Corrupted Divinity': '腐化神性',
  'Paladin': '圣骑士',
  'The Hallowed Harbinger': '圣洁先驱',
  'The Silent March of Divinity': '神性寂静行军',
  'Eater Of Abyss': '深渊吞噬者',
  'The Dreamer': '织梦者',
  'Sorca': '索尔卡',
  'Cinderborn': '余烬之子',
  'The Final Bastion': '最后壁垒',
  'The Crimson Ascendant': '猩红飞升者',
  'Fallen Witch': '堕落女巫',
  'Unholy Priestess': '不洁女祭司',
  'Hooded One': '兜帽者',
  'Underworld Rat King': '冥界鼠王',
  'Marksman of Darkness': '黑暗射手',
  'Exotic Merchant': '异域商人',
}

function serviceName(s: string): string {
  return SERVICE_NAMES[s] ?? MTX_NAMES[s] ?? (known(s) ? t(s) : trName(s))
}

/** A candidate is "Rare name Base type" (or a unique/base name): translate a known base-type suffix. */
function serviceItemName(s: string): string {
  const direct = serviceName(s)
  if (direct !== s) return direct
  const p = pack()
  if (!p) return s
  const names = Object.keys(p.names).sort((a, b) => b.length - a.length)
  for (const name of names) {
    if (s.endsWith(' ' + name)) return s.slice(0, s.length - name.length) + p.names[name]
  }
  return s
}

const TRADE_STAT_ZH = tradeStatsZh as Record<string, string>

/** Fill a "#"-template from the market stat dictionary with the concrete numbers in `text`. */
function fillStatTemplate(template: string, text: string): string {
  const nums = text.match(/[-+]?\d+(?:\.\d+)?/g) ?? []
  let i = 0
  return template
    .replace(/\s*\(区域\)$/g, '')
    .replace(/\+?#/g, token => {
      const n = nums[i++] ?? '#'
      if (token === '+#') return /^[+-]/.test(n) ? n : `+${n}`
      return n.replace(/^\+/, '')
    })
}

/** Display text for a trade stat entry. The stable id is still the submitted search key. */
export function trTradeStat(id: string | undefined, text: string): string {
  const template = id ? TRADE_STAT_ZH[id] : undefined
  return template ? fillStatTemplate(template, text) : (trMod(text) ?? text)
}

function serviceMod(s: string, tradeId?: string): string {
  const more = /\s+or more$/i.test(s)
  const core = more ? s.replace(/\s+or more$/i, '') : s
  let translated = trMod(core) ?? (known(core) ? t(core) : core)
  // The market stat dictionary is keyed by the stable stat id; use it when the text-template map has no shape.
  if (translated === core && tradeId && TRADE_STAT_ZH[tradeId]) translated = fillStatTemplate(TRADE_STAT_ZH[tradeId], core)
  return more ? `${translated} 或以上` : translated
}

function servicePlace(s: string): string {
  const tab = /^stash tab \"(.+)\"$/i.exec(s)
  if (tab) return `仓库页签「${serviceName(tab[1])}」`
  return serviceName(s)
}

function serviceBase(s: string): string {
  const m = /^(.*) \(ilvl (\d+)\)$/.exec(s)
  return m ? `${serviceItemName(m[1])}（物品等级 ${m[2]}）` : serviceItemName(s)
}

/** Amounts returned by the bridge's "paid with" text. */
function paidWith(s: string): string {
  let m = /^(\d+) Divine Orbs?, (\d+) Chaos change in Faustus's Earnings$/.exec(s)
  if (m) return `${m[1]} 个神圣石，${m[2]} 个混沌石找零进入 Faustus 的收益`
  m = /^(\d+) Divine Orbs?$/.exec(s)
  if (m) return `${m[1]} 个神圣石`
  m = /^(\d+) Chaos Orbs?$/.exec(s)
  if (m) return `${m[1]} 个混沌石`
  return s
}

/** Messages from the Services API and from the le-trade-bridge mod's in-game replies. */
function serviceMessage(s: string): string {
  let m = /^(.+) paid (.+) Chaos worth into Faustus's Earnings\.$/.exec(s)
  if (m) return `${m[1]} 已支付价值 ${m[2]} 个混沌石的报酬至 Faustus 的收益。`
  m = /^(.+) paid (.+) Chaos worth for (\d+) x (.+)\.$/.exec(s)
  if (m) return `${m[1]} 为 ${m[3]} × ${serviceName(m[4])} 支付了价值 ${m[2]} 个混沌石的报酬。`
  const fixed: Record<string, string> = {
    'already sold to this buyer': '已售给该买家',
    'that item does not fill this request (or is no longer where it was)': '该物品不符合此求购，或已不在原位置',
    'none to hand in: your stash holds none, or the buyer has all they wanted': '没有可交付物品：仓库中已无存货，或买家已买够',
    'too few to be worth a Chaos Orb': '数量太少，不足以值一个混沌石',
    'the time ran out: no reward': '时间已到：没有报酬',
    'accept the job first': '请先接单',
    'that item does not reach the target (or is no longer where it was)': '该物品未达到目标，或已不在原位置',
    'time ran out': '时间已到',
    'killed': '已击杀',
    'you died': '你已死亡',
    'already accepted': '已接受',
    'already done': '已完成',
    'finish or let your current crafting job run out first': '请先完成当前制作订单，或等它超时',
    'your accepted boss jobs are for another boss: one boss per run': '你已接受另一个首领的击杀订单：每轮只能挑战一个首领',
    'this request is gone (the board changes every two hours)': '该请求已失效（任务板每两小时更新一次）',
    'invalid profile name': '档案名称无效',
    'Services run in game: LE.trade is not connected to LocalExile': '服务在游戏内进行：LE.trade 尚未连接到 LocalExile',
    'Log in with a character in game first: Services hand items in and pay there': '请先以游戏内的角色登录：服务需要在游戏内交付物品并付款',
    'Log in with your LocalExile account': '请登录你的 LocalExile 账号',
    'no such bot': '没有这个机器人',
    'bot build data unavailable': '机器人配装数据不可用',
    'account is required': '缺少账号',
    'Log in with a character of that account first: the hand-in happens in game.': '请先以该账号的游戏内角色登录：交付需要在游戏内进行。',
    'Log in with a character of that account first: the bot joins you in game.': '请先以该账号的游戏内角色登录：机器人需要在游戏内加入你。',
    'gone: the item could not be taken from your stash': '物品已不在：无法从仓库取出',
    'gone: the item is no longer in your stash or inventory': '物品已不在：你的仓库或背包中找不到它',
    'itemId, or type and amount, is required': '需要提供物品或物品类型与数量',
    'account and jobs are required': '缺少账号或订单',
    'account, bot, minutes, priceChaos and divineChaos are required': '缺少订单信息',
    'no Earnings': '没有收益',
    'You already have an MF bot.': '你已有一个 MF 机器人。',
    'You already have a link bot.': '你已有一个连接机器人。',
  }
  if (fixed[s] !== undefined) return fixed[s]
  if ((m = /^You already have (\d+) bots\.$/.exec(s))) return `你已有 ${m[1]} 个机器人。`
  if ((m = /^(.+) is with another player right now\.$/.exec(s))) return `${m[1]} 正在为另一名玩家服务。`
  if ((m = /^(.+) could not be made: (.+)$/.exec(s))) return `无法生成 ${m[1]}：${m[2]}`
  if ((m = /^(.+) joins you for (\d+) minutes \(paid (.+)\)\.$/.exec(s))) return `${m[1]} 与你同行 ${m[2]} 分钟（支付：${paidWith(m[3])}）。`
  if ((m = /^Your stash holds neither ([\d,]+) Chaos Orbs? nor (\d+) Divine Orbs?\.$/.exec(s))) return `你的仓库中既没有 ${m[1]} 个混沌石，也没有 ${m[2]} 个神圣石。`
  if ((m = /^Pay ([\d,]+) Chaos Orbs? instead: the ([\d,]+) Chaos change for your Divine cannot be paid back \((.+)\)\.$/.exec(s))) return `请改为支付 ${m[1]} 个混沌石：你的神圣石无法找零 ${m[2]} 个混沌石（${serviceMessage(m[3])}）。`
  if ((m = /^Your stash holds fewer than (\d+) of it\.$/.exec(s))) return `你的仓库中不足 ${m[1]} 个。`
  if ((m = /^unknown item (.+)$/.exec(s))) return `未知物品：${m[1]}`
  if ((m = /^hand in at least (\d+) x (.+) \(25% of the request, or the remaining (\d+)\)$/.exec(s))) return `至少交付 ${m[1]} 个 ${serviceName(m[2])}（需求的 25%，或剩余的 ${m[3]} 个）`
  if ((m = /^at most (\d+) boss jobs at a time$/.exec(s))) return `同时最多接受 ${m[1]} 个首领击杀订单`
  if ((m = /^you left (.+)'s area$/.exec(s))) return `你离开了${serviceName(m[1])}的区域`
  if ((m = /^paid (\d+) chaos$/.exec(s))) return `已支付 ${m[1]} 个混沌石`
  if ((m = /^(\d+) handed in$/.exec(s))) return `已交付 ${m[1]} 个`
  if ((m = /^bot: (.+)$/.exec(s))) return `机器人：${m[1]}`
  const paid = paidWith(s)
  if (paid !== s) return paid
  return s
}

/** Service actions throw before the shared API response translator sees an error body. */
export function trServiceError(s: string): string { return serviceMessage(s) }

function trServiceMod<T extends Record<string, unknown>>(mod: T): T {
  return typeof mod.text === 'string'
    ? { ...mod, text: serviceMod(mod.text, typeof mod.trade === 'string' ? mod.trade : undefined) }
    : mod
}

function trServiceCandidate<T extends Record<string, unknown>>(candidate: T): T {
  return {
    ...candidate,
    ...(typeof candidate.name === 'string' ? { name: serviceBase(candidate.name) } : {}),
    ...(typeof candidate.where === 'string' ? { where: servicePlace(candidate.where) } : {}),
  }
}

/** /api/le/profiles/:profile/services: translate schema-known display fields only. */
function trServices(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json
  const o = json as Record<string, unknown>
  const mapList = (value: unknown, fn: (row: Record<string, unknown>) => Record<string, unknown>) =>
    Array.isArray(value) ? value.map(row => row && typeof row === 'object' ? fn(row as Record<string, unknown>) : row) : value
  const mods = (value: unknown) => mapList(value, trServiceMod)
  const candidates = (value: unknown) => mapList(value, trServiceCandidate)
  return {
    ...o,
    ...(typeof o.message === 'string' ? { message: serviceMessage(o.message) } : {}),
    bots: mapList(o.bots, b => ({
      ...b,
      ...(typeof b.cls === 'string' ? { cls: serviceName(b.cls) } : {}),
      ...(typeof b.ascendancy === 'string' ? { ascendancy: serviceName(b.ascendancy) } : {}),
      ...(typeof b.stage === 'string' ? { stage: serviceName(b.stage) } : {}),
      ...(Array.isArray(b.auras) ? { auras: b.auras.map(a => typeof a === 'string' ? serviceName(a) : a) } : {}),
      ...(Array.isArray(b.ascendancyBonuses) ? { ascendancyBonuses: b.ascendancyBonuses.map(x => typeof x === 'string' ? serviceName(x) : x) } : {}),
      ...(Array.isArray(b.auraDetails) ? { auraDetails: mapList(b.auraDetails, a => ({ ...a, ...(typeof a.name === 'string' ? { name: serviceName(a.name) } : {}), ...(typeof a.slot === 'string' ? { slot: serviceName(a.slot) } : {}) })) } : {}),
      ...(Array.isArray(b.links) ? { links: mapList(b.links, a => ({ ...a, ...(typeof a.name === 'string' ? { name: serviceName(a.name) } : {}), ...(typeof a.slot === 'string' ? { slot: serviceName(a.slot) } : {}) })) } : {}),
      ...(Array.isArray(b.curses) ? { curses: mapList(b.curses, a => ({ ...a, ...(typeof a.name === 'string' ? { name: serviceName(a.name) } : {}), ...(typeof a.slot === 'string' ? { slot: serviceName(a.slot) } : {}) })) } : {}),
      ...(b.mtx && typeof b.mtx === 'object' ? { mtx: { ...(b.mtx as Record<string, unknown>), ...(typeof (b.mtx as Record<string, unknown>).title === 'string' ? { title: serviceName((b.mtx as Record<string, unknown>).title as string) } : {}) } } : {}),
    })),
    myBots: mapList(o.myBots, b => ({ ...b, ...(typeof b.name === 'string' ? { name: serviceName(b.name) } : {}) })),
    wanted: mapList(o.wanted, w => ({ ...w, ...(typeof w.slot === 'string' ? { slot: serviceName(w.slot) } : {}), ...(typeof w.base === 'string' ? { base: serviceBase(w.base) } : {}), mods: mods(w.mods), candidates: candidates(w.candidates) })),
    bulk: mapList(o.bulk, b => ({ ...b, ...(typeof b.what === 'string' ? { what: BULK_NAMES[b.what] ?? serviceName(b.what) } : {}) })),
    crafts: mapList(o.crafts, c => ({ ...c, ...(typeof c.slot === 'string' ? { slot: serviceName(c.slot) } : {}), ...(typeof c.base === 'string' ? { base: serviceBase(c.base) } : {}), mods: mods(c.mods), candidates: candidates(c.candidates) })),
    bosses: mapList(o.bosses, b => ({ ...b, ...(typeof b.boss === 'string' ? { boss: serviceName(b.boss) } : {}), ...(typeof b.key === 'string' ? { key: serviceName(b.key) } : {}), ...(typeof b.note === 'string' ? { note: serviceMessage(b.note) } : {}) })),
    history: mapList(o.history, h => ({ ...h, ...(typeof h.note === 'string' ? { note: serviceMessage(h.note) } : {}), ...(h.job && typeof h.job === 'object' ? { job: Object.fromEntries(Object.entries(h.job as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? serviceName(v) : v])) } : {}) })),
  }
}

/** /api/trade/data/filters */
export function trFilters(groups: GroupLike[]): GroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({
    ...g,
    title: label(g.title) ?? g.title,
    filters: g.filters.map(f => ({
      ...f,
      text: label(f.text) ?? f.text,
      ...(f.option ? { option: { options: f.option.options.map(o => ({ ...o, text: label(o.text) ?? o.text })) } } : {}),
    })),
  }))
}

/** /api/trade/data/stats: group labels only, the stat texts are the search keys. */
export function trStats(groups: StatGroupLike[]): StatGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({ ...g, label: label(g.label) ?? g.label }))
}

/** /api/trade/data/items: group labels only; the entries carry the names the server searches for. */
export function trItemGroups(groups: ItemGroupLike[]): ItemGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({ ...g, label: label(g.label) ?? g.label }))
}

/** /api/trade/data/static (currencies): the labels, prices are shown by them. */
export function trStatic(groups: StaticGroupLike[]): StaticGroupLike[] {
  if (!Array.isArray(groups)) return groups
  return groups.map(g => ({
    ...g,
    label: label(g.label) ?? g.label,
    entries: g.entries.map(e => ({ ...e, text: label(e.text) ?? e.text })),
  }))
}

/** "Heist farmer" -> "Heist 农场". */
export function trFarmer(s: string): string {
  const m = /^(.+) farmer$/.exec(s)
  const p = pack()
  return m && p ? p.farmer(m[1]) : s
}

/** Attaches the translation of every mod line, in the same order, for the tooltip's second line. */
function withMods<T extends Record<string, unknown>>(item: T): T {
  let mods: Record<string, string[]> | null = null
  const hashes = (item.extended as { hashes?: Record<string, [string, number[]][]> } | undefined)?.hashes
  for (const field of MOD_FIELDS) {
    const lines = item[field]
    if (!Array.isArray(lines) || !lines.length) continue
    const src = lines as string[]
    // Most lines hit the name/shape dictionary. Some official stat lines are missing there even
    // though their stable trade id has a Chinese template (e.g. Abberath's Horn's added spell
    // Fire Damage). extended.hashes is in line order; use its id only when it aligns one-to-one.
    const hs = hashes?.[field.replace(/Mods$/, '')]
    const aligned = Array.isArray(hs) && hs.length === src.length
    const tr = src.map((l, i) => {
      const shape = trMod(l)
      if (shape !== null) return shape
      const id = aligned ? hs![i]?.[0] : ''
      if (!id) return ''
      const byId = trTradeStat(id, l)
      return byId === l ? '' : byId
    })
    if (tr.some(s => s)) {
      if (!mods) mods = {}
      mods[field] = tr
    }
  }
  const names: { name?: string; typeLine?: string } = {}
  const name = typeof item.name === 'string' ? trName(item.name) : ''
  const typeLine = typeof item.typeLine === 'string' ? trName(item.typeLine) : ''
  if (name && name !== item.name) names.name = name
  if (typeLine && typeLine !== item.typeLine) names.typeLine = typeLine
  const hasNames = names.name || names.typeLine
  if (!mods && !hasNames) return item
  return { ...item, ...(mods ? { modsTr: mods } : {}), ...(hasNames ? { tr: names } : {}) }
}

/** One listing: the tooltip's second lines and the seller's "what they farm" label. */
function trResult(r: unknown): unknown {
  if (!r || typeof r !== 'object') return r
  const o = r as { item?: Record<string, unknown>; le?: { farmer?: string } }
  const out: Record<string, unknown> = { ...(r as Record<string, unknown>) }
  let changed = false
  if (o.item) {
    const item = withMods(o.item)
    if (item !== o.item) { out.item = item; changed = true }
  }
  if (o.le?.farmer) { out.le = { ...o.le, farmer: trFarmer(o.le.farmer) }; changed = true }
  return changed ? out : r
}

/** A profile (wallet, items, listings, sales) or a wealth report: category names are labels. */
function trProfile(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json
  const o = json as Record<string, unknown>
  if (Array.isArray(o.listings)) {
    return {
      ...o,
      items: Array.isArray(o.items)
        ? (o.items as Record<string, unknown>[]).map(it => withMods(it))
        : o.items,
      listings: o.listings.map(trResult),
    }
  }
  if (Array.isArray(o.categories)) {
    const out: Record<string, unknown> = {
      ...o,
      categories: (o.categories as { name: string; value: number }[]).map(c => ({ ...c, name: label(c.name) ?? c.name })),
    }
    // The table groups rows by the same category ids, so translate both sides: otherwise groups fall out of order.
    if (Array.isArray(o.rows)) {
      out.rows = (o.rows as { category?: string }[]).map(r => ({ ...r, ...(r.category ? { category: label(r.category) ?? r.category } : {}) }))
    }
    if (Array.isArray(o.unpriced)) {
      out.unpriced = (o.unpriced as { category?: string }[]).map(r => ({ ...r, ...(r.category ? { category: label(r.category) ?? r.category } : {}) }))
    }
    return out
  }
  return json
}

/** The dispatcher shared/api.ts calls on every response. English mode gets the payload untouched. */
export function translateResponse(url: string, json: unknown): unknown {
  if (startLang === 'en') return json
  if (!json || typeof json !== 'object') return json
  const body = json as Record<string, unknown>
  const path = url.replace(/^https?:\/\/[^/]+/, '')

  if (path.startsWith('/api/trade/data/')) {
    const kind = path.slice('/api/trade/data/'.length).split('?')[0]
    if (body.result === undefined) return json
    if (kind === 'filters') return { ...body, result: trFilters(body.result as GroupLike[]) }
    if (kind === 'stats') return { ...body, result: trStats(body.result as StatGroupLike[]) }
    if (kind === 'items') return { ...body, result: trItemGroups(body.result as ItemGroupLike[]) }
    if (kind === 'static') return { ...body, result: trStatic(body.result as StaticGroupLike[]) }
    return json
  }

  if (path.startsWith('/api/trade/fetch/') && Array.isArray(body.result)) {
    return { ...body, result: (body.result as unknown[]).map(trResult) }
  }

  if (path.startsWith('/api/le/profiles/') && /\/services(?:\/|\?|$)/.test(path)) return trServices(json)
  if (path.startsWith('/api/le/profiles/') || path.startsWith('/api/le/wealth/')) return trProfile(json)

  return json
}
