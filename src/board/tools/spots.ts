import * as THREE from 'three'

import type { BoardElement, StrokeElement, StrokeWidth, TextElement } from '@live/shared/board'

import { momentOpacity } from '../moments'
import { boardMap, playerAt, sceneMap, type PickedPlayer } from '../pick'
import { currentBoardMap } from '../scene'
import { useBoard } from '../store'
import type { Place, Screen } from './screen'

//
// ─── WHAT IS UNDER THE POINTER ──────────────────────────────────────────────────
//
// Drawings, for the eraser and for selecting, and players, for tracing them and looking through
// their eyes.
//

/** Half the width of the ink on the screen, as the drawing layer draws it (specs/live-sessions.md, "Look"). */
export const HALF_UNITS: Record<StrokeWidth, number> = { 0: 3, 1: 5, 2: 9 }
const MIN_HALF_PX: Record<StrokeWidth, number> = { 0: 1.25, 1: 1.75, 2: 2.5 }
const MAX_HALF_PX = 12
/** Half of a sticker, which is always this large on the screen. */
const STICKER_PX = 23
/** A text stands above its spot, on a stem. */
const NOTE_FONT = '700 14px "Source Sans Pro", Arial, sans-serif'
const NOTE = { width: 230, line: 17, stem: 16 }

/** The line of a stroke is looked at in runs of this many pieces. */
const RUN = 16

/**
 * A sphere around all of a stroke and one around every run of its line, as x, y, z and radius. Elements never change
 * in place, so they hold as long as the element does.
 */
const allSpheres = new WeakMap<StrokeElement, Float32Array>()

const spheresOf = (element: StrokeElement): Float32Array => {
  let spheres = allSpheres.get(element)
  if (spheres) return spheres
  const { points } = element
  const last = points.length / 3 - 1
  const runs = Math.max(1, Math.ceil(last / RUN))
  spheres = new Float32Array(4 + runs * 4)
  sphereAround(points, 0, last, spheres, 0)
  for (let run = 0; run < runs; run++) {
    sphereAround(points, run * RUN, Math.min(last, (run + 1) * RUN), spheres, 4 + run * 4)
  }
  allSpheres.set(element, spheres)
  return spheres
}

const sphereAround = (points: ArrayLike<number>, from: number, to: number, into: Float32Array, at: number) => {
  let [lowX, lowY, lowZ] = [Infinity, Infinity, Infinity]
  let [highX, highY, highZ] = [-Infinity, -Infinity, -Infinity]
  for (let i = from * 3; i < to * 3 + 3; i += 3) {
    lowX = Math.min(lowX, points[i])
    highX = Math.max(highX, points[i])
    lowY = Math.min(lowY, points[i + 1])
    highY = Math.max(highY, points[i + 1])
    lowZ = Math.min(lowZ, points[i + 2])
    highZ = Math.max(highZ, points[i + 2])
  }
  const x = (lowX + highX) / 2
  const y = (lowY + highY) / 2
  const z = (lowZ + highZ) / 2
  let radiusSq = 0
  for (let i = from * 3; i < to * 3 + 3; i += 3) {
    radiusSq = Math.max(radiusSq, (points[i] - x) ** 2 + (points[i + 1] - y) ** 2 + (points[i + 2] - z) ** 2)
  }
  into[at] = x
  into[at + 1] = y
  into[at + 2] = z
  // Rounding to 32 bits must not leave a point outside
  into[at + 3] = Math.sqrt(radiusSq) * 1.0001 + 0.01
}

const measuring = document.createElement('canvas').getContext('2d')
const noteSizes = new WeakMap<TextElement, { width: number; height: number }>()

const noteSize = (element: TextElement) => {
  let size = noteSizes.get(element)
  if (size) return size
  if (measuring) measuring.font = NOTE_FONT
  const width = measuring?.measureText(element.text).width ?? element.text.length * 7
  // Lines end at words, so they are not full
  size = { width: Math.min(width, NOTE.width), height: Math.ceil(width / (NOTE.width * 0.92)) * NOTE.line }
  noteSizes.set(element, size)
  return size
}

export type Spot = {
  element: BoardElement
  /** How far outside of it the pointer is, in pixels. 0 on it. */
  pixels: number
  /** The point of the drawing under the pointer, in Source units. */
  point: THREE.Vector3
}

/** A drawing within reach of the pointer, with the places where it is, the nearest first. */
export type Reached = {
  element: BoardElement
  spots: Spot[]
  /** Which of the places is asked about next, see askSpot. */
  next?: number
}

/** A piece of the pointer's way on the screen. Both ends at one place for a pointer that rests. */
export type Stretch = { from: Place; to: Place }

/** A stretch with the ray under its middle, to tell far from near without a look at the screen. */
type Lane = Stretch & {
  toward: THREE.Vector3
  /** What is in reach is no further from the middle, in pixels, and inside this box on the screen. */
  reach: number
  low: Place
  high: Place
}

const _ray = new THREE.Ray()
const _from = new THREE.Vector3()
const _to = new THREE.Vector3()
const _nearest = new THREE.Vector3()
const _other = new THREE.Vector3()
const _projected = new THREE.Vector4()
const _a = new THREE.Vector4()
const _b = new THREE.Vector4()

const laneOf = ({ from, to }: Stretch, reach: number): Lane | null => {
  if (!boardMap.ray((from.x + to.x) / 2, (from.y + to.y) / 2, _ray)) return null
  const half = Math.hypot(to.x - from.x, to.y - from.y) / 2
  const low = { x: Math.min(from.x, to.x) - reach, y: Math.min(from.y, to.y) - reach }
  const high = { x: Math.max(from.x, to.x) + reach, y: Math.max(from.y, to.y) + reach }
  return { from, to, toward: _ray.direction.clone(), reach: half + reach, low, high }
}

/** One lane with all of some lanes in it, to tell with one look what is near none of them. */
const laneAround = (lanes: Lane[]): Lane | null => {
  if (lanes.length < 2) return lanes[0] ?? null
  const from = { x: Math.min(...lanes.map(({ low }) => low.x)), y: Math.min(...lanes.map(({ low }) => low.y)) }
  const to = { x: Math.max(...lanes.map(({ high }) => high.x)), y: Math.max(...lanes.map(({ high }) => high.y)) }
  // The box has the reach in it already
  return laneOf({ from, to }, 0)
}

/** How many units a pixel covers one unit in front of the camera. It grows with the depth. */
const unitsPerPixelAtOne = (screen: Screen) => {
  if (!boardMap.ray(screen.width / 2, screen.height / 2, _ray)) return 0
  return boardMap.unitsPerPixel(_ray.at(1024, _nearest)) / 1024
}

/**
 * Whether something in a sphere may be in reach of a lane. Nothing in it is further from the eye than its far side,
 * and there the pixels of the reach cover the most.
 */
const mayReach = ({ toward, reach }: Lane, spheres: Float32Array, at: number, eye: THREE.Vector3, perDepth: number) => {
  const x = spheres[at] - eye.x
  const y = spheres[at + 1] - eye.y
  const z = spheres[at + 2] - eye.z
  const radius = spheres[at + 3]
  const along = x * toward.x + y * toward.y + z * toward.z
  if (along + radius < 0) return false
  const awaySq = x * x + y * y + z * z
  const most = radius + reach * perDepth * (Math.sqrt(awaySq) + radius)
  return awaySq - along * along <= most * most
}

/** How far a place is from a line on the screen, in pixels. `_share` is how far along the line that is, from 0 to 1. */
const offLine = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
  const lengthSq = (bx - ax) ** 2 + (by - ay) ** 2
  _share = lengthSq > 0 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / lengthSq)) : 0
  // Math.hypot is many times slower, and this is asked for every piece of every line near the pointer
  return Math.sqrt((ax + (bx - ax) * _share - x) ** 2 + (ay + (by - ay) * _share - y) ** 2)
}
let _share = 0

/** On which side of a line a place is. */
const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) =>
  (bx - ax) * (y - ay) - (by - ay) * (x - ax)

/**
 * How near a stretch comes to the line between two points that are both in front of the camera, in pixels. `a` and
 * `b` are the two on the screen. The point of the line where that is goes into `nearest`, and how far in front of
 * the camera it is into `_depth`.
 */
const stretchToLine = (
  { from, to }: Stretch,
  a: THREE.Vector4,
  b: THREE.Vector4,
  start: THREE.Vector3,
  end: THREE.Vector3,
  nearest: THREE.Vector3
) => {
  let pixels = 0
  let share: number
  const sideOfA = side(from.x, from.y, to.x, to.y, a.x, a.y)
  const sideOfB = side(from.x, from.y, to.x, to.y, b.x, b.y)
  const doCross =
    sideOfA * sideOfB < 0 && side(a.x, a.y, b.x, b.y, from.x, from.y) * side(a.x, a.y, b.x, b.y, to.x, to.y) < 0
  if (doCross) share = sideOfA / (sideOfA - sideOfB)
  else {
    // Then one of the four ends is the nearest
    pixels = offLine(from.x, from.y, a.x, a.y, b.x, b.y)
    share = _share
    const ofTo = offLine(to.x, to.y, a.x, a.y, b.x, b.y)
    if (ofTo < pixels) {
      pixels = ofTo
      share = _share
    }
    const ofA = offLine(a.x, a.y, from.x, from.y, to.x, to.y)
    if (ofA < pixels) {
      pixels = ofA
      share = 0
    }
    const ofB = offLine(b.x, b.y, from.x, from.y, to.x, to.y)
    if (ofB < pixels) {
      pixels = ofB
      share = 1
    }
  }
  // Half way on the screen is not half way in the world
  _depth = 1 / ((1 - share) / a.w + share / b.w)
  nearest.lerpVectors(start, end, (share / b.w) * _depth)
  return pixels
}
let _depth = 0

/** Where a stroke is within reach of some lanes, or null. `around` has all of the lanes in it. */
const strokeNear = (
  element: StrokeElement,
  lanes: Lane[],
  around: Lane,
  within: number,
  screen: Screen,
  perDepth: number
): Reached | null => {
  const spheres = spheresOf(element)
  if (!mayReach(around, spheres, 0, screen.eye, perDepth)) return null
  const { points, breaks, width } = element
  const last = points.length / 3 - 1
  let spots: Spot[] | null = null

  for (let run = 0; 4 + run * 4 < spheres.length; run++) {
    if (!mayReach(around, spheres, 4 + run * 4, screen.eye, perDepth)) continue

    let before = screen.project(_from.fromArray(points, run * RUN * 3), _a) && _a
    // A dot is a line of no length
    for (let i = Math.min(last, run * RUN + 1); i <= Math.min(last, (run + 1) * RUN); i++) {
      _to.fromArray(points, i * 3)
      const here = screen.project(_to, before === _a ? _b : _a)
      for (const lane of breaks?.includes(i) ? [] : lanes) {
        const isOff =
          before !== null &&
          here !== null &&
          (Math.max(before.x, here.x) < lane.low.x ||
            Math.min(before.x, here.x) > lane.high.x ||
            Math.max(before.y, here.y) < lane.low.y ||
            Math.min(before.y, here.y) > lane.high.y)
        if (!isOff) {
          let pixels: number
          let depth: number
          if (before && here) {
            pixels = stretchToLine(lane, before, here, _from, _to, _nearest)
            depth = _depth
          } else {
            // Part of it is behind the camera: the two ends of the stretch will do
            pixels = screen.distanceToLine(lane.from, _from, _to, _nearest)
            const other = screen.distanceToLine(lane.to, _from, _to, _other)
            if (other < pixels) {
              pixels = other
              _nearest.copy(_other)
            }
            depth = screen.project(_nearest, _projected)?.w ?? Infinity
          }
          if (pixels <= within + MAX_HALF_PX) {
            const half = THREE.MathUtils.clamp(HALF_UNITS[width] / (perDepth * depth), MIN_HALF_PX[width], MAX_HALF_PX)
            pixels = Math.max(0, pixels - half)
            if (pixels <= within) (spots ??= []).push({ element, pixels, point: _nearest.clone() })
          }
        }
      }
      before = here
      _from.copy(_to)
    }
  }
  return spots && { element, spots: spots.sort((a, b) => a.pixels - b.pixels) }
}

const labelAt = (element: Exclude<BoardElement, StrokeElement>, place: Place, within: number, screen: Screen) => {
  const point = new THREE.Vector3(...element.position)
  const at = screen.project(point, _projected)
  if (!at) return null
  let pixels: number
  if (element.kind === 'sticker') {
    pixels = Math.max(0, Math.hypot(at.x - place.x, at.y - place.y) - STICKER_PX)
  } else {
    const { width, height } = noteSize(element)
    const outX = Math.max(0, Math.abs(place.x - at.x) - width / 2 - 4)
    const outY = Math.max(0, place.y - at.y - 4, at.y - NOTE.stem - height - 6 - place.y)
    pixels = Math.hypot(outX, outY)
  }
  return pixels <= within ? { element, pixels, point } : null
}

/** A search looks at this many drawings before it looks at the clock. */
const SLICE = 8

/**
 * Looks for the drawings on screen that come within `within` pixels of some stretches of the pointer's way. On a full
 * board that takes longer than a frame has, so it can stop at a time and go on later, in the same view. Not asked:
 * whether the map hides a line where it is found, which costs a ray for every answer (seenSpot).
 */
export class Search {
  readonly stretches: Stretch[]
  /** What is found so far, in the order of the board. */
  readonly found: Reached[] = []
  private readonly within: number
  private readonly screen: Screen
  private readonly matches: (element: BoardElement) => boolean
  private readonly lanes: Lane[]
  private readonly around: Lane | null
  private readonly perDepth: number
  private readonly map = currentBoardMap()
  /** The store makes a new map for every change, so this one stays as it is. */
  private readonly left = useBoard.getState().elements.values()

  constructor(stretches: Stretch[], within: number, screen: Screen, matches: (element: BoardElement) => boolean) {
    this.stretches = stretches
    this.within = within
    this.screen = screen
    this.matches = matches
    this.lanes = stretches.flatMap(stretch => laneOf(stretch, within + MAX_HALF_PX) ?? [])
    this.around = laneAround(this.lanes)
    this.perDepth = unitsPerPixelAtOne(screen)
  }

  /** Goes on until a time. True when every drawing has been looked at. */
  run(until = Infinity): boolean {
    const { lanes, around, within, screen, perDepth, found } = this
    if (!around || perDepth === 0) return true
    for (let looked = 1; ; looked++) {
      const { value: element, done } = this.left.next()
      if (done) return true
      if (element.map === this.map && this.matches(element) && momentOpacity(element.moment) > 0) {
        if (element.kind === 'stroke') {
          const reached = strokeNear(element, lanes, around, within, screen, perDepth)
          if (reached) found.push(reached)
        } else {
          // A label is larger than what lies between the ends and the middle of a stretch
          let best: Spot | null = null
          for (const { from, to } of lanes) {
            for (const place of [from, to, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }]) {
              const spot = labelAt(element, place, within, screen)
              if (spot && (!best || spot.pixels < best.pixels)) best = spot
            }
          }
          if (best) found.push({ element, spots: [best] })
        }
      }
      if (looked % SLICE === 0 && performance.now() >= until) return false
    }
  }
}

/** All that a search finds, the nearest first and of two the newer one. */
export const reachedAlong = (
  stretches: Stretch[],
  within: number,
  screen: Screen,
  matches: (element: BoardElement) => boolean
): Reached[] => {
  const search = new Search(stretches, within, screen, matches)
  search.run()
  // Labels are drawn over the lines
  const rank = ({ element: { kind } }: Reached) => (kind === 'sticker' ? 0 : kind === 'text' ? 1 : 2)
  return search.found.reverse().sort((a, b) => rank(a) - rank(b) || a.spots[0].pixels - b.spots[0].pixels)
}

/** A line found hidden at one place is hidden this near to it as well. */
const HIDDEN_NEAR = 32

/**
 * Asks about one more of some places of a drawing whether it shows there, which costs a ray. The place when it does,
 * null when the map hides it at all of them, and undefined when there is more to ask. Texts and stickers always show.
 * `hidden` are the places where it was found hidden before, in this view; more are added.
 */
export const askSpot = (reached: Reached, screen: Screen, hidden?: THREE.Vector3[]): Spot | null | undefined => {
  const { element, spots } = reached
  if (element.kind !== 'stroke') return spots[0]
  // Neighbours of a hidden point are mostly hidden too
  const step = Math.max(1, Math.floor(spots.length / 4))
  for (let i = reached.next ?? 0; i < spots.length; i += step) {
    const { point } = spots[i]
    if (hidden?.some(other => other.distanceToSquared(point) < HIDDEN_NEAR ** 2)) continue
    reached.next = i + step
    if (screen.sees(point)) return spots[i]
    hidden?.push(point)
    return reached.next < spots.length ? undefined : null
  }
  return null
}

/** The first of some of its places where a drawing shows, or null. */
export const seenSpot = (reached: Reached, screen: Screen): Spot | null => {
  for (;;) {
    const spot = askSpot(reached, screen)
    if (spot !== undefined) return spot
  }
}

/** The drawing to take at a place on the screen: the nearest within `within` pixels that shows there. */
export const spotAt = (
  place: Place,
  within: number,
  screen: Screen,
  matches: (element: BoardElement) => boolean
): Spot | undefined => {
  for (const reached of reachedAlong([{ from: place, to: place }], within, screen, matches)) {
    const spot = seenSpot(reached, screen)
    if (spot) return spot
  }
  return undefined
}

/** The player under a place on the screen, or near it, unless the map hides him. */
export const seenPlayerAt = ({ x, y }: Place, within: number): PickedPlayer | null => {
  const player = playerAt(x, y, within)
  if (!player) return null
  // Any place will do for the camera's own
  if (!sceneMap.ray(x, y, _ray)) return null
  return [player.eyes, player.feet.clone().lerp(player.eyes, 0.5)].some(point => {
    _ray.direction.copy(point).sub(_ray.origin)
    const distance = _ray.direction.length()
    _ray.direction.divideScalar(distance)
    const hit = sceneMap.hit(_ray)
    return !hit || hit.distance > distance - 24
  })
    ? player
    : null
}
