import { pathLength, type Path } from './path.ts'
import { FLOOR_REACH, type MapQuery } from './query.ts'

//
// ─── A CALM HAND ────────────────────────────────────────────────────────────────
//
// From the overview a pixel is several units wide, so that the tremble of a hand, which nobody sees while drawing,
// is a zigzag for everyone who stands next to the ink. A finished stroke is evened out by less than the pointer could
// have meant. Whoever drew it sees no difference.
//

/** How far along the pointer's way the points around one count, in pixels. */
const SIGMA_PX = 7
const REACH_PX = 16
/** No point moves further than this. */
const MAX_SHIFT_PX = 2
/** A floor this much higher or lower is another step or a crate, not the ground the point was on. */
const SAME_FLOOR = 20
/** The least a normal of the floor points up, as in mapIndex.ts. */
const FLOOR_NORMAL = 0.7

/**
 * Evens out a path that a hand has drawn. `travel` is how far the pointer had gone at every point and `scale` the units
 * a pixel covered there. The ends of every piece stay, and what lies on the floor stays on the floor.
 */
export const smoothPath = (map: MapQuery, path: Path, travel: number[], scale: number[]): Path => {
  const { points, normals, breaks } = path
  const count = pathLength(path)
  const result: Path = { points: [...points], normals: [...normals], breaks: [...breaks] }
  const starts = [0, ...breaks, count]

  for (let piece = 0; piece + 1 < starts.length; piece++) {
    const from = starts[piece]
    const last = starts[piece + 1] - 1
    for (let at = from + 1; at < last; at++) {
      const nx = normals[at * 3]
      const ny = normals[at * 3 + 1]
      const nz = normals[at * 3 + 2]
      const isFloor = nz >= FLOOR_NORMAL
      let isFlat = true
      let x = 0
      let y = 0
      let z = 0
      let weights = 0
      const add = (i: number) => {
        const weight = Math.exp(-(((travel[i] - travel[at]) / SIGMA_PX) ** 2) / 2)
        x += points[i * 3] * weight
        y += points[i * 3 + 1] * weight
        z += points[i * 3 + 2] * weight
        weights += weight
        isFlat &&= normals[i * 3] * nx + normals[i * 3 + 1] * ny + normals[i * 3 + 2] * nz > 0.999
      }
      add(at)
      // The same on both sides, or the ends would pull the ink towards the middle
      for (let i = 1; at - i >= from && at + i <= last; i++) {
        if (travel[at] - travel[at - i] > REACH_PX || travel[at + i] - travel[at] > REACH_PX) break
        add(at - i)
        add(at + i)
      }

      let dx = x / weights - points[at * 3]
      let dy = y / weights - points[at * 3 + 1]
      let dz = z / weights - points[at * 3 + 2]
      if (isFloor) dz = 0
      // On a wall only within the wall, and not at its corners
      else if (!isFlat) continue
      const shift = Math.hypot(dx, dy, dz)
      if (shift < 0.01) continue
      const share = Math.min(1, (MAX_SHIFT_PX * scale[at]) / shift)
      dx *= share
      dy *= share
      dz *= share

      if (isFloor) {
        const floor = map.floorNear(points[at * 3] + dx, points[at * 3 + 1] + dy, points[at * 3 + 2], FLOOR_REACH)
        if (!floor || Math.abs(floor.point.z - points[at * 3 + 2]) > SAME_FLOOR) continue
        dz = floor.point.z - points[at * 3 + 2]
        result.normals[at * 3] = floor.normal.x
        result.normals[at * 3 + 1] = floor.normal.y
        result.normals[at * 3 + 2] = floor.normal.z
      }
      result.points[at * 3] += dx
      result.points[at * 3 + 1] += dy
      result.points[at * 3 + 2] += dz
    }
  }
  return result
}
