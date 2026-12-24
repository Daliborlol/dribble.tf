import { BOARD_LIMITS } from '../../live/shared/board.ts'

import {
  emptyPath,
  INK_LIFT,
  pathLength,
  pushPoint,
  simplifyPath,
  toGeometry,
  type Path,
  type StrokeGeometry,
} from './path.ts'
import { FLOOR_REACH, type MapQuery, type Vec3 } from './query.ts'

//
// ─── CIRCLES AND AREAS ──────────────────────────────────────────────────────────
//
// A closed outline on the floor and the tinted ground inside it. The ground is a small mesh of
// its own, laid over the floor point by point: a flat disc would cut into slopes and hang over
// steps. Where the floor is a storey higher or lower, or missing, the mesh has a hole.
//

export type Fill = NonNullable<StrokeGeometry['fill']>

/** Vertices of a fill are about this far apart where there is room for them. */
const FILL_STEP = 48
/** The outline of an area is turned into triangles from at most this many corners. */
const MAX_CORNERS = 48
/** A triangle that climbs more than this, and more steeply than a ramp does, hangs between two storeys. */
const MAX_CLIMB = 64

const round1 = (value: number) => Math.round(value * 10) / 10

/** The same path with its first point once more at the end, and in one piece. */
export const closePath = (path: Path): Path => {
  const count = pathLength(path)
  const closed: Path = { points: [...path.points], normals: [...path.normals], breaks: [] }
  if (count < 2) return closed
  const last = (count - 1) * 3
  const gap = Math.hypot(
    path.points[last] - path.points[0],
    path.points[last + 1] - path.points[1],
    path.points[last + 2] - path.points[2]
  )
  if (gap > 0.5) {
    closed.points.push(path.points[0], path.points[1], path.points[2])
    closed.normals.push(path.normals[0], path.normals[1], path.normals[2])
  }
  return closed
}

type Mesh = {
  /** x, y, z of every vertex, on the floor. */
  vertices: number[]
  /** Whether a floor was found under each vertex. */
  isOnFloor: boolean[]
  triangles: number[]
}

/** The triangles that lie on the ground, lifted off it, with only the vertices they use. */
const toFill = ({ vertices, isOnFloor, triangles }: Mesh): Fill | undefined => {
  const used = new Map<number, number>()
  const result: Fill = { vertices: [], triangles: [] }
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const corners = [triangles[i], triangles[i + 1], triangles[i + 2]]
    if (corners.some(corner => !isOnFloor[corner])) continue
    const heights = corners.map(corner => vertices[corner * 3 + 2])
    const climb = Math.max(...heights) - Math.min(...heights)
    let longest = 0
    for (let side = 0; side < 3; side++) {
      const a = corners[side] * 3
      const b = corners[(side + 1) % 3] * 3
      longest = Math.max(longest, Math.hypot(vertices[a] - vertices[b], vertices[a + 1] - vertices[b + 1]))
    }
    if (climb > Math.max(MAX_CLIMB, 0.9 * longest)) continue
    for (const corner of corners) {
      let at = used.get(corner)
      if (at === undefined) {
        at = used.size
        used.set(corner, at)
        result.vertices.push(
          round1(vertices[corner * 3]),
          round1(vertices[corner * 3 + 1]),
          round1(vertices[corner * 3 + 2] + INK_LIFT)
        )
      }
      result.triangles.push(at)
    }
  }
  return result.triangles.length > 0 ? result : undefined
}

//
// ─── CIRCLE ─────────────────────────────────────────────────────────────────────
//

/**
 * A circle on the floor around a point of it. The rim and the ground inside follow the floor outward from the middle,
 * so it lies on a ramp as well as on level ground and never jumps to the storey above. `isPreview` makes a coarser one
 * that is cheap enough for every frame of a drag.
 */
export const buildCircle = (map: MapQuery, center: Vec3, radius: number, isPreview = false): StrokeGeometry => {
  const r = Math.max(radius, 8)
  const spokes = isPreview ? 16 : 32
  const maxRings = isPreview ? 3 : Math.floor((BOARD_LIMITS.fillVertices - 1) / spokes)
  const rings = Math.max(1, Math.min(maxRings, Math.ceil(r / FILL_STEP)))
  const spacing = r / rings
  const steps = Math.ceil(spacing / FLOOR_REACH)

  const mesh: Mesh = { vertices: [center.x, center.y, center.z], isOnFloor: [true], triangles: [] }
  const vertexAt = (ring: number, spoke: number) => 1 + (spoke % spokes) * rings + ring - 1
  for (let spoke = 0; spoke < spokes; spoke++) {
    const angle = (spoke / spokes) * Math.PI * 2
    let height = center.z
    for (let ring = 1; ring <= rings; ring++) {
      let isOnFloor = false
      let x = center.x
      let y = center.y
      // In steps no longer than the floor rule's reach, or stairs would be lost on the way out
      for (let step = 1; step <= steps; step++) {
        const distance = (ring - 1 + step / steps) * spacing
        x = center.x + Math.cos(angle) * distance
        y = center.y + Math.sin(angle) * distance
        const floor = map.floorNear(x, y, height, FLOOR_REACH)
        isOnFloor = floor !== null
        if (floor) height = floor.point.z
      }
      mesh.vertices.push(x, y, height)
      mesh.isOnFloor.push(isOnFloor)
    }
  }
  for (let spoke = 0; spoke < spokes; spoke++) {
    mesh.triangles.push(0, vertexAt(1, spoke), vertexAt(1, spoke + 1))
    for (let ring = 1; ring < rings; ring++) {
      const a = vertexAt(ring, spoke)
      const b = vertexAt(ring + 1, spoke)
      const c = vertexAt(ring + 1, spoke + 1)
      const d = vertexAt(ring, spoke + 1)
      mesh.triangles.push(a, b, c, a, c, d)
    }
  }

  const rim = emptyPath()
  const count = isPreview ? 32 : Math.max(32, Math.min(96, Math.ceil((Math.PI * 2 * r) / 24)))
  for (let i = 0; i <= count; i++) {
    const angle = ((i % count) / count) * Math.PI * 2
    const x = center.x + Math.cos(angle) * r
    const y = center.y + Math.sin(angle) * r
    const near = vertexAt(rings, Math.round((i % count) * (spokes / count)))
    const height = mesh.vertices[near * 3 + 2]
    const floor = map.floorNear(x, y, height, FLOOR_REACH)
    if (floor) pushPoint(rim, x, y, floor.point.z, floor.normal.x, floor.normal.y, floor.normal.z)
    else pushPoint(rim, x, y, height, 0, 0, 1)
  }

  return { ...toGeometry(rim), fill: toFill(mesh) }
}

//
// ─── AREA ───────────────────────────────────────────────────────────────────────
//

/** The corners of a closed outline, without the point that closes it, few enough to cut into triangles. */
const cornersOf = (outline: Path): Path => {
  const count = pathLength(outline) - 1
  const open: Path = {
    points: outline.points.slice(0, count * 3),
    normals: outline.normals.slice(0, count * 3),
    breaks: [],
  }
  return simplifyPath(open, () => 4, MAX_CORNERS)
}

/** Twice the area of a triangle on the map seen from above, positive when its corners go round to the left. */
const turn = (points: number[], a: number, b: number, c: number) =>
  (points[b * 3] - points[a * 3]) * (points[c * 3 + 1] - points[a * 3 + 1]) -
  (points[b * 3 + 1] - points[a * 3 + 1]) * (points[c * 3] - points[a * 3])

/**
 * Cuts a shape without holes into triangles, seen from above, by taking off one corner after another. An outline that
 * crosses itself gets triangles too, if not pretty ones.
 */
const cutIntoTriangles = (points: number[]): number[] => {
  const count = points.length / 3
  let ring = [...Array(count).keys()]
  let area = 0
  for (let i = 0; i < count; i++) area += turn(points, 0, i, (i + 1) % count)
  if (area < 0) ring.reverse()

  const isInside = (p: number, a: number, b: number, c: number) =>
    turn(points, a, b, p) >= 0 && turn(points, b, c, p) >= 0 && turn(points, c, a, p) >= 0
  const triangles: number[] = []
  while (ring.length > 3) {
    let ear = -1
    for (let i = 0; i < ring.length && ear < 0; i++) {
      const a = ring[(i + ring.length - 1) % ring.length]
      const b = ring[i]
      const c = ring[(i + 1) % ring.length]
      if (turn(points, a, b, c) <= 0) continue
      if (!ring.some(p => p !== a && p !== b && p !== c && isInside(p, a, b, c))) ear = i
    }
    // Nothing to take off cleanly: the outline crosses itself here. Any corner will do to get on.
    if (ear < 0) ear = 0
    triangles.push(ring[(ear + ring.length - 1) % ring.length], ring[ear], ring[(ear + 1) % ring.length])
    ring = ring.filter((_, i) => i !== ear)
  }
  if (ring.length === 3) triangles.push(ring[0], ring[1], ring[2])
  return triangles
}

/** Every triangle becomes four, with new vertices in the middle of the sides. False when there is no room for them. */
const split = (mesh: Mesh): boolean => {
  const { vertices, triangles } = mesh
  const middles = new Map<number, number>()
  const count = vertices.length / 3
  let added = 0
  for (let i = 0; i < triangles.length; i += 3) {
    for (let side = 0; side < 3; side++) {
      const a = triangles[i + side]
      const b = triangles[i + ((side + 1) % 3)]
      const key = Math.min(a, b) * count + Math.max(a, b)
      if (!middles.has(key)) middles.set(key, count + added++)
    }
  }
  if (count + added > BOARD_LIMITS.fillVertices || triangles.length * 4 > BOARD_LIMITS.fillVertices * 6) return false

  for (const [key, at] of middles) {
    const a = Math.floor(key / count) * 3
    const b = (key % count) * 3
    vertices[at * 3] = (vertices[a] + vertices[b]) / 2
    vertices[at * 3 + 1] = (vertices[a + 1] + vertices[b + 1]) / 2
    vertices[at * 3 + 2] = (vertices[a + 2] + vertices[b + 2]) / 2
  }
  const middle = (a: number, b: number) => middles.get(Math.min(a, b) * count + Math.max(a, b))!
  const next: number[] = []
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]]
    const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)]
    next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca)
  }
  mesh.triangles = next
  return true
}

const longestSide = ({ vertices, triangles }: Mesh) => {
  let longest = 0
  for (let i = 0; i < triangles.length; i += 3) {
    for (let side = 0; side < 3; side++) {
      const a = triangles[i + side] * 3
      const b = triangles[i + ((side + 1) % 3)] * 3
      longest = Math.max(longest, Math.hypot(vertices[a] - vertices[b], vertices[a + 1] - vertices[b + 1]))
    }
  }
  return longest
}

const meshOf = (outline: Path): Mesh | null => {
  if (pathLength(outline) < 4) return null
  const corners = cornersOf(outline)
  if (pathLength(corners) < 3) return null
  return {
    vertices: [...corners.points],
    isOnFloor: Array(pathLength(corners)).fill(true),
    triangles: cutIntoTriangles(corners.points),
  }
}

/** The ground inside a closed outline as flat triangles between its corners: no question to the map, for a preview. */
export const flatFill = (outline: Path): Fill | undefined => {
  const mesh = meshOf(outline)
  return mesh ? toFill(mesh) : undefined
}

/**
 * The ground inside a closed outline that lies on the floor. The triangles are split until their corners are about a
 * step of stairs apart or the limit of a fill is reached, and every new corner is put on the floor under it.
 */
export const areaFill = (map: MapQuery, outline: Path): Fill | undefined => {
  const mesh = meshOf(outline)
  if (!mesh) return undefined
  const corners = mesh.vertices.length / 3
  let hasRoom = true
  while (hasRoom && longestSide(mesh) > FILL_STEP * 1.5) hasRoom = split(mesh)

  for (let at = corners; at < mesh.vertices.length / 3; at++) {
    const floor = map.floorNear(
      mesh.vertices[at * 3],
      mesh.vertices[at * 3 + 1],
      mesh.vertices[at * 3 + 2],
      FLOOR_REACH
    )
    mesh.isOnFloor[at] = floor !== null
    if (floor) mesh.vertices[at * 3 + 2] = floor.point.z
  }
  return toFill(mesh)
}
