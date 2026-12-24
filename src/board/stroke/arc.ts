import { distance3, emptyPath, pathLength, pushPoint, toGeometry, type StrokeGeometry } from './path.ts'
import type { Vec3 } from './query.ts'

//
// ─── ARC ────────────────────────────────────────────────────────────────────────
//
// A jump from one surface to another, as a thrown ball would fly it: even over the ground, and
// through a top that is above both ends. It hangs in the air, so it has no normals, and whoever
// draws it puts a shadow on the ground below.
//

/** The top is at least this far above the higher end, */
const MIN_RISE = 96
/** or this share of the distance over the ground, when that is more. */
const RISE_PER_DISTANCE = 0.2
/** Points are about this far apart: enough for the curve to look round at any size. */
const STEP = 24

/** How high above the higher end an arc between two points goes. */
export const arcTop = (from: Vec3, to: Vec3) =>
  Math.max(from.z, to.z) + Math.max(MIN_RISE, RISE_PER_DISTANCE * Math.hypot(to.x - from.x, to.y - from.y))

export const buildArc = (from: Vec3, to: Vec3): StrokeGeometry => {
  // z(t) = from.z + climb * t + bend * t * (1 - t) has its highest point exactly at `top`
  const climb = to.z - from.z
  const rise = arcTop(from, to) - from.z
  const bend = 2 * rise - climb + 2 * Math.sqrt(rise * (rise - climb))
  const at = (t: number): [number, number, number] => [
    from.x + (to.x - from.x) * t,
    from.y + (to.y - from.y) * t,
    from.z + climb * t + bend * t * (1 - t),
  ]

  // Measured roughly first, to know how many points the curve needs
  const rough = emptyPath()
  for (let i = 0; i <= 8; i++) pushPoint(rough, ...at(i / 8), 0, 0, 0)
  let length = 0
  for (let i = 1; i < pathLength(rough); i++) length += distance3(rough.points, i - 1, i)
  const steps = Math.max(16, Math.min(64, Math.ceil(length / STEP)))

  const path = emptyPath()
  for (let i = 0; i <= steps; i++) pushPoint(path, ...at(i / steps), 0, 0, 0)
  return toGeometry(path, { inAir: true })
}
