// Where a hit came from, for the POV's damage direction arcs. A pure function of the extras and the base positions.
//
// `player_hurt` names the attacker and the weapon he holds at that tick, not what hit: a rocket lands seconds after the
// shot, and an engineer's sentry shoots while he holds a wrench. So the source is looked up in the tracks:
// - the attacker's projectile, or his sentry's rocket, that went on the tick of the hit near the victim: where it was
//   launched, or where he reflected it. Stickies lie where they were put, so theirs is the middle of the ones that went
//   off;
// - the attacker's sentry whose shot of that tick ended at the victim;
// - else the attacker himself, where he stood at the hit.
// Afterburn and bleeding have no direction.
//
// TF2's own damage indicator shows something else: the place a rocket went off, the demoman for a pipe or sticky, and
// the attacker for bleeding. For a viewer the side the shot came from says more.
//
// On three HL demos (8,231 hits) a projectile goes on the very tick of its hit and a sentry's tracer has it too; the
// tick of slack on both sides catches the few that are one off.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { PROJ } from '@highlander/extras/enums'
import { byPlayerRange, lowerBound, trackIndexAt } from '@highlander/extras/track'
import type { HighlanderExtras } from '@highlander/extras/types'
import { deflectIndexAt, sampleIndex } from './projectileData'

const NONE_U8 = 255
const NONE_U16 = 65535
/** The victim's middle above his feet. */
const VICTIM_MIDDLE = 41
/** A rocket's blast reaches 146 units and a sticky's about 170; the last sample is up to a tick of flight away. */
const PROJECTILE_RADIUS = 300
const TRACER_RADIUS = 100
/** Beyond this a burning tick is afterburn, not the flamethrower. */
const FLAME_REACH = 500
// ETFDmgCustom, tf_shareddefs.h
const DMG_BURNING = 3
const DMG_BURNING_FLARE = 8
const DMG_BLEEDING = 34

export interface HurtSource {
  x: number; y: number; z: number
  kind: 'projectile' | 'sticky' | 'sentry' | 'attacker'
}

/** Projectiles in the order they went, and the sources found so far (a row's source never changes). */
interface SourceIndex { order: Uint32Array; gone: Uint32Array; sources: Map<number, HurtSource | null> }
const indexes = new WeakMap<HighlanderExtras, SourceIndex>()

function indexOf(x: HighlanderExtras): SourceIndex {
  let index = indexes.get(x)
  if (!index) {
    const hidden = x.projectiles.hidden
    const order = Uint32Array.from({ length: x.projectiles.count }, (_, j) => j).sort((a, b) => hidden[a] - hidden[b])
    index = { order, gone: order.map(j => hidden[j]), sources: new Map() }
    indexes.set(x, index)
  }
  return index
}

/** Who launched projectile j. A sentry's rocket has no owner of its own in the extras, only its sentry. */
function launcherOf(x: HighlanderExtras, j: number): number {
  const sentry = x.projectiles.sentry[j]
  return sentry < x.buildings.count ? x.buildings.builder[sentry] : x.projectiles.owner[j]
}

function projectileSource(x: HighlanderExtras, index: SourceIndex, attacker: number, tick: number, mx: number, my: number, mz: number): HurtSource | null {
  const pj = x.projectiles
  let nearest = -1, nearestDistance = PROJECTILE_RADIUS
  let stickies = 0, sx = 0, sy = 0, sz = 0
  for (let k = lowerBound(index.gone, tick - 1); k < index.order.length && index.gone[k] <= tick + 1; k++) {
    const j = index.order[k]
    if (pj.posCount[j] === 0) continue
    const deflect = deflectIndexAt(x, j, tick)
    if ((deflect >= 0 ? pj.deflects.owner[deflect] : launcherOf(x, j)) !== attacker) continue
    const i = (pj.posStart[j] + pj.posCount[j] - 1) * 3
    const px = pj.pos[i], py = pj.pos[i + 1], pz = pj.pos[i + 2]
    const distance = Math.hypot(px - mx, py - my, pz - mz)
    if (!(distance < PROJECTILE_RADIUS)) continue
    if (pj.kind[j] === PROJ.STICKY) {
      stickies++
      sx += px; sy += py; sz += pz
    }
    if (distance < nearestDistance) {
      nearest = j
      nearestDistance = distance
    }
  }
  if (nearest < 0) return null
  if (pj.kind[nearest] === PROJ.STICKY) return { x: sx / stickies, y: sy / stickies, z: sz / stickies, kind: 'sticky' }
  const deflect = deflectIndexAt(x, nearest, tick)
  const i = sampleIndex(x, nearest, deflect >= 0 ? pj.deflects.ticks[deflect] : pj.created[nearest]) * 3
  return { x: pj.pos[i], y: pj.pos[i + 1], z: pj.pos[i + 2], kind: 'projectile' }
}

function sentrySource(x: HighlanderExtras, attacker: number, tick: number, mx: number, my: number, mz: number): HurtSource | null {
  const tracers = x.tempents.tracers
  const { builder, xform, count } = x.buildings
  for (let k = lowerBound(tracers.tick, tick - 1); k < tracers.tick.length && tracers.tick[k] <= tick + 1; k++) {
    const j = tracers.sentry[k]
    if (j === NONE_U16 || j >= count || builder[j] !== attacker) continue
    if (Math.hypot(tracers.ex[k] - mx, tracers.ey[k] - my, tracers.ez[k] - mz) > TRACER_RADIUS) continue
    const i = trackIndexAt(xform, j, tick)
    if (i >= 0) return { x: xform.x[i], y: xform.y[i], z: xform.z[i], kind: 'sentry' }
  }
  return null
}

/** Where the hit of `hurts` row `row` came from; null for self damage, the world, afterburn and bleeding. */
export function hurtSourceAt(x: HighlanderExtras, demo: AsyncParser, row: number): HurtSource | null {
  const index = indexOf(x)
  const known = index.sources.get(row)
  if (known !== undefined) return known

  const { hurts } = x
  const attacker = hurts.attacker[row], victim = hurts.victim[row]
  let source: HurtSource | null = null
  if (attacker !== NONE_U8 && attacker !== victim && demo.entityPlayerMap.has(attacker) && demo.entityPlayerMap.has(victim)) {
    const tick = hurts.tick[row]
    const at = Math.min(tick, demo.ticks - 1)
    const v = demo.playerCache.positionCache.getPosition(victim, at)
    const mz = v.z + VICTIM_MIDDLE
    source = projectileSource(x, index, attacker, tick, v.x, v.y, mz) ?? sentrySource(x, attacker, tick, v.x, v.y, mz)
    if (!source) {
      const a = demo.playerCache.positionCache.getPosition(attacker, at)
      const custom = hurts.custom[row]
      const overTime =
        custom === DMG_BLEEDING || custom === DMG_BURNING_FLARE || (custom === DMG_BURNING && Math.hypot(a.x - v.x, a.y - v.y) > FLAME_REACH)
      if (!overTime) source = { x: a.x, y: a.y, z: a.z, kind: 'attacker' }
    }
  }
  index.sources.set(row, source)
  return source
}

export interface HitTaken {
  tick: number
  attacker: number
  damage: number
  source: HurtSource
}

/** Each attacker's latest hit on player `p` with a direction, up to `ticks` before tickF, newest first, at most `max`. */
export function hitsTakenAt(x: HighlanderExtras, demo: AsyncParser, p: number, tickF: number, ticks: number, max: number): HitTaken[] {
  const { hurts } = x
  const out: HitTaken[] = []
  const rows = byPlayerRange(x.derived.hurtsByVictim, hurts, p, Math.ceil(tickF - ticks), Math.floor(tickF) + 1)
  for (let k = rows.length - 1; k >= 0 && out.length < max; k--) {
    const row = rows[k]
    const attacker = hurts.attacker[row]
    // Hits on an ubered player deal 0
    if (hurts.damage[row] === 0 || out.some(hit => hit.attacker === attacker)) continue
    const source = hurtSourceAt(x, demo, row)
    if (source) out.push({ tick: hurts.tick[row], attacker, damage: hurts.damage[row], source })
  }
  return out
}
