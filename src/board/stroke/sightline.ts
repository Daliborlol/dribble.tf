import type { MapHit } from './mapIndex.ts'
import { emptyPath, pathLength, pushPoint, toGeometry, type StrokeGeometry } from './path.ts'
import type { MapQuery, Vec3 } from './query.ts'

//
// ─── SIGHTLINE ──────────────────────────────────────────────────────────────────
//
// A straight line from eyes to eyes that says whether they see each other. The map is asked, so
// it is right even when no single view shows both ends.
//
// What goes on the board is a stroke of the shape `line` without normals. A free line is one piece
// of two points. A blocked one has four pieces: from the first end to the block, from the block
// to the other end (to be drawn dashed), and the two strokes of a small cross at the block.
//

/** A standing player's eyes are this far above the floor. */
export const EYE_HEIGHT = 68
/** Half the size of the cross where a sightline is blocked. */
const CROSS = 10
/** An end on a wall stands this far off it, or the wall itself would be in the way. */
const OFF_WALL = 2

/**
 * One end of a sightline: where the user pointed, as a place to look from. A floor becomes the eyes of someone
 * standing there, a wall the spot itself. For a player pass his eyes as they are.
 */
export const sightEnd = (hit: MapHit): Vec3 => {
  const { point, normal } = hit
  if (hit.isFloor) return { x: point.x, y: point.y, z: point.z + EYE_HEIGHT }
  return { x: point.x + normal.x * OFF_WALL, y: point.y + normal.y * OFF_WALL, z: point.z + normal.z * OFF_WALL }
}

export type Sightline = StrokeGeometry & {
  /** Where the first thing in the way is, or null when the two see each other. */
  blockedAt: Vec3 | null
}

export const buildSightline = (map: MapQuery, from: Vec3, to: Vec3): Sightline => {
  const path = emptyPath()
  const add = ({ x, y, z }: Vec3) => pushPoint(path, x, y, z, 0, 0, 0)
  const piece = (a: Vec3, b: Vec3) => {
    if (pathLength(path) > 0) path.breaks.push(pathLength(path))
    add(a)
    add(b)
  }

  const block = map.blocked(from, to)
  if (!block) {
    piece(from, to)
    return { ...toGeometry(path, { inAir: true }), blockedAt: null }
  }

  const at = block.point
  piece(from, at)
  piece(at, to)

  // The cross stands across the line, so that it reads as one from wherever the line is seen from the side
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)
  const along = { x: (to.x - from.x) / length, y: (to.y - from.y) / length, z: (to.z - from.z) / length }
  const flat = Math.hypot(along.x, along.y)
  const side = flat > 1e-3 ? { x: -along.y / flat, y: along.x / flat, z: 0 } : { x: 1, y: 0, z: 0 }
  const up = {
    x: along.y * side.z - along.z * side.y,
    y: along.z * side.x - along.x * side.z,
    z: along.x * side.y - along.y * side.x,
  }
  const arm = (a: number, b: number): Vec3 => ({
    x: at.x + (side.x * a + up.x * b) * CROSS,
    y: at.y + (side.y * a + up.y * b) * CROSS,
    z: at.z + (side.z * a + up.z * b) * CROSS,
  })
  piece(arm(-1, -1), arm(1, 1))
  piece(arm(-1, 1), arm(1, -1))
  return { ...toGeometry(path, { inAir: true }), blockedAt: { x: at.x, y: at.y, z: at.z } }
}
