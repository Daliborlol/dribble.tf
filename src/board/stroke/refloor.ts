import { unpackNormal } from '../../live/shared/board.ts'

import type { MapHit } from './mapIndex.ts'
import { emptyPath, INK_LIFT, pushPoint, setPoint, toGeometry, type StrokeGeometry } from './path.ts'
import { FLOOR_REACH, type MapQuery } from './query.ts'

//
// ─── A DRAWING ON ANOTHER FLOOR ─────────────────────────────────────────────────
//
// For a drawing that is there already: down to the floor under it when it has landed on a roof,
// up a storey, or moved along the ground. Every point finds its own floor, so the drawing keeps
// lying on ramps and steps. Only for ink that lies on a surface; what hangs in the air is moved
// as it is.
//

/** `drop`: to the next floor below. `raise`: to the next floor above. Or moved by so many units, on the floor it is on. */
export type Refloor = 'drop' | 'raise' | { dx: number; dy: number }

/** A storey is at least this far from the next. Less is the same floor, or a step of it. */
const STOREY = FLOOR_REACH
/** On the way up a point does not go this much further than the lowest one: that is the roof over the next storey. */
const SAME_STOREY = 128

/**
 * The same stroke on another floor, or null when nothing of it can go there. A point without a floor to go to keeps
 * its distance to the points that have one, so the shape stays whole over a gap.
 */
export const refloor = (map: MapQuery, stroke: StrokeGeometry, how: Refloor): StrokeGeometry | null => {
  const count = stroke.points.length / 3
  const shift = typeof how === 'object' ? how : { dx: 0, dy: 0 }

  if (!stroke.normals) {
    if (typeof how !== 'object') return null
    const points = stroke.points.map((value, i) => value + (i % 3 === 0 ? shift.dx : i % 3 === 1 ? shift.dy : 0))
    return { ...stroke, points }
  }

  /** The surface a point of the stroke goes to: its height and normal, or null when there is none for it. */
  const floorFor = (x: number, y: number, z: number) => {
    if (how === 'drop') return map.floorBelow(x, y, z - STOREY)
    if (how === 'raise') return map.floorAbove(x, y, z + STOREY)
    return map.floorNear(x, y, z, FLOOR_REACH)
  }

  const path = emptyPath()
  path.breaks = [...(stroke.breaks ?? [])]
  const floors: (MapHit | null)[] = []
  for (let i = 0; i < count; i++) {
    const [nx, ny, nz] = unpackNormal(stroke.normals[i])
    const x = stroke.points[i * 3] - nx * INK_LIFT + shift.dx
    const y = stroke.points[i * 3 + 1] - ny * INK_LIFT + shift.dy
    const z = stroke.points[i * 3 + 2] - nz * INK_LIFT
    pushPoint(path, x, y, z, nx, ny, nz)
    floors.push(floorFor(x, y, z))
  }

  const wayOf = (floor: MapHit, z: number) => floor.point.z - z
  const ways = floors.flatMap((floor, i) => (floor ? [wayOf(floor, path.points[i * 3 + 2])] : []))
  const furthest = how === 'raise' ? Math.min(...ways) + SAME_STOREY : Infinity
  const counted = ways.filter(way => way <= furthest)
  if (counted.length === 0) return null
  // Points that found no floor go along by as much as the others did on average
  const average = counted.reduce((sum, way) => sum + way, 0) / counted.length
  floors.forEach((floor, i) => {
    const x = path.points[i * 3]
    const y = path.points[i * 3 + 1]
    const z = path.points[i * 3 + 2]
    if (floor && wayOf(floor, z) <= furthest) {
      setPoint(path, i, x, y, floor.point.z, floor.normal.x, floor.normal.y, floor.normal.z)
    } else path.points[i * 3 + 2] = z + average
  })

  const result = toGeometry(path)
  if (!stroke.fill) return result
  const vertices = [...stroke.fill.vertices]
  for (let i = 0; i < vertices.length; i += 3) {
    vertices[i] += shift.dx
    vertices[i + 1] += shift.dy
    const z = vertices[i + 2] - INK_LIFT
    const floor = floorFor(vertices[i], vertices[i + 1], z)
    const height = floor && wayOf(floor, z) <= furthest ? floor.point.z : z + average
    vertices[i + 2] = Math.round((height + INK_LIFT) * 10) / 10
  }
  return { ...result, fill: { vertices, triangles: [...stroke.fill.triangles] } }
}
