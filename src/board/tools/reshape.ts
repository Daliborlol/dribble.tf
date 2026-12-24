import type { StrokeElement } from '../../live/shared/board.ts'

import { arcTop, buildArc } from '../stroke/arc.ts'
import { emptyPath, INK_LIFT, pushPoint, simplifyPath, toGeometry, type StrokeGeometry } from '../stroke/path.ts'
import { FLOOR_REACH, type MapQuery, type Vec3 } from '../stroke/query.ts'
import { refloor, type Refloor } from '../stroke/refloor.ts'
import { buildSightline, EYE_HEIGHT } from '../stroke/sightline.ts'

//
// ─── CHANGING A DRAWING THAT IS THERE ───────────────────────────────────────────
//
// What the handles and the buttons for a selected drawing do to its points. In the units of the
// MapQuery, which are the board's.
//

export type Handle = 'start' | 'end' | 'top'

type Stroke = Pick<StrokeElement, 'shape' | 'points' | 'normals' | 'breaks' | 'fill'>

const pointAt = (points: number[], at: number): Vec3 => ({
  x: points[at * 3],
  y: points[at * 3 + 1],
  z: points[at * 3 + 2],
})

/** The two ends of a sightline, whether it is in one piece or blocked in the middle. */
const sightEnds = ({ points, breaks }: Stroke) => ({
  from: pointAt(points, 0),
  to: pointAt(points, breaks?.length ? 3 : points.length / 3 - 1),
})

const highestPoint = (points: number[]) => {
  let highest = 0
  for (let i = 1; i < points.length / 3; i++) if (points[i * 3 + 2] > points[highest * 3 + 2]) highest = i
  return highest
}

/** What can be taken hold of at a drawing, and where that is. */
export const handlesOf = (stroke: Stroke): { handle: Handle; point: Vec3 }[] => {
  const { shape, points, breaks, normals } = stroke
  const count = points.length / 3
  if (count < 2) return []
  if (shape === 'line') {
    const { from, to } = sightEnds(stroke)
    return [
      { handle: 'start', point: from },
      { handle: 'end', point: to },
    ]
  }
  // The arrow of a trace is what really happened, and its flight has no floor to follow
  const isArrow = shape === 'arrow' && !!normals && !breaks?.length
  if (!isArrow && shape !== 'arc') return []
  const ends: { handle: Handle; point: Vec3 }[] = [
    { handle: 'start', point: pointAt(points, 0) },
    { handle: 'end', point: pointAt(points, count - 1) },
  ]
  return isArrow ? ends : [...ends, { handle: 'top', point: pointAt(points, highestPoint(points)) }]
}

/** Points of a changed arrow are no further apart than this, so that it follows ramps and steps again. */
const STEP = 16
const MAX_POINTS = 800
/** While it is being dragged: each point costs a look at the map. */
const MAX_PREVIEW_POINTS = 96

/**
 * An arrow with one end somewhere else. Every point goes along by as much as it is near that end, so the way keeps its
 * bends, and finds the floor again from the end that stays.
 */
export const stretchArrow = (
  map: MapQuery,
  { points }: Pick<StrokeGeometry, 'points'>,
  handle: Handle,
  to: Vec3,
  isPreview = false
): StrokeGeometry => {
  const count = points.length / 3
  // From the end that stays to the one that moves
  const order = [...Array(count).keys()]
  if (handle === 'start') order.reverse()
  const ink = order.map(at => pointAt(points, at))
  let length = 0
  for (let i = 1; i < count; i++) length += Math.hypot(ink[i].x - ink[i - 1].x, ink[i].y - ink[i - 1].y)
  const last = ink[count - 1]
  const [dx, dy] = [to.x - last.x, to.y - last.y]
  const step = Math.max(STEP, (length + Math.hypot(dx, dy)) / (isPreview ? MAX_PREVIEW_POINTS : MAX_POINTS))

  const way: { x: number; y: number; z: number; nx: number; ny: number; nz: number }[] = []
  let height = ink[0].z - INK_LIFT
  let along = 0
  const place = (x: number, y: number, rise: number) => {
    const floor = map.floorNear(x, y, height + rise, FLOOR_REACH) ?? (rise < 0 ? map.floorBelow(x, y, height) : null)
    height = floor ? floor.point.z : height + rise
    const { x: nx, y: ny, z: nz } = floor?.normal ?? { x: 0, y: 0, z: 1 }
    way.push({ x, y, z: height, nx, ny, nz })
  }
  place(ink[0].x, ink[0].y, 0)
  for (let i = 1; i < count; i++) {
    const [a, b] = [ink[i - 1], ink[i]]
    const flat = Math.hypot(b.x - a.x, b.y - a.y)
    // As many as the piece needs after it has moved
    const share = length > 0 ? flat / length : 1 / (count - 1)
    const pieces = Math.max(1, Math.ceil((flat + share * Math.hypot(dx, dy)) / step))
    for (let piece = 1; piece <= pieces; piece++) {
      const t = piece / pieces
      const moved = length > 0 ? (along + flat * t) / length : i / (count - 1)
      place(a.x + (b.x - a.x) * t + dx * moved, a.y + (b.y - a.y) * t + dy * moved, (b.z - a.z) / pieces)
    }
    along += flat
  }

  if (handle === 'start') way.reverse()
  const path = emptyPath()
  for (const { x, y, z, nx, ny, nz } of way) pushPoint(path, x, y, z, nx, ny, nz)
  return toGeometry(simplifyPath(path, () => 1))
}

/** An arc is at least this much higher than its ends. */
const MIN_ARC_RISE = 16

/** An arc between two points whose highest point is at `top`. */
export const arcOver = (from: Vec3, to: Vec3, top: number): StrokeGeometry => {
  const arc = buildArc(from, to)
  const count = arc.points.length / 3
  const climb = to.z - from.z
  const rise = Math.max(top, Math.max(from.z, to.z) + MIN_ARC_RISE) - from.z
  const bend = 2 * rise - climb + 2 * Math.sqrt(rise * (rise - climb))
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1)
    arc.points[i * 3 + 2] = Math.round((from.z + climb * t + bend * t * (1 - t)) * 10) / 10
  }
  return arc
}

/** An arc with one end somewhere else. What it was higher or lower than usual, it still is. */
export const moveArcEnd = ({ points }: Pick<StrokeGeometry, 'points'>, handle: Handle, to: Vec3): StrokeGeometry => {
  const from = pointAt(points, 0)
  const end = pointAt(points, points.length / 3 - 1)
  const extra = points[highestPoint(points) * 3 + 2] - arcTop(from, end)
  const [a, b] = handle === 'start' ? [to, end] : [from, to]
  return arcOver(a, b, arcTop(a, b) + extra)
}

export const setArcTop = ({ points }: Pick<StrokeGeometry, 'points'>, top: number): StrokeGeometry =>
  arcOver(pointAt(points, 0), pointAt(points, points.length / 3 - 1), top)

export const moveSightEnd = (map: MapQuery, stroke: Stroke, handle: Handle, to: Vec3): StrokeGeometry => {
  const ends = sightEnds(stroke)
  const { blockedAt: _, ...line } =
    handle === 'start' ? buildSightline(map, to, ends.to) : buildSightline(map, ends.from, to)
  return line
}

const isSame = (a: StrokeGeometry, b: Stroke) => a.points.every((value, i) => value === b.points[i])

/** What is higher than this above a floor is no storey of the same building, but a ledge under the sky. */
const MAX_STOREY = 512

/** The height of the next floor below or above a height at x, y. */
const nextFloor = (map: MapQuery, { x, y, z }: Vec3, how: 'drop' | 'raise') => {
  if (how === 'drop') return map.floorBelow(x, y, z - FLOOR_REACH)?.point.z
  const above = map.floorAbove(x, y, z + FLOOR_REACH)?.point.z
  return above !== undefined && above - z <= MAX_STOREY ? above : undefined
}

/** A spot on the next floor below or above, or null when there is none. */
export const restackPoint = (map: MapQuery, point: Vec3, how: 'drop' | 'raise'): Vec3 | null => {
  const z = nextFloor(map, point, how)
  return z === undefined ? null : { ...point, z: z + INK_LIFT }
}

/** A stroke moved over the ground, or put on the next floor below or above. Null when it cannot go there. */
export const moveStroke = (map: MapQuery, stroke: Stroke, how: Refloor): StrokeGeometry | null => {
  if (stroke.normals) {
    const moved = refloor(map, stroke, how)
    if (!moved || isSame(moved, stroke)) return null
    if (how === 'raise' && moved.points[2] - stroke.points[2] > MAX_STOREY) return null
    return moved
  }

  if (stroke.shape === 'line') {
    const { from, to } = sightEnds(stroke)
    const move = (end: Vec3): Vec3 | null => {
      if (typeof how === 'object') return { x: end.x + how.dx, y: end.y + how.dy, z: end.z }
      const z = nextFloor(map, { ...end, z: end.z - EYE_HEIGHT }, how)
      return z === undefined ? null : { ...end, z: z + EYE_HEIGHT }
    }
    const [a, b] = [move(from), move(to)]
    if (!a && !b) return null
    const { blockedAt: _, ...line } = buildSightline(map, a ?? from, b ?? to)
    return line
  }

  if (stroke.shape === 'arc' && typeof how !== 'object') {
    const [start, end] = handlesOf(stroke).map(({ point }) => point)
    const [a, b] = [nextFloor(map, start, how), nextFloor(map, end, how)]
    if (a === undefined && b === undefined) return null
    const from = { ...start, z: a ?? start.z }
    const to = { ...end, z: b ?? end.z }
    return arcOver(from, to, arcTop(from, to))
  }
  return refloor(map, stroke, how)
}

/** Cheap enough for every frame of a long drawing: all of it goes the same way, and the release puts it on the floor. */
export const shiftStroke = (stroke: Stroke, dx: number, dy: number, dz: number): StrokeGeometry => {
  const by = [dx, dy, dz]
  const shift = (values: number[]) => values.map((value, i) => value + by[i % 3])
  const { points, normals, breaks, fill } = stroke
  return {
    points: shift(points),
    ...(normals ? { normals } : {}),
    ...(breaks ? { breaks } : {}),
    ...(fill ? { fill: { vertices: shift(fill.vertices), triangles: fill.triangles } } : {}),
  }
}

export const isLongStroke = ({ points, fill }: Stroke) =>
  points.length / 3 + (fill ? fill.vertices.length / 3 : 0) > MAX_PREVIEW_POINTS
