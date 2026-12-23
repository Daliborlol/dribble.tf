// Respawns, teleporter trips and other jumps in the per-tick player data. The parser fills the ticks between two
// snapshots linearly, so on a 33 Hz demo (and across a lost snapshot) a jump reads as equal steps through the map.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'

/** Farther than this between two snapshots is a jump: TF2 caps the speed near 53 units a tick on each axis. */
const JUMP_DISTANCE = 256
/** No smaller step can belong to a jump over a few ticks, so most ticks are decided by one comparison. */
const MIN_JUMP_STEP = 64
/** Two filled steps differ by the rounding of the fixed-point cache only. */
const SAME_STEP = 0.02

/**
 * The last tick before the jump when player p is jumping between `tick` and `tick + 1`, else -1. He is to be drawn
 * there, without interpolation, until the tick that has him at the new place. Pure in (demo, p, tick).
 */
export function jumpStart(demo: AsyncParser, p: number, tick: number): number {
  if (tick < 0 || tick + 1 >= demo.ticks) return -1
  const { positionCache } = demo.playerCache
  const a = positionCache.getPosition(p, tick)
  const b = positionCache.getPosition(p, tick + 1)
  const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z
  const step = Math.hypot(x, y, z)
  if (step < MIN_JUMP_STEP) return -1

  const same = (t: number) => {
    const c = positionCache.getPosition(p, t)
    const d = positionCache.getPosition(p, t + 1)
    return Math.abs(d.x - c.x - x) < SAME_STEP && Math.abs(d.y - c.y - y) < SAME_STEP && Math.abs(d.z - c.z - z) < SAME_STEP
  }
  let first = tick
  let last = tick + 1
  while (first > 0 && same(first - 1)) first--
  while (last + 1 < demo.ticks && same(last)) last++
  return step * (last - first) > JUMP_DISTANCE ? first : -1
}
