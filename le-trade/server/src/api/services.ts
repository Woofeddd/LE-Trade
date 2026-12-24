// The Services tab's API (domain/services.ts), carried out in game by the le-trade-bridge mod:
//  GET  /api/le/profiles/:p/services                  boards, what the player took, what they can hand in
//  POST /api/le/profiles/:p/services/bots             {botId}   rent an aura bot for 30 minutes
//  POST /api/le/profiles/:p/services/wanted/:id       {itemId}  hand in an item, paid at once
//  POST /api/le/profiles/:p/services/bulk/:id                   hand in the stash's amount (up to what is wanted)
//  POST /api/le/profiles/:p/services/crafts/:id/accept          take a crafting job (the clock starts)
//  POST /api/le/profiles/:p/services/crafts/:id       {itemId}  hand in the crafted item before the time runs out
//  POST /api/le/profiles/:p/services/bosses/:id/accept          take a boss job (the mod watches the fight)
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { BridgeClient } from '../domain/localexile.ts'
import { AURA_BOTS, BOT_MINUTES, bossExtraReward, botBridgePayload, checkBotRental, MAX_BOSS_JOBS, MAX_BOTS, minBulkHandIn, rewardOf, ServiceError, type AuraBot, type BossJob, type GameOwner, type JobRow, type Services } from '../domain/services.ts'
import type { WealthTracker } from '../domain/wealth.ts'
import { isProfileName } from '../domain/profile-name.ts'

export function registerServicesApi(app: FastifyInstance, services: Services, wealth: WealthTracker, mod: BridgeClient | null): void {
  /** The player's account and league in game (their stash snapshot), or a 409 saying why there is none. */
  const ownerOf = (p: string, reply: FastifyReply): (GameOwner & { key: string }) | null => {
    if (!isProfileName(p)) { void reply.code(400).send({ error: 'invalid profile name' }); return null }
    if (!mod) { void reply.code(409).send({ error: 'Services run in game: LE.trade is not connected to LocalExile' }); return null }
    const s = wealth.snapshotOf(p)
    if (!s) { void reply.code(409).send({ error: 'Log in with a character in game first: Services hand items in and pay there' }); return null }
    return { account: s.account, league: s.league, snapshot: s, key: `${s.account}@${s.league}` }
  }
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof ServiceError) return reply.code(e.status).send({ error: e.message })
    throw e
  }
  const reward = (chaos: number) => rewardOf(chaos, services.divineChaos)

  /** Tells the mod every accepted boss job of an owner (it watches the fights and pays the kills). */
  const syncBoss = async (o: { account: string; league: string; key: string }) => {
    const jobs = services.rows(o.key, 'boss').filter(r => r.status === 'accepted').map(r => {
      const j = r.job as BossJob
      return { id: r.id, boss: j.boss, arm: j.arm, varieties: j.kill, areas: j.areas ?? [], uber: !!j.uber, killAll: !!j.killAll, reward: reward(j.rewardChaos) }
    })
    const r = await mod!.request('bossjobs', { account: o.account, league: o.league, jobs })
    if (!r.ok) app.log.warn(`boss jobs of ${o.key}: ${r.message}`)
  }
  // The mod forgets jobs on a restart and must hear of expired ones: every minute, each owner with boss jobs.
  if (mod) setInterval(() => {
    const owners = new Set<string>()
    for (const s of wealth.allSnapshots()) {
      const key = `${s.account}@${s.league}`
      if (owners.has(key)) continue
      owners.add(key)
      const late = services.expire(key)
      if (late.some(r => r.kind === 'boss') || services.rows(key, 'boss').some(r => r.status === 'accepted'))
        void syncBoss({ account: s.account, league: s.league, key })
    }
  }, 60_000).unref()

  app.get<{ Params: { profile: string } }>('/api/le/profiles/:profile/services', { logLevel: 'warn' }, async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    const now = Date.now()
    services.expire(o.key, now)
    const b = services.board(now)
    const rows = services.rows(o.key)
    const status = (id: string) => rows.find(r => r.id === id)
    const div = services.divineChaos
    const bots = rows.filter(r => r.kind === 'bot' && (r.due ?? 0) > now)
    const openBossRows = rows.filter(r => r.kind === 'boss' && r.status === 'accepted')
    const activeBoss = openBossRows.length ? (openBossRows[0].job as BossJob).boss : null
    return {
      character: o.snapshot.character, divineChaos: div, windowEndsAt: b.wanted[0]?.expiresAt ?? b.bosses[0]?.expiresAt ?? null,
      maxBots: MAX_BOTS, botMinutes: BOT_MINUTES, maxBossJobs: MAX_BOSS_JOBS,
      bots: AURA_BOTS.map(bot => ({ ...bot, priceChaos: Math.max(1, Math.round(bot.priceDiv * div)) })),
      myBots: bots.map(r => ({ botId: (r.job as { id: string }).id, name: (r.job as { name: string }).name, until: r.due })),
      wanted: b.wanted.filter(w => status(w.id)?.status !== 'done').map(w => ({ ...w, candidates: services.candidates(o.snapshot, w) })),
      bulk: b.bulk.map(k => ({ ...k, amount: k.amount - (status(k.id)?.filled ?? 0), have: services.stashCount(o.snapshot, k.type) })).filter(k => k.amount > 0),
      crafts: b.crafts.map(c => {
        const r = status(c.id)
        return { ...c, status: r?.status ?? null, due: r?.due ?? null, candidates: r?.status === 'accepted' ? services.candidates(o.snapshot, c) : [] }
      }).filter(c => c.status !== 'done'),
      bosses: b.bosses.map(k => {
        const r = status(k.id)
        const rewardChaos = r?.status === 'accepted'
          ? (r.job as BossJob).rewardChaos
          : activeBoss === k.boss
            ? bossExtraReward(k.rewardChaos, k.keyChaos)
            : k.rewardChaos
        return { ...k, rewardChaos, status: r?.status ?? null, due: r?.due ?? null, note: r?.note ?? null }
      }).filter(k => k.status !== 'done'),
      history: rows.filter(r => r.status !== 'accepted' && r.kind !== 'bot').slice(0, 12).map(r => ({ id: r.id, kind: r.kind, status: r.status, at: r.at, note: r.note, job: r.job })),
    }
  })

  app.post<{ Params: { profile: string }; Body: { botId?: string } }>('/api/le/profiles/:profile/services/bots', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    const bot = AURA_BOTS.find(b => b.id === req.body?.botId)
    if (!bot) return reply.code(404).send({ error: 'no such bot' })
    const now = Date.now()
    const activeBots = services.rows(o.key, 'bot')
      .filter(r => (r.due ?? 0) > now)
      .map(r => AURA_BOTS.find(x => x.id === (r.job as { id?: string }).id) ?? (r.job as AuraBot))
    try { checkBotRental(activeBots, bot) } catch (e) { return fail(reply, e) }
    const priceChaos = Math.max(1, Math.round(bot.priceDiv * services.divineChaos))
    const botPayload = botBridgePayload(bot.id)
    if (!botPayload) return reply.code(500).send({ error: 'bot build data unavailable' })
    const r = await mod!.request<{ until: string }>('aurabot', {
      account: o.account, league: o.league, minutes: BOT_MINUTES, priceChaos, divineChaos: Math.round(services.divineChaos),
      bot: botPayload,
    })
    if (!r.ok) return reply.code(409).send({ error: r.message })
    services.save({ id: `${bot.id}@${now}`, owner: o.key, kind: 'bot', status: 'done', at: now, due: Date.parse(r.data?.until ?? '') || now + BOT_MINUTES * 60_000, job: bot, note: r.message, filled: 0 })
    return { ok: true, message: r.message }
  })

  app.post<{ Params: { profile: string; id: string }; Body: { itemId?: number } }>('/api/le/profiles/:profile/services/wanted/:id', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    try {
      const w = services.find('wanted', req.params.id)
      if (services.row(w.id, o.key)?.status === 'done') throw new ServiceError('already sold to this buyer')
      const itemId = Number(req.body?.itemId)
      if (!services.candidates(o.snapshot, w).some(c => c.itemId === itemId)) throw new ServiceError('that item does not fill this request (or is no longer where it was)')
      const r = await mod!.request('handin', { account: o.account, league: o.league, itemId, reward: reward(w.payChaos), text: `Wanted: ${w.buyer} bought your ${w.slot.toLowerCase()}` })
      if (!r.ok) throw new ServiceError(r.message)
      services.save({ id: w.id, owner: o.key, kind: 'wanted', status: 'done', at: Date.now(), due: null, job: w, note: `paid ${w.payChaos} chaos`, filled: 1 })
      return { ok: true, message: `${w.buyer} paid ${w.payChaos} Chaos worth into Faustus's Earnings.` }
    } catch (e) { return fail(reply, e) }
  })

  app.post<{ Params: { profile: string; id: string } }>('/api/le/profiles/:profile/services/bulk/:id', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    try {
      const k = services.find('bulk', req.params.id)
      const before = services.row(k.id, o.key)
      const filledBefore = before?.filled ?? 0
      const remaining = k.amount - filledBefore
      const n = Math.min(remaining, services.stashCount(o.snapshot, k.type))
      if (n <= 0) throw new ServiceError('none to hand in: your stash holds none, or the buyer has all they wanted')
      const minBatch = minBulkHandIn(k.amount, filledBefore)
      if (n < minBatch) throw new ServiceError(`hand in at least ${minBatch} x ${k.what} (25% of the request, or the remaining ${remaining})`)
      const pay = Math.round(n * k.eachChaos)
      if (pay < 1) throw new ServiceError('too few to be worth a Chaos Orb')
      const r = await mod!.request('handin', { account: o.account, league: o.league, type: k.type, amount: n, reward: reward(pay), text: `Wanted: ${k.buyer} bought ${n} x ${k.what}` })
      if (!r.ok) throw new ServiceError(r.message)
      const filled = (before?.filled ?? 0) + n
      services.save({ id: k.id, owner: o.key, kind: 'bulk', status: filled >= k.amount ? 'done' : 'accepted', at: Date.now(), due: null, job: k, note: `${filled} handed in`, filled })
      return { ok: true, message: `${k.buyer} paid ${pay} Chaos worth for ${n} x ${k.what}.` }
    } catch (e) { return fail(reply, e) }
  })

  app.post<{ Params: { profile: string; id: string } }>('/api/le/profiles/:profile/services/crafts/:id/accept', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    try {
      const row = services.accept(o.key, 'craft', req.params.id)
      return { ok: true, due: row.due }
    } catch (e) { return fail(reply, e) }
  })

  app.post<{ Params: { profile: string; id: string }; Body: { itemId?: number } }>('/api/le/profiles/:profile/services/crafts/:id', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    try {
      services.expire(o.key)
      const row = services.row(req.params.id, o.key)
      if (row?.status !== 'accepted') throw new ServiceError(row?.status === 'failed' ? 'the time ran out: no reward' : 'accept the job first')
      const c = row.job as ReturnType<Services['board']>['crafts'][number]
      const itemId = Number(req.body?.itemId)
      if (!services.candidates(o.snapshot, c).some(x => x.itemId === itemId)) throw new ServiceError('that item does not reach the target (or is no longer where it was)')
      const r = await mod!.request('handin', { account: o.account, league: o.league, itemId, reward: reward(c.rewardChaos), text: `Crafting job: ${c.client} took the ${c.base}` })
      if (!r.ok) throw new ServiceError(r.message)
      services.save({ ...row, status: 'done', at: Date.now(), note: `paid ${c.rewardChaos} chaos`, filled: 1 })
      return { ok: true, message: `${c.client} paid ${c.rewardChaos} Chaos worth into Faustus's Earnings.` }
    } catch (e) { return fail(reply, e) }
  })

  app.post<{ Params: { profile: string; id: string } }>('/api/le/profiles/:profile/services/bosses/:id/accept', async (req, reply) => {
    const o = ownerOf(req.params.profile, reply); if (!o) return
    try {
      const row = services.accept(o.key, 'boss', req.params.id)
      await syncBoss(o)
      return { ok: true, due: row.due }
    } catch (e) { return fail(reply, e) }
  })
}

/** The mod's "bossjob" events: a kill paid the job (done) or the fight failed (failed: accept it again). */
export function onBossJobEvent(services: Services, e: Record<string, unknown>, owners: () => { account: string; league: string }[]): JobRow | null {
  if (typeof e.id !== 'string' || typeof e.account !== 'string') return null
  for (const o of owners().filter(x => x.account.toLowerCase() === (e.account as string).toLowerCase())) {
    const row = services.row(e.id, `${o.account}@${o.league}`)
    if (row?.status !== 'accepted') continue
    const next = { ...row, status: e.outcome === 'done' ? 'done' as const : 'failed' as const, at: Date.now(), note: typeof e.reason === 'string' ? e.reason : null }
    services.save(next)
    return next
  }
  return null
}
