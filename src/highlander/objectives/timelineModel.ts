// Timeline markers (contract section 5 F5): medic, objective, spy and engineer moments on the playback slider,
// and the `[` / `]` marker jumps. Marker ticks are playback ticks (cache tick + 2). Built once per
// (demo, extras); the enabled categories filter at read time.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { userAt } from '@components/Analyse/Data/Stays'
import { getDurationFromTicks } from '@utils/parser'
import { findTicks } from '@highlander/extras/findTicks'
import { BUILDING_TYPE } from '@highlander/extras/enums'
import type { HighlanderExtras } from '@highlander/extras/types'

import { deathIndex } from './deaths'
import { prettyPointName } from './format'
import { scoreIndex, teamOfAt } from './scoreboardModel'
import { eventsOf, teamNameAt } from './stopwatch'
import { isMinorPop, uberPops } from './uberPops'

/** Playback tick = cache tick + 2 (DemoViewer INTERP_DELAY_TICKS). */
export const PLAYBACK_OFFSET = 2

export type TimelineCategory = 'medic' | 'objective' | 'spy' | 'engineer'
export type MarkerShape =
  | 'uber'
  | 'drop'
  | 'capture'
  | 'roundWin'
  | 'overtime'
  | 'setup'
  | 'backstab'
  | 'feign'
  | 'sapped'
  | 'decloak'
  | 'sentryBuilt'
  | 'sentryDestroyed'

export interface TimelineMarker {
  /** playback tick */
  tick: number
  category: TimelineCategory
  shape: MarkerShape
  team: number
  /** hover text: clock time and a short description */
  text: string
}

export interface TimelineCategories { medic: boolean; objective: boolean; spy: boolean; engineer: boolean }

const NONE_U8 = 255
const MEDIGUN_NAMES: Record<string, string> = { medigun: 'Uber', kritzkrieg: 'Kritz', quickfix: 'Quick-Fix', vaccinator: 'Vaccinator' }
const BUILDING_NAMES: Record<number, string> = { 0: 'Dispenser', 1: 'Teleporter', 2: 'Sentry', 3: 'Sapper' }

const cache = new WeakMap<AsyncParser, { x: HighlanderExtras; markers: TimelineMarker[] }>()

function nameOf(demo: AsyncParser, p: number, tick: number): string {
  if (!(p >= 0) || p === NONE_U8) return 'world'
  return userAt(demo, p, tick)?.name ?? `#${p}`
}

/** Every marker of every category, sorted by tick. */
export function timelineMarkers(demo: AsyncParser, x: HighlanderExtras): TimelineMarker[] {
  const cached = cache.get(demo)
  if (cached && cached.x === x) return cached.markers

  const rate = x.meta.intervalPerTick > 0 ? 1 / x.meta.intervalPerTick : 66.67
  const out: TimelineMarker[] = []
  const add = (cacheTick: number, category: TimelineCategory, shape: MarkerShape, team: number, what: string) => {
    const tick = cacheTick + PLAYBACK_OFFSET
    out.push({ tick, category, shape, team, text: `${getDurationFromTicks(tick, rate).formatted}  ${what}` })
  }

  // medic
  const deployed = eventsOf(x, 'uberDeployed')
  // demos without player_chargedeployed: the pops the scoreboard counts, whose patient is unknown
  const pops = deployed.length ? deployed : scoreIndex(demo, x).ubers.flatMap((ticks, medic) => ticks.map(tick => ({ tick, medic, target: NONE_U8 })))
  for (const e of uberPops(x, pops)) {
    if (isMinorPop(e)) continue
    const times = e.charges > 1 ? ` ×${e.charges}` : ''
    const on = e.target >= 0 && e.target !== NONE_U8 ? ` on ${nameOf(demo, e.target, e.tick)}` : ''
    add(e.tick, 'medic', 'uber', teamOfAt(demo, e.medic, e.tick, x), `${MEDIGUN_NAMES[e.type ?? 'medigun'] ?? 'Uber'}${times}: ${nameOf(demo, e.medic, e.tick)}${on}`)
  }
  for (const e of eventsOf(x, 'medicDeath')) {
    if (!e.charged) continue
    add(e.tick, 'medic', 'drop', teamOfAt(demo, e.medic, e.tick, x), `Medic drop: ${nameOf(demo, e.medic, e.tick)} (killed by ${nameOf(demo, e.attacker, e.tick)})`)
  }

  // objective
  for (const e of eventsOf(x, 'captured')) {
    add(e.tick, 'objective', 'capture', e.team, `${teamNameAt(x, e.team, e.tick)} captured ${prettyPointName(e.cpName, e.cp)}`)
  }
  for (const e of eventsOf(x, 'roundWin')) {
    const team = e.team === 2 || e.team === 3 ? e.team : 0
    add(e.tick, 'objective', 'roundWin', team, team ? `${teamNameAt(x, team, e.tick)} wins the round` : 'Stalemate')
  }
  for (const e of eventsOf(x, 'overtimeStart')) add(e.tick, 'objective', 'overtime', 0, 'Overtime')
  for (const e of eventsOf(x, 'setupFinished')) add(e.tick, 'objective', 'setup', 0, 'Setup finished')

  // spy
  for (const row of deathIndex(demo, x).rows) {
    if (row.feign) {
      add(row.tick, 'spy', 'feign', teamOfAt(demo, row.victim, row.tick, x), `Dead Ringer: ${row.death.victim.user.name}`)
    } else if (row.kill?.customKill === 2) {
      add(row.tick, 'spy', 'backstab', teamOfAt(demo, row.killer, row.tick, x), `Backstab: ${row.death.killer?.user.name ?? '?'} on ${row.death.victim.user.name}`)
    }
  }
  for (const e of eventsOf(x, 'sapped')) {
    add(e.tick, 'spy', 'sapped', teamOfAt(demo, e.spy, e.tick, x), `Sapper: ${nameOf(demo, e.spy, e.tick)} on ${nameOf(demo, e.owner, e.tick)}'s ${BUILDING_NAMES[e.type] ?? 'building'}`)
  }
  for (const r of findTicks(x, 'decloak', { limit: 1e6 })) {
    if (r.player === undefined) continue
    add(r.tick, 'spy', 'decloak', teamOfAt(demo, r.player, r.tick, x), `Decloak${r.note === 'feign' ? ' (Dead Ringer)' : ''}: ${nameOf(demo, r.player, r.tick)}`)
  }

  // engineer
  for (const e of eventsOf(x, 'buildDone')) {
    if (e.type !== BUILDING_TYPE.SENTRY) continue
    add(e.tick, 'engineer', 'sentryBuilt', teamOfAt(demo, e.builder, e.tick, x), `Sentry built: ${nameOf(demo, e.builder, e.tick)}`)
  }
  for (const e of eventsOf(x, 'destroyed')) {
    if (e.type !== BUILDING_TYPE.SENTRY) continue
    const team = e.building >= 0 ? x.buildings.team[e.building] : teamOfAt(demo, e.owner, e.tick, x)
    add(e.tick, 'engineer', 'sentryDestroyed', team, `Sentry destroyed: ${nameOf(demo, e.owner, e.tick)}'s, by ${nameOf(demo, e.attacker, e.tick)}`)
  }

  out.sort((a, b) => a.tick - b.tick)
  cache.set(demo, { x, markers: out })
  return out
}

export function enabledTimelineMarkers(demo: AsyncParser, x: HighlanderExtras, categories: TimelineCategories): TimelineMarker[] {
  return timelineMarkers(demo, x).filter(m => categories[m.category])
}

/** Team colour key of a marker ('' for neutral). */
export const markerTeamKey = (team: number) => (team === 2 ? 'red' : team === 3 ? 'blue' : '')
