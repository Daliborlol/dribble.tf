import { AsyncParser, CachedDeath } from '@components/Analyse/Data/AsyncParser'
import { userAt } from '@components/Analyse/Data/Stays'
import type { PlayerRef } from '@components/Analyse/Data/Types'
import type { HighlanderExtras } from '@highlander/extras/types'
import { findTicks } from '@highlander/extras/findTicks'
import { deathIndex } from '@highlander/objectives/deaths'
import { prettyPointName } from '@highlander/objectives/format'
import { teamOfAt } from '@highlander/objectives/scoreboardModel'
import { eventsOf, teamNameAt } from '@highlander/objectives/stopwatch'
import { isMinorPop, uberPops } from '@highlander/objectives/uberPops'

export interface MatchKillEvent {
  type: 'kill'
  tick: number
  /** null for self-kills and deaths without a killer */
  killer: CachedDeath['killer']
  victim: CachedDeath['victim']
  assister: CachedDeath['assister']
  weapon: string
  /** teams at the kill tick (2 red, 3 blue); the refs' own `user.team` is the team at the end of the demo */
  killerTeam: number
  victimTeam: number
  assisterTeam: number
  /** extras annotations, when the extras are ready */
  crit?: number
  customKill?: number
}

export interface MatchUberEvent {
  type: 'uber'
  tick: number
  medicName: string
  medicTeam: number
  medicEntityId: number
  /** medigun type name, when the extras know it */
  medigun?: string
  /** Vaccinator charges used back to back (uberPops.ts), else 1 */
  charges?: number
  /** a Vaccinator charge or two: no uber next to the others */
  minor?: boolean
}

/** Highlander match-feed rows: captures, round results, buildings, medic drops and spy moments (extras only). */
export interface MatchNoteEvent {
  type: 'note'
  category: 'caps' | 'rounds' | 'buildings' | 'drops' | 'spy'
  tick: number
  text: string
  team: number
  /** player to watch when the row is clicked, 0 for none */
  entityId: number
  /** names the player filter matches */
  names: string[]
}

export type MatchEvent = MatchKillEvent | MatchUberEvent | MatchNoteEvent

// ─── KILLSTREAK DETECTION ────────────────────────────────────────────────────────

export const KILLSTREAK_GRACE_PERIOD_SECONDS = 10

export interface KillstreakInfo {
  streakCount: number
  streakIndex: number // 1-based position within the streak
}

export interface AnnotatedMatchKillEvent extends MatchKillEvent {
  streak: KillstreakInfo | null
}

// Bots share the steam id "BOT", so a player is steam id plus entity
const playerKey = (ref: PlayerRef) => `${ref.user.steamId}:${ref.user.entityId}`

export function annotateKillstreaks(
  kills: MatchKillEvent[],
  tickRate: number
): AnnotatedMatchKillEvent[] {
  const graceTicks = KILLSTREAK_GRACE_PERIOD_SECONDS * tickRate

  // Pass 1: Build streak groups
  // Track last kill tick per player and current group
  const lastKillTick = new Map<string, number>()
  const currentGroupStart = new Map<string, number>() // player key → index of group start
  const groups = new Map<number, number[]>() // startIndex → [indices in this group]

  for (let i = 0; i < kills.length; i++) {
    const kill = kills[i]
    const { killer, victim } = kill

    // Skip world kills and self-kills
    if (!killer || playerKey(killer) === playerKey(victim)) continue

    const player = playerKey(killer)
    const prevTick = lastKillTick.get(player)

    if (prevTick !== undefined && kill.tick - prevTick <= graceTicks) {
      // Extend current group
      const groupStart = currentGroupStart.get(player)!
      groups.get(groupStart)!.push(i)
    } else {
      // Start new group
      currentGroupStart.set(player, i)
      groups.set(i, [i])
    }

    lastKillTick.set(player, kill.tick)
  }

  // Pass 2: Annotate kills that belong to groups of 2+
  const streakMap = new Map<number, KillstreakInfo>()
  for (const [, indices] of groups) {
    if (indices.length < 2) continue
    for (let j = 0; j < indices.length; j++) {
      streakMap.set(indices[j], {
        streakCount: indices.length,
        streakIndex: j + 1,
      })
    }
  }

  return kills.map((kill, i) => ({
    ...kill,
    streak: streakMap.get(i) ?? null,
  }))
}

/** Team of a player at the tick; `fallback` while he is on neither RED nor BLU there. */
const teamAt = (parser: AsyncParser, p: number, tick: number, fallback: number, extras?: HighlanderExtras): number => {
  const team = teamOfAt(parser, p, tick, extras)
  return team === 2 || team === 3 ? team : fallback
}

/**
 * Every base death in tick order. With the extras, Dead Ringer feign deaths are dropped (the game never shows
 * them to spectators) and each kill carries its crit type and custom kill (headshot 1, backstab 2).
 */
export function getAllKills(parser: AsyncParser, extras?: HighlanderExtras): MatchKillEvent[] {
  const kills: MatchKillEvent[] = []
  for (const row of deathIndex(parser, extras).rows) {
    if (row.feign) continue
    const { death, tick } = row
    kills.push({
      type: 'kill',
      tick,
      killer: row.suicide ? null : death.killer,
      victim: death.victim,
      assister: death.assister,
      weapon: death.weapon,
      killerTeam: teamAt(parser, row.killer, tick, death.killerTeam, extras),
      victimTeam: teamAt(parser, row.victim, tick, death.victimTeam, extras),
      assisterTeam: teamAt(parser, row.assister, tick, death.assisterTeam, extras),
      ...(extras && { crit: row.kill?.critType ?? 0, customKill: row.kill?.customKill ?? 0 }),
    })
  }
  return kills
}

const MEDIGUN_NAMES: Record<string, string> = { medigun: 'Medi Gun', kritzkrieg: 'Kritzkrieg', quickfix: 'Quick-Fix', vaccinator: 'Vaccinator' }

/**
 * Uber pops. With the extras: the player_chargedeployed events (exact tick and medigun type), a run of Vaccinator
 * charges as one. Without them, or on old demos that never recorded the event: a charge drop below 95 % in the base
 * uber cache (16-tick steps).
 */
export function getUberPops(parser: AsyncParser, extras?: HighlanderExtras): MatchUberEvent[] {
  const deployed = extras ? eventsOf(extras, 'uberDeployed') : []
  if (extras && deployed.length > 0) {
    const events: MatchUberEvent[] = []
    for (const e of uberPops(extras, deployed)) {
      const medic = userAt(parser, e.medic, e.tick)
      if (!medic) continue
      events.push({
        type: 'uber',
        tick: e.tick,
        medicName: medic.name,
        medicTeam: teamOfAt(parser, e.medic, e.tick, extras),
        medicEntityId: medic.entityId,
        medigun: e.type ? MEDIGUN_NAMES[e.type] : undefined,
        charges: e.charges,
        minor: isMinorPop(e),
      })
    }
    return events
  }

  const events: MatchUberEvent[] = []
  const { uberCache, metaCache } = parser.playerCache
  const step = 1 << uberCache.sparse

  for (let i = 0; i < parser.nextMappedPlayer; i++) {
    const entity = parser.entityPlayerMap.get(i)
    if (!entity) continue

    for (let tick = step; tick < parser.ticks; tick += step) {
      const prevCharge = uberCache.getOrNull(i, tick - step)
      const currCharge = uberCache.getOrNull(i, tick)

      // Detect when charge crosses below 95 from a near-full state.
      // Uber drains ~3% per 16-tick sample, so a single-step drop from
      // >=95 to <95 reliably catches the first moment of activation.
      // A drop straight to 0 is the medic's death or a loadout change, not a pop.
      if (prevCharge !== null && currCharge !== null && prevCharge >= 95 && currCharge < 95 && currCharge > 0) {
        const meta = metaCache.getMeta(i, tick)
        if (meta.classId === 5) {
          events.push({
            type: 'uber',
            tick,
            medicName: userAt(parser, i, tick)?.name ?? entity.user.name,
            medicTeam: meta.teamId,
            medicEntityId: entity.user.entityId,
          })
        }
      }
    }
  }

  events.sort((a, b) => a.tick - b.tick)
  return events
}

const NONE_U8 = 255
const BUILDING_NAMES: Record<number, string> = { 0: 'Dispenser', 1: 'Teleporter', 2: 'Sentry', 3: 'Sapper' }

/** Captures, round results, building kills, medic drops and spy moments for the match feed (extras only). */
export function getMatchNotes(parser: AsyncParser, extras: HighlanderExtras): MatchNoteEvent[] {
  const notes: MatchNoteEvent[] = []
  const player = (p: number, tick: number) => (p >= 0 && p !== NONE_U8 ? userAt(parser, p, tick) : undefined)
  const name = (p: number, tick: number) => player(p, tick)?.name ?? 'world'

  for (const e of eventsOf(extras, 'captured')) {
    const cappers = e.cappers.map(p => player(p, e.tick)?.name).filter((n): n is string => !!n)
    notes.push({
      type: 'note',
      category: 'caps',
      tick: e.tick,
      team: e.team,
      entityId: player(e.cappers[0] ?? -1, e.tick)?.entityId ?? 0,
      names: cappers,
      text: `${teamNameAt(extras, e.team, e.tick)} captured ${prettyPointName(e.cpName, e.cp)}${cappers.length ? ` (${cappers.join(', ')})` : ''}`,
    })
  }
  for (const e of eventsOf(extras, 'roundWin')) {
    const won = e.team === 2 || e.team === 3
    notes.push({
      type: 'note',
      category: 'rounds',
      tick: e.tick,
      team: won ? e.team : 0,
      entityId: 0,
      names: [],
      text: won ? `${teamNameAt(extras, e.team, e.tick)} wins the round` : 'Stalemate',
    })
  }
  for (const e of eventsOf(extras, 'destroyed')) {
    const ownerTeam = e.building >= 0 ? extras.buildings.team[e.building] : teamOfAt(parser, e.owner, e.tick, extras)
    const team = player(e.attacker, e.tick) ? teamAt(parser, e.attacker, e.tick, ownerTeam, extras) : ownerTeam
    notes.push({
      type: 'note',
      category: 'buildings',
      tick: e.tick,
      team,
      entityId: player(e.attacker, e.tick)?.entityId ?? 0,
      names: [name(e.attacker, e.tick), name(e.owner, e.tick)],
      text: `${name(e.attacker, e.tick)} destroyed ${name(e.owner, e.tick)}'s ${BUILDING_NAMES[e.type] ?? 'building'}`,
    })
  }
  for (const e of eventsOf(extras, 'medicDeath')) {
    if (!e.charged) continue
    notes.push({
      type: 'note',
      category: 'drops',
      tick: e.tick,
      team: teamOfAt(parser, e.medic, e.tick, extras),
      entityId: player(e.medic, e.tick)?.entityId ?? 0,
      names: [name(e.medic, e.tick), name(e.attacker, e.tick)],
      text: `Medic drop: ${name(e.medic, e.tick)} (killed by ${name(e.attacker, e.tick)})`,
    })
  }
  // spy: backstabs, Dead Ringer feigns (listed here although the killfeed hides them), sappers, decloaks
  for (const row of deathIndex(parser, extras).rows) {
    const killer = row.death.killer?.user.name ?? '?'
    const victim = row.death.victim.user.name
    if (row.feign) {
      notes.push({
        type: 'note',
        category: 'spy',
        tick: row.tick,
        team: teamOfAt(parser, row.victim, row.tick, extras),
        entityId: row.victimEntity,
        names: [victim],
        text: `Dead Ringer feign: ${victim} (by ${killer})`,
      })
    } else if (row.kill?.customKill === 2) {
      notes.push({
        type: 'note',
        category: 'spy',
        tick: row.tick,
        team: teamOfAt(parser, row.killer, row.tick, extras),
        entityId: row.killerEntity,
        names: [killer, victim],
        text: `Backstab: ${killer} on ${victim}`,
      })
    }
  }
  for (const e of eventsOf(extras, 'sapped')) {
    notes.push({
      type: 'note',
      category: 'spy',
      tick: e.tick,
      team: teamOfAt(parser, e.spy, e.tick, extras),
      entityId: player(e.spy, e.tick)?.entityId ?? 0,
      names: [name(e.spy, e.tick), name(e.owner, e.tick)],
      text: `Sapper: ${name(e.spy, e.tick)} on ${name(e.owner, e.tick)}'s ${BUILDING_NAMES[e.type] ?? 'building'}`,
    })
  }
  for (const r of findTicks(extras, 'decloak', { limit: 1e6 })) {
    if (r.player === undefined) continue
    notes.push({
      type: 'note',
      category: 'spy',
      tick: r.tick,
      team: teamOfAt(parser, r.player, r.tick, extras),
      entityId: player(r.player, r.tick)?.entityId ?? 0,
      names: [name(r.player, r.tick)],
      text: `Decloak${r.note === 'feign' ? ' (Dead Ringer)' : ''}: ${name(r.player, r.tick)}`,
    })
  }
  notes.sort((a, b) => a.tick - b.tick)
  return notes
}
