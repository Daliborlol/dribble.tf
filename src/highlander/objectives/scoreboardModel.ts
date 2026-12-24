// Tab scoreboard values at a tick (contract section 5 F5). Per-player tick lists are built once per
// (demo, extras); every count is a binary search, so the board is a value-at-tick lookup that seeks cleanly.
//
//   K   base deaths with that killer, minus suicides and (with extras kill events) feigns
//   A   kill events with that assister, not feign (base death assisters without extras)
//   D   base deaths of that victim, minus feigns when extras kill events mark them
//   DMG scoring.damage when the player's local tables reached the demo, else resource.damage summed over the rounds
//   HEAL scoring.heals, else resource.healing summed over the rounds
//   UB  uberDeployed events of that medic (from his medigun's charge release when the demo has no such events)
//   BS / HS  kill events with customKill 2 / a headshot, not feign
//   CAP scoring.caps, else captured events listing the player
//   BLD destroyed events with that attacker; a removed sapper is no building there, as on TF2's scoreboard
//   classes played: class icons in order of first play, from the base meta cache (64-tick resolution)
// The counts and the classes start at the last round start that reset the scores (matchRestarts), as the game's own
// totals do. They are the player's, not the slot's: a substitute starts at zero, and a player who drops out and comes
// back goes on where he was, although the game's own totals start again (countedSpans).
// Columns whose source has no data in this demo hide (section 3.9). The rows are the players connected at the tick;
// at the end of a demo, after players left the finished match, everyone who was there shortly before (rosterAt).

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import type { CachedPlayer } from '@components/Analyse/Data/PlayerCache'
import { stayAt } from '@components/Analyse/Data/Stays'
import { CLASS_ORDER_MAP } from '@constants/mappings'
import { flagsAt, hasLocalTables, medigunTypeOf } from '@highlander/extras/getters'
import { BUILDING_TYPE, HL, isHeadshot } from '@highlander/extras/enums'
import { trackIndexAt } from '@highlander/extras/track'
import type { HighlanderExtras, Track } from '@highlander/extras/types'

import { countAtOrBefore, deathIndex } from './deaths'
import { eventsOf } from './stopwatch'

const META_STEP = 64 // PlayerMetaCache resolution (sparse 6)

export interface ScoreIndex {
  kills: number[][]
  assists: number[][]
  deaths: number[][]
  ubers: number[][]
  backstabs: number[][]
  headshots: number[][]
  caps: number[][]
  destroyed: number[][]
  /** every change of class; 0 while the player is on neither RED nor BLU */
  classes: { tick: number; cls: number }[][]
  /** round starts that reset the scores; the lists above also hold the ticks before them */
  restarts: number[]
  sources: {
    assists: 'events' | 'base'
    ubers: 'events' | 'medigun' | 'cond' | 'none'
    killDetails: boolean
    caps: 'events' | 'none'
    destroyed: boolean
  }
}

const cache = new WeakMap<AsyncParser, { x: HighlanderExtras | undefined; index: ScoreIndex }>()

const NONE_U8 = 255
const NONE_U16 = 65535
const valid = (p: number, n: number) => p >= 0 && p !== NONE_U8 && p < n

const teamChanges = new WeakMap<HighlanderExtras, { ticks: number[]; teams: number[] }[]>()

/** The team each player's spawn and team change events name, per player in tick order. */
function teamChangesOf(x: HighlanderExtras): { ticks: number[]; teams: number[] }[] {
  let changes = teamChanges.get(x)
  if (!changes) {
    teamChanges.set(x, (changes = Array.from({ length: x.players.count }, () => ({ ticks: [], teams: [] }))))
    for (const e of x.events) {
      if (e.t !== 'spawn' && e.t !== 'teamChange') continue
      const list = changes[e.player]
      list?.ticks.push(e.tick)
      list?.teams.push(e.team)
    }
  }
  return changes
}

/**
 * Team of a player at the tick. The meta cache holds one team per 64 ticks, so just before a side switch it already
 * has the new one: with the extras, his last spawn or team change says it exactly.
 */
export function teamOfAt(demo: AsyncParser, p: number, tick: number, x?: HighlanderExtras): number {
  if (p < 0) return 0
  const changes = x && teamChangesOf(x)[p]
  const team = changes?.teams[countAtOrBefore(changes.ticks, tick) - 1]
  if (team === 2 || team === 3) return team
  return demo.playerCache.metaCache.getMeta(p, Math.max(0, Math.min(tick, demo.ticks - 1))).teamId
}

/** The scores reach the player resource within a tenth of a second of a round start. */
const RESTART_WINDOW = 66

/**
 * Round starts that reset the players' scores: the ready-up of a tournament match, or mp_restartgame. The player
 * resource's total score is the one match total every demo carries, and it falls for everybody then. fullReset and
 * m_nRoundsPlayed do not tell these apart from an ordinary round start.
 */
function matchRestarts(x: HighlanderExtras): number[] {
  if (!x.meta.available.resource) return []
  const t = x.players.resource
  return eventsOf(x, 'roundStart')
    .map(e => e.tick)
    .filter(start => {
      let scored = 0
      let reset = 0
      for (let p = 0; p < x.players.count; p++) {
        const before = trackIndexAt(t, p, start - 1)
        if (before < 0 || t.score[before] === 0) continue
        scored++
        if (t.score[trackIndexAt(t, p, start + RESTART_WINDOW)] < t.score[before]) reset++
      }
      return reset * 2 > scored
    })
}

/** The last score reset at or before the tick, 0 without one: where the counts of ScoreIndex start. */
function countsFrom(index: ScoreIndex, tick: number): number {
  const n = countAtOrBefore(index.restarts, tick)
  return n > 0 ? index.restarts[n - 1] : 0
}

interface Span { p: number; from: number; to: number }

/**
 * Where to count for the player who has slot `p` at tick `at`: his stays since the last score reset, up to the tick.
 * Not those of the player he replaced, but every one of his own when he dropped out and came back.
 */
function countedSpans(demo: AsyncParser, index: ScoreIndex, p: number, tick: number, at = tick): Span[] {
  const from = countsFrom(index, tick)
  return (stayAt(demo, p, at)?.all ?? [])
    .filter(stay => stay.from <= tick && stay.to > from)
    .map(stay => ({ p: stay.p, from: Math.max(from, stay.from), to: Math.min(tick, stay.to - 1) }))
}

/** Entries of the players' tick lists in the spans. */
const countIn = (lists: number[][], spans: Span[]) =>
  spans.reduce((n, { p, from, to }) => n + countAtOrBefore(lists[p], to) - countAtOrBefore(lists[p], from - 1), 0)

export function scoreIndex(demo: AsyncParser, x?: HighlanderExtras): ScoreIndex {
  const cached = cache.get(demo)
  if (cached && cached.x === x) return cached.index

  const n = demo.nextMappedPlayer
  const lists = () => Array.from({ length: n }, () => [] as number[])
  const index: ScoreIndex = {
    kills: lists(),
    assists: lists(),
    deaths: lists(),
    ubers: lists(),
    backstabs: lists(),
    headshots: lists(),
    caps: lists(),
    destroyed: lists(),
    classes: Array.from({ length: n }, () => [] as { tick: number; cls: number }[]),
    restarts: x ? matchRestarts(x) : [],
    sources: { assists: 'base', ubers: 'none', killDetails: false, caps: 'none', destroyed: false },
  }

  const deaths = deathIndex(demo, x)
  for (const row of deaths.rows) {
    if (row.feign) continue
    if (valid(row.victim, n)) index.deaths[row.victim].push(row.tick)
    if (!row.suicide && valid(row.killer, n)) index.kills[row.killer].push(row.tick)
    if (!x && valid(row.assister, n)) index.assists[row.assister].push(row.tick)
  }

  if (x) {
    const kills = eventsOf(x, 'kill')
    if (kills.length > 0) {
      index.sources.assists = 'events'
      index.sources.killDetails = true
      for (const e of kills) {
        if (e.feign) continue
        if (valid(e.assister, n)) index.assists[e.assister].push(e.tick)
        if (valid(e.attacker, n) && e.attacker !== e.victim) {
          if (e.customKill === 2) index.backstabs[e.attacker].push(e.tick)
          else if (isHeadshot(e.customKill)) index.headshots[e.attacker].push(e.tick)
        }
      }
    } else {
      // kill events missing: fall back to base assisters
      for (const row of deaths.rows) if (!row.feign && valid(row.assister, n)) index.assists[row.assister].push(row.tick)
    }

    const ubers = eventsOf(x, 'uberDeployed')
    if (ubers.length > 0) {
      index.sources.ubers = 'events'
      for (const e of ubers) {
        if (!valid(e.medic, n)) continue
        index.ubers[e.medic].push(e.tick)
      }
    } else if (x.meta.available.medigun) {
      // Old demos have no player_chargedeployed: m_bChargeRelease going up. The Vaccinator clears it in the call that
      // sets it, so its pops show as one bar less charge while the medic has a resist uber.
      index.sources.ubers = 'medigun'
      const m = x.players.medigun
      for (let p = 0; p < Math.min(n, m.offsets.length - 1); p++) {
        for (let i = m.offsets[p] + 1; i < m.offsets[p + 1]; i++) {
          if (m.def[i] === NONE_U16 || m.def[i] !== m.def[i - 1]) continue
          const released = (m.flags[i] & ~m.flags[i - 1] & 4) !== 0
          const bar =
            m.charge[i - 1] - m.charge[i] >= 200 &&
            medigunTypeOf(m.def[i]) === 'vaccinator' &&
            (flagsAt(x, p, m.ticks[i]) & HL.VACC_UBER) !== 0
          if (released || bar) index.ubers[p].push(m.ticks[i])
        }
      }
    } else if (x.meta.available.cond) {
      // no medigun data either: rising edges of HL.UBER on a medic (stock ubers only)
      index.sources.ubers = 'cond'
      const c = x.players.cond
      const flags = x.derived.flags
      for (let p = 0; p < Math.min(n, c.offsets.length - 1); p++) {
        let prev = false
        for (let i = c.offsets[p]; i < c.offsets[p + 1]; i++) {
          const now = (flags[i] & HL.UBER) !== 0
          if (now && !prev) {
            const tick = c.ticks[i]
            const meta = demo.playerCache.metaCache.getMeta(p, Math.min(tick, demo.ticks - 1))
            if (meta.classId === 5) index.ubers[p].push(tick)
          }
          prev = now
        }
      }
    }

    const captured = eventsOf(x, 'captured')
    if (captured.length > 0) {
      index.sources.caps = 'events'
      for (const e of captured) for (const p of e.cappers) if (valid(p, n)) index.caps[p].push(e.tick)
    }

    const destroyed = eventsOf(x, 'destroyed')
    if (destroyed.length > 0 || x.meta.available.buildings) {
      index.sources.destroyed = true
      for (const e of destroyed) if (e.type !== BUILDING_TYPE.SAPPER && valid(e.attacker, n) && e.attacker !== e.owner) index.destroyed[e.attacker].push(e.tick)
    }
  }

  for (let p = 0; p < n; p++) {
    if (!demo.entityPlayerMap.has(p)) continue
    let held = 0
    for (let t = 0; t < demo.ticks; t += META_STEP) {
      const { classId, teamId } = demo.playerCache.metaCache.getMeta(p, t)
      const cls = (teamId === 2 || teamId === 3) && classId >= 1 && classId <= 9 ? classId : 0
      if (cls !== held) index.classes[p].push({ tick: t, cls })
      held = cls
    }
  }

  // per-medic lists feed the medic panel's binary search
  for (const list of index.ubers) list.sort((a, b) => a - b)
  cache.set(demo, { x, index })
  return index
}

export interface ScoreRow {
  entityId: number
  p: number
  name: string
  classId: number
  alive: boolean
  kills: number
  assists: number
  deaths: number
  damage: number | null
  heals: number | null
  ubers: number
  backstabs: number
  headshots: number
  caps: number
  destroyed: number
  classes: number[]
}

export interface ScoreColumns {
  damage: boolean
  heals: boolean
  ubers: boolean
  backstabs: boolean
  headshots: boolean
  caps: boolean
  destroyed: boolean
}

export interface ScoreTeam { team: number; rows: ScoreRow[] }
export interface ScoreboardView {
  tick: number
  /** tick whose connected players the rows list: `tick`, or an earlier one at the end of a demo (rosterAt) */
  rosterTick: number
  columns: ScoreColumns
  teams: ScoreTeam[]
  sources: Record<string, string>
}

// The running total of a column of a track, by that column
const runningTotals = new WeakMap<ArrayLike<number>, Float64Array>()

/**
 * The values added up over their falls. The player resource's damage and healing hold the current round only
 * (statsCurrentRound); the scoring totals start again at a match restart and with every connection to the slot.
 */
function runningTotal(t: Track, values: ArrayLike<number>): Float64Array {
  const cached = runningTotals.get(values)
  if (cached) return cached
  const out = new Float64Array(values.length)
  for (let p = 0; p + 1 < t.offsets.length; p++) {
    let closed = 0
    for (let i = t.offsets[p]; i < t.offsets[p + 1]; i++) {
      if (i > t.offsets[p] && values[i] < values[i - 1]) closed += values[i - 1]
      out[i] = closed + values[i]
    }
  }
  runningTotals.set(values, out)
  return out
}

/** What a column of a track gained in the spans. */
function gainedIn(t: Track, values: ArrayLike<number>, spans: Span[]): number {
  const sums = runningTotal(t, values)
  const at = (p: number, tick: number) => sums[trackIndexAt(t, p, tick)] ?? 0
  // At `from` the track still shows the round or the player before: the reset reaches the demo up to a second later
  return spans.reduce((n, { p, from, to }) => n + at(p, to) - (from > 0 ? at(p, from) : 0), 0)
}

/** The game's own totals reached the demo for this player by the tick. */
const hasScoring = (x: HighlanderExtras, p: number, tick: number) =>
  x.meta.available.scoring && hasLocalTables(x, p) && trackIndexAt(x.players.scoring, p, tick) >= 0

/** Damage and healing of the match so far: the game's own totals, else the player resource's; null without data. */
export function damageAndHealsAt(
  demo: AsyncParser,
  x: HighlanderExtras,
  p: number,
  tick: number,
  spans = countedSpans(demo, scoreIndex(demo, x), p, tick)
): { damage: number; heals: number } | null {
  const { scoring, resource } = x.players
  if (hasScoring(x, p, tick)) return { damage: gainedIn(scoring, scoring.damage, spans), heals: gainedIn(scoring, scoring.heals, spans) }
  if (!x.meta.available.resource || trackIndexAt(resource, p, tick) < 0) return null
  return { damage: gainedIn(resource, resource.damage, spans), heals: gainedIn(resource, resource.healing, spans) }
}

const ROSTER_STEP = 33
const ROSTER_LOOKBACK = 66 * 300
/** Playback ends on tick `ticks - 1`, drawn two ticks behind (DemoViewer's INTERP_DELAY_TICKS). */
const ROSTER_END_TICKS = 3
// Keyed by the demo, so a replaced demo (and the caches it holds) is never kept alive by this memo.
const rosterMemo = new WeakMap<AsyncParser, { tick: number; rosterTick: number }>()

const connectedPlayersAt = (demo: AsyncParser, tick: number): CachedPlayer[] =>
  demo.getPlayersAtTick(tick).filter(p => p.connected && (p.teamId === 2 || p.teamId === 3))

/**
 * The connected RED/BLU players at the tick. At the end of a demo, where most have left the finished match, and where
 * nobody is connected, the fullest roster of the five minutes before: the latest tick with the most connected
 * players, so the board still lists everyone who finished the match.
 */
export function rosterAt(demo: AsyncParser, tick: number): { players: CachedPlayer[]; tick: number } {
  const players = connectedPlayersAt(demo, tick)
  if (players.length > 0 && tick < demo.ticks - ROSTER_END_TICKS) return { players, tick }
  const memo = rosterMemo.get(demo)
  if (memo && memo.tick === tick) return { players: connectedPlayersAt(demo, memo.rosterTick), tick: memo.rosterTick }
  let found = tick
  let roster = players
  for (let t = tick - ROSTER_STEP; t >= Math.max(0, tick - ROSTER_LOOKBACK); t -= ROSTER_STEP) {
    const candidate = connectedPlayersAt(demo, t)
    if (candidate.length > roster.length) {
      roster = candidate
      found = t
    }
  }
  rosterMemo.set(demo, { tick, rosterTick: found })
  return { players: roster, tick: found }
}

/** Classes played in the spans, in order of first play; the one held at the start of a span counts. */
function classesIn(lists: ScoreIndex['classes'], spans: Span[]): number[] {
  const classes: number[] = []
  for (const { p, from, to } of spans) {
    const changes = lists[p]
    for (let i = 0; i < changes.length && changes[i].tick <= to; i++) {
      const { cls } = changes[i]
      const over = i + 1 < changes.length && changes[i + 1].tick <= from
      if (cls > 0 && !over && !classes.includes(cls)) classes.push(cls)
    }
  }
  return classes
}

/** Player stats at the tick for every connected RED/BLU player (rosterAt); BLU table first. */
export function scoreboardAt(demo: AsyncParser, x: HighlanderExtras | undefined, tick: number): ScoreboardView {
  const index = scoreIndex(demo, x)
  const scoringOk = !!x && x.meta.available.scoring
  const resourceOk = !!x && x.meta.available.resource
  const columns: ScoreColumns = {
    damage: scoringOk || resourceOk,
    heals: scoringOk || resourceOk,
    ubers: index.sources.ubers !== 'none',
    backstabs: index.sources.killDetails,
    headshots: index.sources.killDetails,
    caps: scoringOk || index.sources.caps !== 'none',
    destroyed: index.sources.destroyed,
  }

  const teams: ScoreTeam[] = [
    { team: 3, rows: [] },
    { team: 2, rows: [] },
  ]
  const roster = rosterAt(demo, tick)
  for (const player of roster.players) {
    const p = demo.playerIndexOfEntity(player.user.entityId)
    if (p < 0) continue
    const spans = countedSpans(demo, index, p, tick, roster.tick)
    const totals = x ? damageAndHealsAt(demo, x, p, tick, spans) : null
    const row: ScoreRow = {
      entityId: player.user.entityId,
      p,
      name: player.user.name,
      classId: player.classId,
      // the end-of-demo roster (rosterAt) lists a finished match: nobody is shown as dead there
      alive: roster.tick !== tick || player.health > 0,
      kills: countIn(index.kills, spans),
      assists: countIn(index.assists, spans),
      deaths: countIn(index.deaths, spans),
      damage: totals ? totals.damage : null,
      heals: totals ? totals.heals : null,
      ubers: countIn(index.ubers, spans),
      backstabs: countIn(index.backstabs, spans),
      headshots: countIn(index.headshots, spans),
      caps: x && hasScoring(x, p, tick) ? gainedIn(x.players.scoring, x.players.scoring.caps, spans) : countIn(index.caps, spans),
      destroyed: countIn(index.destroyed, spans),
      classes: classesIn(index.classes, spans),
    }
    if (row.classes.length === 0 && player.classId >= 1) row.classes.push(player.classId)
    teams[player.teamId === 3 ? 0 : 1].rows.push(row)
  }
  for (const t of teams) {
    t.rows.sort(
      (a, b) =>
        (CLASS_ORDER_MAP[a.classId] ?? 99) - (CLASS_ORDER_MAP[b.classId] ?? 99) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    )
  }
  return {
    tick,
    rosterTick: roster.tick,
    columns,
    teams,
    sources: {
      damage: scoringOk ? 'scoring' : resourceOk ? 'resource' : 'none',
      // K and D leave Dead Ringer feigns out only when extras kill events mark them (deathIndex)
      kd: index.sources.killDetails ? 'events' : 'base',
      assists: index.sources.assists,
      ubers: index.sources.ubers,
      caps: scoringOk ? 'scoring' : index.sources.caps,
    },
  }
}

/** K / A / D of one player at the tick, for the player-list tooltip. */
export function kadAt(demo: AsyncParser, x: HighlanderExtras | undefined, p: number, tick: number): { kills: number; assists: number; deaths: number } {
  const index = scoreIndex(demo, x)
  const spans = countedSpans(demo, index, p, tick)
  return { kills: countIn(index.kills, spans), assists: countIn(index.assists, spans), deaths: countIn(index.deaths, spans) }
}
