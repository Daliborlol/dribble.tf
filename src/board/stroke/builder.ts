import * as THREE from 'three'

import type { MapHit } from './mapIndex.ts'
import {
  breakAt,
  distance3,
  emptyPath,
  keptIndexes,
  pathLength,
  pushPoint,
  setPoint,
  simplifyPath,
  takePoints,
  toGeometry,
  type Path,
  type StrokeGeometry,
} from './path.ts'
import { FLOOR_REACH, meetLevel, type MapQuery, type Vec3 } from './query.ts'
import { areaFill, closePath, flatFill } from './shapes.ts'
import { smoothPath } from './smooth.ts'

//
// ─── A STROKE BEING DRAWN ───────────────────────────────────────────────────────
//
// Turns the way of the pointer into ink on the map, by the two rules of specs/live-sessions.md:
//
// - floor: the ink is where the ray under the pointer meets the level of the floor it is on, and
//   that level follows the floor from sample to sample, up ramps, through doors and under roofs.
// - surface: the ink is on whatever is seen under the pointer, and edges are bridged on level.
//
// What has been drawn stays as it is. Only the ink of the last 24 px may still move, when a held
// level turns out to be a drop or a new surface. The preview is what a release would keep.
//
// A camera that moves takes the map along under the pointer, which is the same as a pointer that
// goes over the map: the ink goes on from where it ended to where the pointer is now, by the same
// rules. Pixels of the pointer's way are those it passed over in the picture of the moment.
//

/** The line tools that are drawn by dragging along the way. An area is an outline that closes on release. */
export type DragShape = 'pen' | 'arrow' | 'area'
export type DepthRule = 'floor' | 'surface'

/** The pointer's way is cut into steps of this many pixels. */
export const SAMPLE_PX = 4
/** A held level becomes a drop, and a new surface the one drawn on, after both of these. */
export const HOLD_PX = 24
export const HOLD_UNITS = 48
/** Holding still for this long makes a stroke straight. */
export const STILL_MS = 400

/** Below 15 degrees from level a ray meets the floor's level too far away to mean anything. */
const SIN_LEVEL = Math.sin(THREE.MathUtils.degToRad(15))
const SIN_BRIDGE = Math.sin(THREE.MathUtils.degToRad(5))
/** A bridge on level ends this far from the surface it left. */
const BRIDGE_REACH = 1024
/** How much of the way to the pointer the pen's tip goes with each event. Arrows are smoothed a little more. */
const FOLLOW = { pen: 0.575, arrow: 0.405, area: 0.575 }
const STILL_PX = 3
/** A press this low on a wall means the floor in front of it, for the pen too. */
const FOOT_HEIGHT = 32
/** How far in front of a wall its foot is looked for, in units. */
const FOOT_STEPS = [8, 32, 96, 256]
const SNAP_STEP = THREE.MathUtils.degToRad(15)
/** An arrow that leaves its straight line by less than this share of its length is drawn straight. */
const NEARLY_STRAIGHT = 0.08
/** And by no more than this many pixels, however long it is. */
const STRAIGHT_PX = 5
/** Points of a straight stroke on a floor are this far apart, so that it follows ramps and steps. */
const STRAIGHT_STEP = 16
const MAX_STRAIGHT_POINTS = 256
/** The stroke in progress is thinned out when it gets this long, down to about half. */
const COMPACT_AT = 1400
/** How far off a finished stroke may be with fewer points, in pixels. With more its bends are corners from close up. */
const FINISH_PX = 0.2
const MAX_SAMPLES_PER_MOVE = 512

/** Where ink would begin under a position on the screen, and by which rule. */
export type InkStart = {
  point: THREE.Vector3
  normal: THREE.Vector3
  depth: DepthRule
}

const _ray = new THREE.Ray()
const _point = new THREE.Vector3()
const _middle = new THREE.Ray()
const _across = new THREE.Ray()
const _down = new THREE.Ray()
const _lengths = new THREE.Vector3()
const _matrix = new THREE.Matrix3()
const _place = { x: 0, y: 0 }

/**
 * Where a stroke would begin: the first surface that is seen. By the floor rule a floor takes the ink; on a wall the
 * pen draws on the wall, and the other shapes go to the floor at its foot. Null where there is nothing to draw on.
 * Also the place of the ring that shows it before the press.
 */
export const inkStart = (
  map: MapQuery,
  x: number,
  y: number,
  shape: DragShape | 'circle',
  depth: DepthRule
): InkStart | null => {
  if (!map.ray(x, y, _ray)) return null
  return startOnRay(map, _ray, shape, depth)
}

const startOnRay = (map: MapQuery, ray: THREE.Ray, shape: DragShape | 'circle', depth: DepthRule): InkStart | null => {
  const hit = map.hit(ray)
  if (!hit) return null
  if (depth === 'surface' || hit.isFloor) return { point: hit.point, normal: hit.normal, depth }

  // A little way out of the wall, or the floor found would be the one behind it. Further out where a cliff leans.
  const out = Math.hypot(hit.normal.x, hit.normal.y)
  let foot: MapHit | null = null
  for (const away of out > 1e-3 ? FOOT_STEPS : [0]) {
    foot = map.floorBelow(
      hit.point.x + (hit.normal.x / out || 0) * away,
      hit.point.y + (hit.normal.y / out || 0) * away,
      hit.point.z
    )
    if (foot) break
  }
  // The riser of a step, a kerb or the very foot of a wall is where someone points who means the floor
  const isAtFoot = foot !== null && hit.point.z - foot.point.z <= FOOT_HEIGHT
  if (shape === 'pen' && !isAtFoot) return { point: hit.point, normal: hit.normal, depth: 'surface' }
  return foot && { point: foot.point, normal: foot.normal, depth: 'floor' }
}

/**
 * One point by the floor rule, without a stroke: where the ray under the pointer meets the floor near a height. For the
 * radius of a circle. Null when the ray does not come down to that level.
 */
export const floorPointAt = (map: MapQuery, x: number, y: number, height: number): THREE.Vector3 | null => {
  if (!map.ray(x, y, _ray)) return null
  if (Math.abs(_ray.direction.z) < SIN_LEVEL || !meetLevel(_ray, height, _point)) {
    const hit = map.hit(_ray)
    return hit?.isFloor ? hit.point : null
  }
  const floor = settleOnFloor(map, _ray, height, _point)
  return _point.clone().setZ(floor ? floor.point.z : height)
}

/**
 * Follows the floor from a level: the ray meets the level, the floor there sets a new level, and so on until both
 * agree. `at` is the meeting point on entry and on return. Null when no floor is near where it began.
 */
const settleOnFloor = (map: MapQuery, ray: THREE.Ray, height: number, at: THREE.Vector3): MapHit | null => {
  let found: MapHit | null = null
  let level = height
  for (let i = 0; i < 4; i++) {
    const floor = map.floorNear(at.x, at.y, level, FLOOR_REACH)
    if (!floor) break
    found = floor
    if (Math.abs(floor.point.z - level) < 0.5) break
    level = floor.point.z
    if (!meetLevel(ray, level, at)) break
  }
  return found
}

/** The rays of a view are read at 0 and at this many pixels, both ways. */
const CORNER = 1024

/**
 * Where points of the map are in the picture. A MapQuery only knows the way from the screen to the map, so this is
 * worked out from four of its rays: before they are made one unit long, the directions under the pixels of a view are
 * A + xB + yC.
 */
class Sight {
  private readonly eye = new THREE.Vector3()
  private readonly first = new THREE.Vector3()
  private readonly last = new THREE.Vector3()
  private readonly toScreen = new THREE.Matrix3()
  private isKnown = false

  /** Takes the view as it is now. True when it is another one than at the last call. */
  read(map: MapQuery): boolean {
    const { eye, first, last } = this
    if (!map.ray(0, 0, _ray) || !map.ray(CORNER, CORNER, _middle)) return false
    const wasKnown = this.isKnown
    if (wasKnown && eye.equals(_ray.origin) && first.equals(_ray.direction) && last.equals(_middle.direction)) {
      return false
    }
    eye.copy(_ray.origin)
    first.copy(_ray.direction)
    last.copy(_middle.direction)
    map.ray(CORNER, 0, _across)
    map.ray(0, CORNER, _down)
    const { direction: across } = _across
    const { direction: down } = _down

    // The fourth corner's direction is the sum of its neighbours' less the first one's: that gives their lengths
    _matrix.set(across.x, down.x, -last.x, across.y, down.y, -last.y, across.z, down.z, -last.z)
    this.isKnown = Math.abs(_matrix.determinant()) > 1e-12
    if (!this.isKnown) return wasKnown
    _lengths.copy(first).applyMatrix3(_matrix.invert())
    across.multiplyScalar(_lengths.x).sub(first).divideScalar(CORNER)
    down.multiplyScalar(_lengths.y).sub(first).divideScalar(CORNER)
    this.toScreen.set(first.x, across.x, down.x, first.y, across.y, down.y, first.z, across.z, down.z).invert()
    return wasKnown
  }

  /** The place of a point on the screen, in pixels. False for what is behind the camera. */
  place(point: Vec3, into: { x: number; y: number }): boolean {
    if (!this.isKnown) return false
    const { eye } = this
    _lengths.set(point.x - eye.x, point.y - eye.y, point.z - eye.z).applyMatrix3(this.toScreen)
    if (!(_lengths.x > 1e-3)) return false
    into.x = _lengths.y / _lengths.x
    into.y = _lengths.z / _lengths.x
    return true
  }
}

export type StrokePreview = StrokeGeometry & {
  normals: number[]
  breaks: number[]
  isStraight: boolean
}

export class StrokeBuilder {
  readonly shape: DragShape
  /** The rule in use now: a pen that began on a wall draws by the surface rule whatever was asked for. */
  depth: DepthRule
  /** Goes up whenever the preview would differ. */
  version = 0

  private map: MapQuery
  private path: Path = emptyPath()
  /** For every point: where on the screen it was drawn, the units a pixel covered there and the way up to it. */
  private screen: number[] = []
  private scale: number[] = []
  private travel: number[] = []
  private way = 0

  private tipX = 0
  private tipY = 0
  private lastX = 0
  private lastY = 0
  private restX = 0
  private restY = 0
  private restSince = 0
  /** The view of the last sample, and where on the map the pointer was in it: on the ink, or on what was seen. */
  private sight = new Sight()
  private spot = new THREE.Vector3()

  /** The level of the floor the ink is on. */
  private height = 0
  /** Since which point no floor has been under the ink, and how far that has gone. */
  private held: { from: number; px: number; units: number; last: THREE.Vector3 } | null = null
  /** The last point that lies on a surface, by the surface rule. */
  private onSurface = -1
  private bridge: {
    height: number
    anchor: number
    /** The first point of the surface that may take over, or -1. */
    candidate: number
    px: number
    units: number
    last: THREE.Vector3
    lastX: number
    lastY: number
  } | null = null
  /** What was seen under the points of a bridge, to move them there. */
  private seen = new Map<number, MapHit>()
  /** The rule has just changed: the next point begins a piece of its own. */
  private isFresh = false

  private isShift = false
  private isStill = false
  private straightKey = ''
  private straightPath: Path | null = null

  constructor(map: MapQuery, shape: DragShape, depth: DepthRule) {
    this.map = map
    this.shape = shape
    this.depth = depth
  }

  /** The press. False when there is nothing to draw on under the pointer. */
  begin(x: number, y: number, time: number): boolean {
    if (!this.map.ray(x, y, _ray)) return false
    const start = startOnRay(this.map, _ray, this.shape, this.depth)
    if (!start) return false
    this.depth = start.depth
    this.height = start.point.z
    this.tipX = this.lastX = this.restX = x
    this.tipY = this.lastY = this.restY = y
    this.restSince = time
    this.sight.read(this.map)
    this.push(start.point, start.normal, x, y)
    if (this.depth === 'surface') this.onSurface = 0
    return true
  }

  /** The pointer has moved, or the view has under a pointer that is still here. */
  move(x: number, y: number, time: number) {
    if (this.sight.read(this.map)) {
      this.slide()
      // Nor is that a pointer at rest
      this.restSince = time
    }
    if (Math.hypot(x - this.restX, y - this.restY) > STILL_PX) {
      this.restX = x
      this.restY = y
      this.restSince = time
    }
    const follow = FOLLOW[this.shape]
    this.tipX += (x - this.tipX) * follow
    this.tipY += (y - this.tipY) * follow
    this.advance(this.tipX, this.tipY, false)
  }

  /**
   * The pointer has come here in the grip of the camera, together with the map under it: it has passed over nothing
   * on the way. The ink goes on from where it ended.
   */
  carry(x: number, y: number, time: number) {
    this.tipX = this.restX = x
    this.tipY = this.restY = y
    this.restSince = time
    this.move(x, y, time)
  }

  /** Once a frame while the button is down: the pointer that rests makes the stroke straight. */
  tick(time: number) {
    if (this.isStill || this.shape === 'area') return
    if (time - this.restSince >= STILL_MS && this.way >= HOLD_PX) {
      this.isStill = true
      this.version++
    }
  }

  /** Shift is down: straight, in steps of 15 degrees on the ground. */
  setShift(isDown: boolean) {
    if (this.isShift === isDown) return
    this.isShift = isDown
    this.version++
  }

  /** Changes the rule in the middle of the stroke. The next piece begins at what is seen under the pointer. */
  setDepth(depth: DepthRule) {
    if (depth === this.depth) return
    this.depth = depth
    this.held = null
    this.bridge = null
    this.seen.clear()
    this.onSurface = -1
    this.isFresh = true
  }

  /** How many pixels the stroke has gone on the screen: what tells a click from a drag. */
  get pixels(): number {
    return this.way
  }

  /** What a release would put on the board now, before it is thinned out. The arrays are new ones. */
  preview(): StrokePreview {
    const path = this.shown()
    const isStraight = path !== this.path
    const outline = this.shape === 'area' ? closePath(path) : null
    const geometry: StrokeGeometry = outline ? { ...toGeometry(outline), fill: flatFill(outline) } : toGeometry(path)
    return { ...geometry, normals: geometry.normals ?? [], breaks: geometry.breaks ?? [], isStraight }
  }

  /**
   * The release: the stroke comes up to the pointer and is thinned out. Null for one too short to be a drawing, which
   * the tool takes for a click.
   */
  finish(x: number, y: number): StrokeGeometry | null {
    if (this.sight.read(this.map)) this.slide()
    this.tipX = x
    this.tipY = y
    this.advance(x, y, true)

    const shown = this.shown()
    const count = pathLength(shown)
    if (count < 2 || distance3(shown.points, 0, count - 1) + this.way < 1) return null
    const { scale, travel } = this
    const path =
      shown === this.path
        ? simplifyPath(smoothPath(this.map, shown, travel, scale), at => Math.max(0.5, FINISH_PX * scale[at]))
        : simplifyPath(shown, () => Math.max(1, 0.75 * scale[scale.length - 1]))
    if (this.shape !== 'area') return toGeometry(path)

    const outline = closePath(path)
    if (pathLength(outline) < 4) return null
    return { ...toGeometry(outline), fill: areaFill(this.map, outline) }
  }

  //
  // ─── THE WAY OF THE POINTER ─────────────────────────────────────────────────────
  //

  /**
   * The view is another one. What was under the pointer at the last sample is somewhere else in the picture now, and
   * from there the pointer's way goes on. The places kept for the surface rule are of this picture too.
   */
  private slide() {
    const { sight, bridge, screen } = this
    if (sight.place(this.spot, _place)) {
      this.lastX = _place.x
      this.lastY = _place.y
    }
    const on = this.onSurface
    if (on >= 0 && sight.place(this.pointAt(on, _from), _place)) {
      screen[on * 2] = _place.x
      screen[on * 2 + 1] = _place.y
    }
    if (bridge && bridge.candidate >= 0 && sight.place(bridge.last, _place)) {
      bridge.lastX = _place.x
      bridge.lastY = _place.y
    }
  }

  private advance(toX: number, toY: number, isEnd: boolean) {
    let left = Math.hypot(toX - this.lastX, toY - this.lastY)
    // A pointer that jumps across the screen is not worth a thousand rays
    const step = Math.max(SAMPLE_PX, left / MAX_SAMPLES_PER_MOVE)
    while (left >= step) {
      this.lastX += ((toX - this.lastX) / left) * step
      this.lastY += ((toY - this.lastY) / left) * step
      left -= step
      this.sample(this.lastX, this.lastY, step)
    }
    if (isEnd && left > 0.5) {
      this.lastX = toX
      this.lastY = toY
      this.sample(toX, toY, left)
    }
    if (pathLength(this.path) > COMPACT_AT) this.compact()
  }

  private sample(x: number, y: number, stepPx: number) {
    this.way += stepPx
    if (!this.map.ray(x, y, _ray)) return
    if (this.depth === 'floor') this.floorSample(_ray, x, y, stepPx)
    else this.surfaceSample(_ray, x, y, stepPx)
  }

  private push(point: Vec3, normal: Vec3, x: number, y: number): number {
    const at = pathLength(this.path)
    pushPoint(this.path, point.x, point.y, point.z, normal.x, normal.y, normal.z)
    this.screen.push(x, y)
    this.scale.push(this.map.unitsPerPixel(point))
    this.travel.push(this.way)
    this.spot.copy(point)
    this.version++
    return at
  }

  private place(at: number, point: Vec3, normal: Vec3) {
    setPoint(this.path, at, point.x, point.y, point.z, normal.x, normal.y, normal.z)
    if (at === pathLength(this.path) - 1) this.spot.copy(point)
    this.version++
  }

  private pointAt(at: number, into: THREE.Vector3) {
    return into.fromArray(this.path.points, at * 3)
  }

  /** The first point from `from` on that is no more than 24 px of the pointer's way behind: what may still change. */
  private firstMovable(from: number) {
    let at = Math.max(from, 0)
    while (at < this.travel.length && this.way - this.travel[at] > HOLD_PX + 0.01) at++
    return at
  }

  /** Pens leave a gap where the ink changes its level. Arrows and outlines stay in one piece. */
  private pieceAt(at: number) {
    if (this.shape === 'pen') breakAt(this.path, at)
  }

  //
  // ─── FLOOR RULE ─────────────────────────────────────────────────────────────────
  //

  private floorSample(ray: THREE.Ray, x: number, y: number, stepPx: number) {
    const { map } = this
    const at = pathLength(this.path)

    if (this.isFresh) {
      const start = startOnRay(map, ray, this.shape === 'pen' ? 'arrow' : this.shape, 'floor')
      if (!start) return
      this.isFresh = false
      this.height = start.point.z
      this.pieceAt(at)
    }

    // Nearly level, the floor's own level is met far behind what the pointer is on
    if (Math.abs(ray.direction.z) < SIN_LEVEL || !meetLevel(ray, this.height, _point)) {
      const hit = map.hit(ray)
      if (hit) this.spot.copy(hit.point)
      if (!hit?.isFloor) return
      this.height = hit.point.z
      this.held = null
      this.push(hit.point, hit.normal, x, y)
      return
    }

    const floor = settleOnFloor(map, ray, this.height, _point)
    if (floor) {
      this.height = floor.point.z
      this.held = null
      _point.z = this.height
      this.push(_point, floor.normal, x, y)
      return
    }

    // No floor here: on at this level, as over a gap, until it has lasted long enough to be a drop
    if (!this.held) this.held = { from: at, px: 0, units: 0, last: _point.clone() }
    else {
      this.held.px += stepPx
      this.held.units += _point.distanceTo(this.held.last)
      this.held.last.copy(_point)
    }
    if (this.held.px < HOLD_PX || this.held.units < HOLD_UNITS) return void this.push(_point, UP, x, y)

    const seen = map.hit(ray)
    if (seen && seen.point.z > this.height) {
      // The ink is behind what is seen, under a roof or in a building: down to the floor under it, unseen
      const below = map.floorBelow(_point.x, _point.y, this.height)
      if (!below) return void this.push(_point, UP, x, y)
      this.drop(below.point.z)
      if (!meetLevel(ray, this.height, _point)) return
      const landing = settleOnFloor(map, ray, this.height, _point)
      if (landing) this.height = _point.z = landing.point.z
      else this.held = { from: pathLength(this.path), px: 0, units: 0, last: _point.clone() }
      this.push(_point, landing ? landing.normal : UP, x, y)
    } else if (seen?.isFloor) {
      // The floor below is under the pointer
      this.drop(seen.point.z)
      this.push(seen.point, seen.normal, x, y)
    } else {
      // The pointer is on the face of the drop, or off the map: the ink waits at the edge
      this.spot.copy(seen ? seen.point : _point)
    }
  }

  /**
   * The ink goes down to a lower floor. What was held in the air within the last 24 px is taken back, so that the
   * upper piece ends at the edge and the lower one begins where the pointer is.
   */
  private drop(height: number) {
    const first = this.firstMovable(this.held!.from)
    this.height = height
    this.held = null
    this.path.points.length = this.path.normals.length = first * 3
    this.path.breaks = this.path.breaks.filter(at => at < first)
    this.screen.length = first * 2
    this.scale.length = this.travel.length = first
    this.version++
    this.pieceAt(first)
  }

  //
  // ─── SURFACE RULE ───────────────────────────────────────────────────────────────
  //

  /**
   * Whether two hits that are far apart lie on one surface: halving the way between them on the screen brings the
   * hits together on a slope or on stairs, and never at an edge.
   */
  private closes(fromX: number, fromY: number, from: THREE.Vector3, toX: number, toY: number, to: THREE.Vector3) {
    const { map } = this
    _a.copy(from)
    _b.copy(to)
    for (let i = 0; i < 6; i++) {
      const x = (fromX + toX) / 2
      const y = (fromY + toY) / 2
      if (!map.ray(x, y, _middle)) return false
      const hit = map.hit(_middle)
      if (!hit) return false
      const before = hit.point.distanceTo(_a)
      const after = hit.point.distanceTo(_b)
      if (Math.max(before, after) <= FLOOR_REACH) return true
      if (before > after) {
        toX = x
        toY = y
        _b.copy(hit.point)
      } else {
        fromX = x
        fromY = y
        _a.copy(hit.point)
      }
    }
    return false
  }

  private surfaceSample(ray: THREE.Ray, x: number, y: number, stepPx: number) {
    const hit = this.map.hit(ray)
    const at = pathLength(this.path)

    if (!this.bridge) {
      const last = this.onSurface
      if (hit && last < 0) {
        if (this.isFresh) this.pieceAt(at)
        this.isFresh = false
        this.onSurface = this.push(hit.point, hit.normal, x, y)
        return
      }
      if (last < 0) return
      this.pointAt(last, _from)
      if (
        hit &&
        (hit.point.distanceTo(_from) <= FLOOR_REACH ||
          this.closes(this.screen[last * 2], this.screen[last * 2 + 1], _from, x, y, hit.point))
      ) {
        this.onSurface = this.push(hit.point, hit.normal, x, y)
        return
      }
      // An edge, or nothing at all under the pointer: on at the level of the last point
      this.bridge = {
        height: _from.z,
        anchor: last,
        candidate: -1,
        px: 0,
        units: 0,
        last: new THREE.Vector3(),
        lastX: x,
        lastY: y,
      }
    }

    const bridge = this.bridge
    const hasLevel =
      Math.abs(ray.direction.z) >= SIN_BRIDGE &&
      meetLevel(ray, bridge.height, _point) &&
      _point.distanceTo(this.pointAt(bridge.anchor, _from)) <= BRIDGE_REACH

    // Back on the level that was left: a railing, a pole or a gap has been crossed
    if (hit && hasLevel && hit.point.distanceTo(_point) <= FLOOR_REACH) {
      this.bridge = null
      this.seen.clear()
      this.onSurface = this.push(hit.point, hit.normal, x, y)
      return
    }

    if (hasLevel) {
      this.push(_point, UP, x, y)
      if (hit) this.seen.set(at, hit)
    } else if (hit) this.spot.copy(hit.point)
    if (!hit) {
      bridge.candidate = -1
      return
    }

    const isSame =
      bridge.candidate >= 0 &&
      (hit.point.distanceTo(bridge.last) <= FLOOR_REACH ||
        this.closes(bridge.lastX, bridge.lastY, bridge.last, x, y, hit.point))
    if (isSame) {
      bridge.px += stepPx
      bridge.units += hit.point.distanceTo(bridge.last)
    } else {
      bridge.candidate = at
      bridge.px = 0
      bridge.units = 0
    }
    bridge.last.copy(hit.point)
    bridge.lastX = x
    bridge.lastY = y
    if (bridge.px < HOLD_PX || bridge.units < HOLD_UNITS) return

    // The new surface has held: the ink of the last 24 px goes over to it, and a new piece begins there
    const count = pathLength(this.path)
    const first = this.firstMovable(bridge.candidate)
    for (let i = first; i < count; i++) {
      const seen = this.seen.get(i)
      if (seen) this.place(i, seen.point, seen.normal)
    }
    this.pieceAt(first)
    this.onSurface = hasLevel ? count - 1 : this.push(hit.point, hit.normal, x, y)
    this.bridge = null
    this.seen.clear()
  }

  //
  // ─── STRAIGHT ───────────────────────────────────────────────────────────────────
  //

  /** The path a release would keep: the one drawn, or the straight one in its place. */
  private shown(): Path {
    const { path } = this
    const count = pathLength(path)
    if (this.shape === 'area' || count < 2) return path
    if (this.isShift || this.isStill) return this.straight(this.isShift)
    if (this.shape === 'arrow' && this.depth === 'floor' && this.isNearlyStraight()) return this.straight(false)
    return path
  }

  private isNearlyStraight() {
    const { points } = this.path
    const last = pathLength(this.path) - 1
    const dx = points[last * 3] - points[0]
    const dy = points[last * 3 + 1] - points[1]
    const length = Math.hypot(dx, dy)
    if (length < 32) return false
    // A share of the length for short arrows, and for long ones no more than a hand wobbles on the screen
    const allowed = Math.min(NEARLY_STRAIGHT * length, STRAIGHT_PX * this.scale[last])
    let along = 0
    for (let at = 1; at < last; at++) {
      const px = points[at * 3] - points[0]
      const py = points[at * 3 + 1] - points[1]
      // Off the line, or a way that turns back on itself
      if (Math.abs(px * dy - py * dx) / length > allowed) return false
      const next = (px * dx + py * dy) / length
      if (next < along - allowed) return false
      along = Math.max(along, next)
    }
    return true
  }

  /** From the first point straight to the last. On a floor it follows the floor on its way. */
  private straight(isSnapped: boolean): Path {
    const { map, path } = this
    const last = pathLength(path) - 1
    const from = this.pointAt(0, _a)
    const to = this.pointAt(last, _b)
    let dx = to.x - from.x
    let dy = to.y - from.y
    const length = Math.hypot(dx, dy)
    if (isSnapped && length > 1e-3) {
      const angle = Math.atan2(dy, dx)
      const snapped = Math.round(angle / SNAP_STEP) * SNAP_STEP
      const along = length * Math.cos(angle - snapped)
      dx = Math.cos(snapped) * along
      dy = Math.sin(snapped) * along
    }

    const key = `${this.depth} ${dx.toFixed(1)} ${dy.toFixed(1)} ${to.z.toFixed(1)}`
    if (this.straightPath && key === this.straightKey) return this.straightPath
    this.straightKey = key

    const result = emptyPath()
    result.points.push(path.points[0], path.points[1], path.points[2])
    result.normals.push(path.normals[0], path.normals[1], path.normals[2])
    if (this.depth === 'surface') {
      pushPoint(
        result,
        from.x + dx,
        from.y + dy,
        to.z,
        path.normals[last * 3],
        path.normals[last * 3 + 1],
        path.normals[last * 3 + 2]
      )
      return (this.straightPath = result)
    }

    const along = Math.hypot(dx, dy)
    const steps = Math.max(1, Math.min(MAX_STRAIGHT_POINTS, Math.ceil(along / STRAIGHT_STEP)))
    let height = from.z
    let inAir = 0
    for (let i = 1; i <= steps; i++) {
      const x = from.x + (dx * i) / steps
      const y = from.y + (dy * i) / steps
      let floor = map.floorNear(x, y, height, FLOOR_REACH)
      if (floor) inAir = 0
      else {
        inAir += along / steps
        // The end is where the stroke ended, not in the air a step beyond an edge
        if (inAir >= HOLD_UNITS || i === steps) {
          floor = (i === steps && map.floorNear(x, y, to.z, FLOOR_REACH)) || map.floorBelow(x, y, height)
          if (floor) {
            inAir = 0
            if (this.shape === 'pen') breakAt(result, pathLength(result))
          }
        }
      }
      if (floor) height = floor.point.z
      pushPoint(
        result,
        x,
        y,
        height,
        floor ? floor.normal.x : 0,
        floor ? floor.normal.y : 0,
        floor ? floor.normal.z : 1
      )
    }
    return (this.straightPath = result)
  }

  //
  // ─── A VERY LONG STROKE ─────────────────────────────────────────────────────────
  //

  /** Thins out what can no longer move, so that a long scribble stays within what a stroke may hold. */
  private compact() {
    const count = pathLength(this.path)
    let fixed = this.firstMovable(0)
    if (this.held) fixed = Math.min(fixed, this.held.from)
    if (this.bridge) fixed = Math.min(fixed, this.bridge.anchor)
    if (this.onSurface >= 0) fixed = Math.min(fixed, this.onSurface)
    if (fixed < 3) return

    const kept = keptIndexes(this.path, at => Math.max(1, 0.75 * this.scale[at]), COMPACT_AT / 2 + count - fixed, fixed)
    if (kept.length === count) return
    const moved = new Map<number, number>()
    kept.forEach((old, at) => moved.set(old, at))
    const pick = (values: number[], size: number) => kept.flatMap(at => values.slice(at * size, at * size + size))

    this.path = takePoints(this.path, kept)
    this.screen = pick(this.screen, 2)
    this.scale = pick(this.scale, 1)
    this.travel = pick(this.travel, 1)
    if (this.held) this.held.from = moved.get(this.held.from)!
    if (this.onSurface >= 0) this.onSurface = moved.get(this.onSurface)!
    if (this.bridge) {
      this.bridge.anchor = moved.get(this.bridge.anchor)!
      if (this.bridge.candidate >= 0) this.bridge.candidate = moved.get(this.bridge.candidate) ?? pathLength(this.path)
    }
    this.seen = new Map([...this.seen].map(([at, hit]) => [moved.get(at)!, hit]))
    this.straightPath = null
    this.version++
  }
}

const UP = new THREE.Vector3(0, 0, 1)
const _from = new THREE.Vector3()
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
