// What the timeline track itself shows under the F5 markers: where each round starts and ends, and the kills. The
// results change only with the demo, the extras or the marker settings, never with the playback tick.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { ROUND_STATE, RULES } from '@highlander/extras/enums'
import type { HighlanderExtras } from '@highlander/extras/types'

import { deathIndex } from './deaths'
import { teamOfAt } from './scoreboardModel'
import { eventsOf } from './stopwatch'
import { PLAYBACK_OFFSET, type TimelineCategories } from './timelineModel'

// The base parser only returns round ends, so without extras a round starts this long after the previous end, to skip
// part of the humiliation period
const ROUND_HUMILIATION_BUFFER_TICKS = 300

/** States a round begins from: the freeze time, or the end of the previous round. */
const BEFORE_ROUND = new Set<number>([
  ROUND_STATE.PREROUND,
  ROUND_STATE.TEAM_WIN,
  ROUND_STATE.RESTART,
  ROUND_STATE.STALEMATE,
  ROUND_STATE.BONUS,
  ROUND_STATE.BETWEEN_ROUNDS,
])

const startsCache = new WeakMap<HighlanderExtras, number[]>()

/**
 * Cache ticks at which play starts (the round state turns to RUNNING). Not counted: a round already running when the
 * recording began, and the waiting-for-players round a server falls back to after the match.
 */
export function roundStarts(x: HighlanderExtras): number[] {
  const cached = startsCache.get(x)
  if (cached) return cached
  const r = x.objectives.rules
  const starts: number[] = []
  let previous = -1
  for (let i = r.offsets[0] ?? 0; i < (r.offsets[1] ?? 0); i++) {
    const state = r.roundState[i]
    if (state === ROUND_STATE.RUNNING && BEFORE_ROUND.has(previous) && (r.flags[i] & RULES.WAITING_FOR_PLAYERS) === 0) {
      starts.push(r.ticks[i])
    }
    previous = state
  }
  startsCache.set(x, starts)
  return starts
}

/** One round of the timeline, in playback ticks. */
export interface TimelineRound {
  tick: number
  /** the round's win, or the end of the demo */
  endTick: number
  winningTeam: string
}

/** The round ends. The base parser leaves out the wins on the time limit, the extras have every one. */
function roundEnds(demo: AsyncParser, x: HighlanderExtras | undefined): { endTick: number; winner?: string }[] {
  const wins = x ? eventsOf(x, 'roundWin') : []
  if (wins.length === 0) return demo.rounds ?? []
  return wins.map(({ tick, team }) => ({ endTick: tick, winner: team === 2 ? 'red' : team === 3 ? 'blue' : undefined }))
}

/** The rounds of a demo: from the round state when the extras have it, else estimated from the round ends. */
export function timelineRounds(demo: AsyncParser, x: HighlanderExtras | undefined): TimelineRound[] {
  const ends = roundEnds(demo, x)
  const starts = x ? roundStarts(x) : []

  if (starts.length === 0) {
    const estimated = [
      {
        tick: ROUND_HUMILIATION_BUFFER_TICKS,
        endTick: ends[0]?.endTick ?? demo.ticks,
        winningTeam: ends[0]?.winner || 'none',
      },
    ]
    // The last round is always the end of the demo, so we can ignore it
    ends.slice(0, -1).forEach((round, index) => {
      estimated.push({
        tick: round.endTick + ROUND_HUMILIATION_BUFFER_TICKS,
        endTick: ends[index + 1].endTick,
        winningTeam: ends[index + 1].winner || 'none',
      })
    })
    return estimated
  }

  const rounds: TimelineRound[] = []
  let next = 0
  let previousEnd = 0
  for (const end of ends) {
    // A start the demo does not have (the recording began in this round, or has a gap)
    if (next >= starts.length || starts[next] >= end.endTick) {
      rounds.push({
        tick: previousEnd ? previousEnd + ROUND_HUMILIATION_BUFFER_TICKS : 1,
        endTick: end.endTick,
        winningTeam: end.winner || 'none',
      })
    }
    // More than one start before the end: only the last one led to the win, the others were restarted
    for (; next < starts.length && starts[next] < end.endTick; next++) {
      const last = next + 1 >= starts.length || starts[next + 1] >= end.endTick
      rounds.push({
        tick: starts[next] + PLAYBACK_OFFSET,
        endTick: last ? end.endTick : starts[next + 1],
        winningTeam: last ? end.winner || 'none' : 'none',
      })
    }
    previousEnd = end.endTick
  }
  // A round the end of the recording cut off
  for (; next < starts.length; next++) {
    rounds.push({
      tick: starts[next] + PLAYBACK_OFFSET,
      endTick: starts[next + 1] ?? demo.ticks,
      winningTeam: 'none',
    })
  }
  return rounds
}

/** Playback ticks of the kills by RED and by BLU players. */
export interface TimelineKills {
  red: number[]
  blue: number[]
}

/**
 * Kills by team, without suicides and Dead Ringer feigns, and without the kills the marker strip already shows:
 * `markers` are its enabled categories (medic drops, backstabs).
 */
export function timelineKills(
  demo: AsyncParser,
  x: HighlanderExtras | undefined,
  markers: Pick<TimelineCategories, 'medic' | 'spy'>
): TimelineKills {
  const drops = new Set<string>()
  if (x && markers.medic) {
    for (const e of eventsOf(x, 'medicDeath')) if (e.charged) drops.add(`${e.medic}:${e.tick}`)
  }
  const kills: TimelineKills = { red: [], blue: [] }
  for (const row of deathIndex(demo, x).rows) {
    if (row.suicide || row.feign) continue
    if (x && markers.spy && row.kill?.customKill === 2) continue
    if (drops.size && [-1, 0, 1].some(d => drops.has(`${row.victim}:${row.tick + d}`))) continue
    const team = teamOfAt(demo, row.killer, row.tick, x) || row.death.killerTeam
    if (team === 2) kills.red.push(row.tick + PLAYBACK_OFFSET)
    else if (team === 3) kills.blue.push(row.tick + PLAYBACK_OFFSET)
  }
  return kills
}
