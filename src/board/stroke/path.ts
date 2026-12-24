import { BOARD_LIMITS, packNormal, type StrokeElement } from '../../live/shared/board.ts'

//
// ─── PATHS ──────────────────────────────────────────────────────────────────────
//
// A stroke while the rules work on it: points on the surface with the normal there, as plain
// numbers. What goes on the board is made of it at the end, see toGeometry.
//

/** What a tool puts into a stroke element, in the units of the MapQuery it was made with. */
export type StrokeGeometry = Pick<StrokeElement, 'points' | 'normals' | 'breaks' | 'fill'>

/** Ink lies this far off its surface, along the normal, so that the surface does not swallow it. Never scaled. */
export const INK_LIFT = 2
/** The most points a finished stroke keeps, under the limit of the board. */
export const MAX_STROKE_POINTS = 1200

export type Path = {
  /** x, y, z of every point, on the surface. */
  points: number[]
  /** The normal at every point, x, y, z. A point in the air has the normal 0, 0, 0. */
  normals: number[]
  /** Indexes of the points where a further piece starts, ascending. */
  breaks: number[]
}

export const emptyPath = (): Path => ({ points: [], normals: [], breaks: [] })

export const pathLength = ({ points }: Path) => points.length / 3

export const pushPoint = (path: Path, x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
  path.points.push(x, y, z)
  path.normals.push(nx, ny, nz)
}

export const setPoint = (
  path: Path,
  at: number,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number
) => {
  const { points, normals } = path
  points[at * 3] = x
  points[at * 3 + 1] = y
  points[at * 3 + 2] = z
  normals[at * 3] = nx
  normals[at * 3 + 1] = ny
  normals[at * 3 + 2] = nz
}

/** A further piece starts at this point. Nothing happens for the first point, or twice at one. */
export const breakAt = (path: Path, at: number) => {
  const { breaks } = path
  if (at <= 0 || breaks.includes(at)) return
  breaks.push(at)
  breaks.sort((a, b) => a - b)
}

export const distance3 = (points: ArrayLike<number>, a: number, b: number) =>
  Math.hypot(
    points[b * 3] - points[a * 3],
    points[b * 3 + 1] - points[a * 3 + 1],
    points[b * 3 + 2] - points[a * 3 + 2]
  )

/** How far point `at` is from the straight line between two others, in 3D. */
const offLine = (points: ArrayLike<number>, at: number, from: number, to: number) => {
  const ax = points[from * 3]
  const ay = points[from * 3 + 1]
  const az = points[from * 3 + 2]
  const dx = points[to * 3] - ax
  const dy = points[to * 3 + 1] - ay
  const dz = points[to * 3 + 2] - az
  const px = points[at * 3] - ax
  const py = points[at * 3 + 1] - ay
  const pz = points[at * 3 + 2] - az
  const lengthSq = dx * dx + dy * dy + dz * dz
  const along = lengthSq > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / lengthSq)) : 0
  return Math.hypot(px - dx * along, py - dy * along, pz - dz * along)
}

/**
 * The points to keep of one piece (Ramer, Douglas and Peucker): no dropped point is further from the kept line than
 * the tolerance at that point, times `scale`. Returns their indexes, ascending, both ends among them.
 */
const keepOfPiece = (
  points: ArrayLike<number>,
  from: number,
  to: number,
  tolerance: (at: number) => number,
  scale: number
) => {
  const keep = [from]
  const ranges: [number, number][] = [[from, to]]
  const kept = new Set<number>([from, to])
  while (ranges.length > 0) {
    const [a, b] = ranges.pop()!
    let worst = -1
    let worstBy = 0
    for (let i = a + 1; i < b; i++) {
      const by = offLine(points, i, a, b) / (tolerance(i) * scale)
      if (by > worstBy) {
        worstBy = by
        worst = i
      }
    }
    if (worst < 0 || worstBy <= 1) continue
    kept.add(worst)
    ranges.push([a, worst], [worst, b])
  }
  for (let i = from + 1; i <= to; i++) if (kept.has(i)) keep.push(i)
  return keep
}

/**
 * The points to keep so that the path looks the same with fewer: each piece on its own, coarser and coarser until at
 * most `maxPoints` are left. `tolerance` says how far off a point may end up, in units. Only the points before `upTo`
 * are thinned out; the rest are all kept. Returns indexes, ascending; the ends of every piece are among them.
 */
export const keptIndexes = (
  path: Path,
  tolerance: (at: number) => number,
  maxPoints = MAX_STROKE_POINTS,
  upTo = pathLength(path)
): number[] => {
  const count = pathLength(path)
  const starts = [0, ...path.breaks.filter(at => at < upTo), upTo]
  for (let scale = 1; ; scale *= 2) {
    const kept: number[] = []
    for (let i = 0; i + 1 < starts.length; i++) {
      if (starts[i + 1] > starts[i])
        kept.push(...keepOfPiece(path.points, starts[i], starts[i + 1] - 1, tolerance, scale))
    }
    if (kept.length + count - upTo > maxPoints && scale < 1e6) continue
    for (let at = upTo; at < count; at++) kept.push(at)
    return kept
  }
}

/** The path made of some of its points. A break stays where its point is kept. */
export const takePoints = (path: Path, kept: number[]): Path => {
  const result = emptyPath()
  const breaks = new Set(path.breaks)
  for (const at of kept) {
    if (breaks.has(at)) breakAt(result, pathLength(result))
    result.points.push(path.points[at * 3], path.points[at * 3 + 1], path.points[at * 3 + 2])
    result.normals.push(path.normals[at * 3], path.normals[at * 3 + 1], path.normals[at * 3 + 2])
  }
  return result
}

export const simplifyPath = (path: Path, tolerance: (at: number) => number, maxPoints = MAX_STROKE_POINTS): Path =>
  pathLength(path) <= 2 ? path : takePoints(path, keptIndexes(path, tolerance, maxPoints))

const round1 = (value: number) => Math.round(value * 10) / 10

/**
 * A path as it goes on the board: lifted off its surface, with packed normals, within the limits. Points beyond the
 * limit are left out, which simplifyPath never lets happen. A path through the air has no normals at all.
 */
export const toGeometry = (path: Path, { inAir = false }: { inAir?: boolean } = {}): StrokeGeometry => {
  const count = Math.min(pathLength(path), BOARD_LIMITS.points)
  const points: number[] = []
  const normals: number[] = []
  for (let i = 0; i < count; i++) {
    const nx = path.normals[i * 3]
    const ny = path.normals[i * 3 + 1]
    const nz = path.normals[i * 3 + 2]
    const lift = inAir ? 0 : INK_LIFT
    points.push(
      round1(path.points[i * 3] + nx * lift),
      round1(path.points[i * 3 + 1] + ny * lift),
      round1(path.points[i * 3 + 2] + nz * lift)
    )
    if (!inAir) normals.push(packNormal(nx, ny, nz))
  }
  const breaks = path.breaks.filter(at => at > 0 && at < count)
  return {
    points,
    ...(inAir ? {} : { normals }),
    ...(breaks.length > 0 ? { breaks } : {}),
  }
}
