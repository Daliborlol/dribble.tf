import {
  breakAt,
  distance3,
  emptyPath,
  MAX_STROKE_POINTS,
  pathLength,
  pushPoint,
  simplifyPath,
  toGeometry,
  type Path,
  type StrokeGeometry,
} from './path.ts'
import type { MapQuery, Vec3 } from './query.ts'

//
// ─── TRACE ──────────────────────────────────────────────────────────────────────
//
// The way a player really took, from the demo. Where he walked the ink lies on the ground; where
// he flew, jumped or fell it hangs in the air as he did. Those are pieces of their own, because a
// stroke either has normals or has none. A respawn or a teleporter leaves a gap.
//

export type TraceSource = {
  /** The player's feet at a whole tick. False while he is not in the game: dead, or not there. */
  positionAt(tick: number, into: Vec3): boolean
  /** From this tick to the next he does not walk: a respawn, a teleporter or a jump in the recording. */
  jumpsAfter(tick: number): boolean
}

/** One stroke of a trace. The last one is an arrow that points where he went, the others are plain lines. */
export type TracePiece = StrokeGeometry & {
  shape: 'pen' | 'arrow'
  /** Hangs in the air and has no normals. */
  inAir: boolean
}

/** Feet this near a floor stand on it: a step of stairs, a slope or the dip of a landing. */
const GROUND_REACH = 24
/** Leaving the ground for less than this many ticks is a bump, not a jump. */
const MIN_AIR_TICKS = 8
/** A trace is this exact, in units, before it has to fit into the limit. */
const TOLERANCE = 2

type Sample = Vec3 & { nx: number; ny: number; nz: number; inAir: boolean; isAfterGap: boolean }

/**
 * The way of a player from one tick to another as strokes, in the units of `map` and `source`. Empty when he was not in
 * the game or did not move.
 */
export const buildTrace = (map: MapQuery, source: TraceSource, fromTick: number, toTick: number): TracePiece[] => {
  const samples: Sample[] = []
  const at = { x: 0, y: 0, z: 0 }
  let wasThere = false
  for (let tick = Math.max(0, Math.floor(fromTick)); tick <= toTick; tick++) {
    const isThere = source.positionAt(tick, at)
    if (isThere) {
      const last = samples[samples.length - 1]
      const isAfterGap = !wasThere || source.jumpsAfter(tick - 1)
      if (last && !isAfterGap && Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) < 0.5) {
        wasThere = true
        continue
      }
      const floor = map.floorNear(at.x, at.y, at.z, GROUND_REACH)
      samples.push({
        ...at,
        nx: floor ? floor.normal.x : 0,
        ny: floor ? floor.normal.y : 0,
        nz: floor ? floor.normal.z : 1,
        inAir: !floor,
        isAfterGap: isAfterGap && samples.length > 0,
      })
    }
    wasThere = isThere
  }

  // A few ticks off the ground are part of the walk
  for (let start = 0; start < samples.length; ) {
    let end = start + 1
    while (end < samples.length && samples[end].inAir === samples[start].inAir && !samples[end].isAfterGap) end++
    if (samples[start].inAir && end - start < MIN_AIR_TICKS) for (let i = start; i < end; i++) samples[i].inAir = false
    start = end
  }

  const paths: { path: Path; inAir: boolean }[] = []
  const add = (path: Path, sample: Sample) =>
    pushPoint(path, sample.x, sample.y, sample.z, sample.nx, sample.ny, sample.nz)
  let current: { path: Path; inAir: boolean } | null = null
  samples.forEach((sample, i) => {
    const previous = samples[i - 1]
    if (!current || current.inAir !== sample.inAir) {
      const isJoined = current !== null && !sample.isAfterGap
      // A flight begins at the last step on the ground and ends at the first one after it
      if (isJoined && !sample.inAir) add(current!.path, sample)
      current = { path: emptyPath(), inAir: sample.inAir }
      paths.push(current)
      if (isJoined && sample.inAir) add(current.path, previous)
    } else if (sample.isAfterGap) breakAt(current.path, pathLength(current.path))
    add(current.path, sample)
  })

  for (let scale = 1; ; scale *= 2) {
    const pieces = paths
      .map(({ path, inAir }) => ({ path: simplifyPath(path, () => TOLERANCE * scale), inAir }))
      .filter(({ path }) => {
        const count = pathLength(path)
        return count >= 2 && (count > 2 || distance3(path.points, 0, 1) >= 4)
      })
    const total = pieces.reduce((sum, { path }) => sum + pathLength(path), 0)
    if (total > MAX_STROKE_POINTS && scale < 1024) continue
    return pieces.map(({ path, inAir }, i) => ({
      ...toGeometry(path, { inAir }),
      shape: i === pieces.length - 1 ? 'arrow' : 'pen',
      inAir,
    }))
  }
}
