// Late commands of a player in the per-tick data. The server moves a player when his command arrives, so on a late
// packet he stands for a tick and covers two ticks' way in the next one (or in the one before): about 8 % of the ticks
// in which somebody moves on the 66 Hz demos, 30 % for a laggy player. TF2 interpolates by the player's own clock and
// shows even motion; drawn by server tick the model and the POV view judder. The spans below bridge such holds.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { jumpStart } from '@highlander/scene/playerJumps'

/** From this many held ticks on he stands still. */
const MAX_HOLD = 4
/**
 * More units per tick of a span are a jump too short for jumpStart (a class change, a respawn next door): on eight HL
 * demos a flying player covers up to 35 a tick across a hold, 2,300 a second.
 */
const MAX_BRIDGED_STEP = 36

const wrap = (degrees: number) => Math.abs((((degrees % 360) + 540) % 360) - 180)

/** How far player p moved from tick `since` to t. */
function moveOf(demo: AsyncParser, p: number, t: number, since = t - 1): number {
  const { positionCache } = demo.playerCache
  const a = positionCache.getPosition(p, since)
  const b = positionCache.getPosition(p, t)
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
}

/** How far player p moved and turned from tick t - 1 to t; 0 when none of his commands ran. */
function stepOf(demo: AsyncParser, p: number, t: number): number {
  const { viewAnglesCache } = demo.playerCache
  const c = viewAnglesCache.getAngles(p, t - 1)
  const d = viewAnglesCache.getAngles(p, t)
  return moveOf(demo, p, t) + wrap(d.x - c.x) + wrap(d.y - c.y)
}

interface Hold {
  first: number
  last: number
  /** The tick his state belongs to: the end of the hold away from the double step. -1 when he stands still. */
  at: number
}

function holdAt(demo: AsyncParser, p: number, tick: number): Hold {
  const held = (t: number) => t > 0 && t < demo.ticks && stepOf(demo, p, t) === 0
  let first = tick
  let last = tick
  while (tick - first <= MAX_HOLD && held(first)) first--
  while (last - tick <= MAX_HOLD && held(last + 1)) last++
  if (last === first) return { first, last, at: tick }
  if (last - first >= MAX_HOLD) return { first, last, at: -1 }
  // Somebody who only turns may simply have stopped: his view stays exact, or the end of a flick would come late
  if (moveOf(demo, p, first) === 0 && moveOf(demo, p, last + 1) === 0) return { first, last, at: -1 }
  return { first, last, at: stepOf(demo, p, last + 1) >= stepOf(demo, p, first) ? first : last }
}

/**
 * The two ticks to interpolate player p between while the scene is at `tick` to `tick + 1`: these two, or the ends of
 * a bridged hold. Pure in (demo, p, tick).
 */
export function motionSpan(demo: AsyncParser, p: number, tick: number): [from: number, to: number] {
  const hold = holdAt(demo, p, tick)
  // Standing still: exact, up to the tick he leaves from
  if (hold.at < 0 && tick < hold.last) return [tick, tick + 1]
  let from = hold.at < 0 ? tick : hold.at
  let to = from
  if (from <= tick) {
    const next = holdAt(demo, p, hold.last + 1)
    to = next.at < 0 ? next.first : next.at
  } else {
    const previous = holdAt(demo, p, hold.first - 1)
    from = previous.at < 0 ? previous.last : previous.at
  }
  // Outside the demo the caches have no data
  if (from < 0 || to >= demo.ticks) return [tick, tick + 1]
  if (to - from === 1) return [from, to]
  // A respawn or teleport is not bridged
  if (moveOf(demo, p, to, from) > MAX_BRIDGED_STEP * (to - from)) return [tick, tick + 1]
  for (let t = from; t < to; t++) if (jumpStart(demo, p, t) >= 0) return [tick, tick + 1]
  return [from, to]
}
