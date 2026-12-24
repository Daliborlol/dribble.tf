import * as THREE from 'three'

import type { BoardElement, Point, StrokeElement } from '@live/shared/board'

import { canChange, putElement, removeElements } from '../edit'
import { boardMap, pickAt, ringTargetAt } from '../pick'
import { setDimmed } from '../render/marks'
import { sceneToSource } from '../scene'
import { useBoard, type DepthMode } from '../store'
import { floorPointAt, inkStart, StrokeBuilder, type DragShape } from '../stroke/builder'
import { buildArc } from '../stroke/arc'
import { INK_LIFT, type StrokeGeometry } from '../stroke/path'
import type { Vec3 } from '../stroke/query'
import { buildCircle } from '../stroke/shapes'
import { buildSightline, sightEnd } from '../stroke/sightline'
import { DraftStroke, keepCutOver } from './drafting'
import {
  handlesOf,
  isLongStroke,
  moveArcEnd,
  moveSightEnd,
  moveStroke,
  setArcTop,
  shiftStroke,
  stretchArrow,
  type Handle,
} from './reshape'
import type { Place, Screen } from './screen'
import { askSpot, Search, seenPlayerAt, type Reached, type Stretch } from './spots'
import { tracePlayer } from './trace'

//
// ─── FROM THE PRESS TO THE RELEASE ──────────────────────────────────────────────
//
// What each tool does while the button is down. Places are pixels of the canvas; the controller
// calls these and knows everything about buttons, fingers and keys.
//

export type Release = Place & {
  /** The pointer has not left the spot of the press. */
  isClick: boolean
  /** How far off a target a click may be: a finger hides what it means. */
  within: number
}

export interface Gesture {
  /** The pointer moved, up to several times a frame. */
  move(place: Place): void
  /** Once a frame. After the view has moved, move() has been called again before it with the same place. */
  frame(deltaMs: number, hasViewMoved: boolean): void
  /** The pointer has come to another place with the map under it, while a button moved the camera. Else move(). */
  carry?(place: Place): void
  /** How many pixels of the map the pointer has passed over, for tools that draw also when only the view moves. */
  pixels?(): number
  /** The release. What is not finished yet stays and gets the next press too. */
  finish(release: Release): 'waits' | void
  /** Leaves nothing behind. */
  cancel(): void
  setShift?(isDown: boolean): void
  setDepth?(depth: DepthMode): void
  /** Whether what is there by now is worth keeping when another finger or a lost focus ends it. */
  isWorthKeeping?(): boolean
}

const toSource = (point: THREE.Vector3Like): Vec3 => {
  const [x, y, z] = sceneToSource(point)
  return { x, y, z }
}

//
// ─── PEN, ARROW, AREA ───────────────────────────────────────────────────────────
//

/** A pen stroke that is interrupted stays from these on. */
const KEEP_MS = 300
const KEEP_PX = 40
/** A picture that hangs for longer is no pointer that rests, which makes a stroke straight. */
const MAX_FRAME_MS = 100

export class InkGesture implements Gesture {
  private readonly shape: DragShape
  private readonly builder: StrokeBuilder
  private readonly draft: DraftStroke
  private hasBegun: boolean
  private shownVersion = -1
  private isMoving = false
  private clock = 0
  private readonly pressedAt = performance.now()

  constructor(shape: DragShape, place: Place, depth: DepthMode) {
    this.shape = shape
    this.builder = new StrokeBuilder(boardMap, shape, depth)
    this.draft = new DraftStroke(shape)
    this.hasBegun = this.builder.begin(place.x, place.y, 0)
  }

  move(place: Place) {
    this.isMoving = true
    // A press beside the map begins where the pointer gets to it
    if (!this.hasBegun) this.hasBegun = this.builder.begin(place.x, place.y, this.clock)
    else this.builder.move(place.x, place.y, this.clock)
  }

  carry(place: Place) {
    if (!this.hasBegun) return this.move(place)
    this.isMoving = true
    this.builder.carry(place.x, place.y, this.clock)
  }

  pixels() {
    return this.builder.pixels
  }

  frame(deltaMs: number) {
    if (!this.hasBegun) return
    this.clock += Math.min(deltaMs, MAX_FRAME_MS)
    this.builder.tick(this.clock)
    if (!this.isMoving || this.builder.version === this.shownVersion) return
    this.shownVersion = this.builder.version
    const preview = this.builder.preview()
    this.draft.show(preview)
    keepCutOver(preview)
  }

  finish({ x, y, isClick, within }: Release) {
    if (isClick) {
      this.draft.drop()
      if (this.shape === 'arrow') {
        const player = seenPlayerAt({ x, y }, within)
        if (player) tracePlayer(player.entityId)
      } else if (this.shape === 'pen' && this.hasBegun) {
        const { points, normals } = this.builder.preview()
        this.draft.keep({ points: points.slice(0, 3), normals: normals.slice(0, 1) })
      }
      return
    }
    const stroke = this.hasBegun ? this.builder.finish(x, y) : null
    if (stroke) this.draft.keep(stroke)
    else this.draft.drop()
  }

  cancel() {
    this.draft.drop()
  }

  setShift(isDown: boolean) {
    this.builder.setShift(isDown)
  }

  setDepth(depth: DepthMode) {
    this.builder.setDepth(depth)
  }

  isWorthKeeping() {
    return this.shape === 'pen' && performance.now() - this.pressedAt > KEEP_MS && this.builder.pixels > KEEP_PX
  }
}

//
// ─── CIRCLE ─────────────────────────────────────────────────────────────────────
//

/** Around a spot with nothing to ring. */
const CIRCLE_RADIUS = 96

export class CircleGesture implements Gesture {
  private readonly draft = new DraftStroke('circle')
  private readonly center: Vec3 | null
  private place: Place
  private radius = 0
  private hasMoved = false

  constructor(place: Place) {
    this.place = place
    this.center = inkStart(boardMap, place.x, place.y, 'circle', 'floor')?.point ?? null
  }

  move(place: Place) {
    this.place = place
    this.hasMoved = true
  }

  frame() {
    const { center } = this
    if (!center || !this.hasMoved) return
    this.hasMoved = false
    if (!this.readRim(this.place)) return
    const circle = buildCircle(boardMap, center, this.radius, true)
    this.draft.show(circle)
    keepCutOver({ points: [center.x, center.y, center.z] })
  }

  /** Sets the radius to where the pointer is on the floor, or at the foot of a wall. False over the sky. */
  private readRim({ x, y }: Place): boolean {
    const { center } = this
    if (!center) return false
    let rim: Vec3 | null = floorPointAt(boardMap, x, y, center.z)
    if (!rim) {
      const seen = pickAt(x, y)
      rim = seen && toSource(seen.point)
    }
    if (!rim) return false
    this.radius = Math.hypot(rim.x - center.x, rim.y - center.y)
    return true
  }

  finish({ x, y, isClick, within }: Release) {
    if (isClick) {
      const target = ringTargetAt(x, y, within)
      const center = target ? toSource(target.position) : this.center
      if (center) this.draft.keep(buildCircle(boardMap, center, target?.radius ?? CIRCLE_RADIUS))
      return
    }
    this.readRim({ x, y })
    if (this.center && this.radius > 0) this.draft.keep(buildCircle(boardMap, this.center, this.radius))
    else this.draft.drop()
  }

  cancel() {
    this.draft.drop()
  }
}

//
// ─── ARC AND SIGHTLINE ──────────────────────────────────────────────────────────
//

/** One end of a sightline: the eyes of the player there, or of someone who would stand there. */
const sightEndAt = ({ x, y }: Place, within: number): Vec3 | null => {
  const player = seenPlayerAt({ x, y }, within)
  if (player) return toSource(player.eyes)
  const hit = pickAt(x, y)
  return hit && toSource(sightEnd(hit))
}

/** The two ends are what the pointer is on, whatever is between them. */
export class EndsGesture implements Gesture {
  private readonly shape: 'arc' | 'line'
  private readonly draft: DraftStroke
  private readonly within: number
  private from: Vec3 | null
  private to: Vec3 | null = null
  private place: Place
  private hasMoved = false
  /** The first end was set with a click, and the next press is about the other. */
  private isSecondPress = false

  constructor(shape: 'arc' | 'line', place: Place, within: number) {
    this.shape = shape
    this.within = within
    this.draft = new DraftStroke(shape)
    this.place = place
    this.from = this.endAt(place)
  }

  private endAt(place: Place): Vec3 | null {
    if (this.shape === 'line') return sightEndAt(place, this.within / 2)
    const hit = pickAt(place.x, place.y)
    return hit && toSource(hit.point)
  }

  private build(): StrokeGeometry | null {
    const { from, to } = this
    if (!from || !to || Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) < 1) return null
    if (this.shape === 'arc') return buildArc(from, to)
    const { blockedAt: _, ...line } = buildSightline(boardMap, from, to)
    return line
  }

  move(place: Place) {
    this.place = place
    this.hasMoved = true
  }

  frame() {
    if (!this.hasMoved) return
    this.hasMoved = false
    if (!this.from) {
      this.from = this.endAt(this.place)
      return
    }
    // Over the sky the other end stays where it was last
    this.to = this.endAt(this.place) ?? this.to
    const stroke = this.build()
    if (stroke) this.draft.show(stroke)
  }

  finish({ x, y, isClick }: Release) {
    if (isClick && !this.isSecondPress) {
      if (this.shape === 'arc' || !this.from) return this.draft.drop()
      this.isSecondPress = true
      const { x: fx, y: fy, z: fz } = this.from
      this.draft.show({ points: [fx, fy, fz] })
      return 'waits' as const
    }
    this.to = this.endAt({ x, y }) ?? this.to
    const stroke = this.build()
    if (stroke) this.draft.keep(stroke)
    else this.draft.drop()
  }

  cancel() {
    this.draft.drop()
  }
}

//
// ─── ERASER ─────────────────────────────────────────────────────────────────────
//

export const ERASER_PX = 10
/** The way of the pointer is looked at in pieces of this many pixels, from the shortest to the longest. */
const ERASER_STEP = 6
const ERASER_STRETCH = 48
/** Stretches are looked at together, as far as they are no longer than this. */
const ERASER_AT_ONCE = 96
/** How long the eraser may look in one frame, but for the last step of it. What is left waits for the next one. */
const ERASE_BUDGET_MS = 1.5
/** After the release there is more of it: the drawings go when all of the way has been looked at. */
const CLOSING_BUDGET_MS = 12

/** For tests: what looking under the eraser has cost, in frames that looked. */
export const eraseCost = { frames: 0, ms: 0, worst: 0 }

/** The erasers at work. One that was let go may still be looking at the end of its way. */
const erasers = new Set<EraseGesture>()
const showDimmed = () => setDimmed([...erasers].flatMap(({ touched }) => [...touched]))

export class EraseGesture implements Gesture {
  readonly touched = new Set<string>()
  private readonly screen: Screen
  /** The way of the pointer that has not been looked at, and where it ends. */
  private way: Stretch[]
  private last: Place
  private tip: Place
  /** The look at a part of the way that is going on. */
  private search: Search | null = null
  /** Within reach of the way, and not asked yet whether the map hides them there: that costs rays. */
  private reached: Reached[] = []
  private readonly waiting = new Set<string>()
  /** Where a drawing was found hidden, in the view of now. */
  private readonly hidden = new Map<string, THREE.Vector3[]>()

  constructor(place: Place, screen: Screen) {
    this.screen = screen
    this.last = this.tip = place
    this.way = [{ from: place, to: place }]
    erasers.add(this)
  }

  move(place: Place) {
    this.tip = place
    this.goTo(place, ERASER_STEP)
  }

  /** Adds the way from where it ends to a place, when that is at least `least` pixels. */
  private goTo(place: Place, least: number) {
    const { last } = this
    const length = Math.hypot(place.x - last.x, place.y - last.y)
    if (length < least) return
    const pieces = Math.max(1, Math.ceil(length / ERASER_STRETCH))
    let from = last
    for (let piece = 1; piece <= pieces; piece++) {
      const share = piece / pieces
      const to = { x: last.x + (place.x - last.x) * share, y: last.y + (place.y - last.y) * share }
      this.way.push({ from, to })
      from = to
    }
    this.last = place
  }

  frame(_: number, hasViewMoved: boolean) {
    if (hasViewMoved) {
      // Other drawings are under the pointer now, and other parts of them show
      this.hidden.clear()
      if (this.search) this.way.unshift(...this.search.stretches)
      this.search = null
      this.way.push({ from: this.tip, to: this.tip })
    }
    if (!this.hasMore) return
    const start = performance.now()
    this.look(start + ERASE_BUDGET_MS)
    const took = performance.now() - start
    eraseCost.frames++
    eraseCost.ms += took
    eraseCost.worst = Math.max(eraseCost.worst, took)
  }

  private get hasMore() {
    return this.way.length > 0 || this.reached.length > 0 || this.search !== null
  }

  /** Finds what the way has touched, until a time. At least one step of it is done. */
  private look(until: number) {
    if (!this.screen.read()) {
      // Nothing can be found without a picture
      this.way = []
      this.reached = []
      this.search = null
      return
    }
    const { touched, waiting, reached, hidden, screen } = this
    const before = touched.size
    const isLeft = (element: BoardElement) => !touched.has(element.id) && !waiting.has(element.id) && canChange(element)
    do {
      const next = reached[reached.length - 1]
      if (next) {
        const { id } = next.element
        let places = hidden.get(id)
        if (!places) hidden.set(id, (places = []))
        const spot = askSpot(next, screen, places)
        if (spot === undefined) continue
        if (spot) touched.add(id)
        waiting.delete(id)
        reached.pop()
      } else if (this.search) {
        if (!this.search.run(until)) break
        for (const found of this.search.found) {
          reached.push(found)
          waiting.add(found.element.id)
        }
        this.search = null
      } else if (this.way.length > 0) {
        // Those that are short and follow each other cost little more together than one of them
        const lengthOf = ({ from, to }: Stretch) => Math.hypot(to.x - from.x, to.y - from.y)
        let count = 1
        let length = lengthOf(this.way[0])
        while (count < this.way.length && (length += lengthOf(this.way[count])) <= ERASER_AT_ONCE) count++
        this.search = new Search(this.way.splice(0, count), ERASER_PX, screen, isLeft)
      } else break
    } while (performance.now() < until)
    if (touched.size > before) showDimmed()
  }

  finish(place: Release) {
    this.goTo(place, 0)
    this.close()
  }

  /** On a full board a fast eraser is let go before all of its way is looked at: that takes some more frames. */
  private close = () => {
    this.look(performance.now() + CLOSING_BUDGET_MS)
    if (this.hasMore) return void requestAnimationFrame(this.close)
    this.cancel()
    removeElements([...this.touched])
  }

  cancel() {
    erasers.delete(this)
    showDimmed()
  }
}

//
// ─── MOVING WHAT IS SELECTED ────────────────────────────────────────────────────
//

/** A text goes to what is seen under the pointer. A click on it is for changing what it says. */
export class MoveTextGesture implements Gesture {
  /** Where it is now, for whoever draws it meanwhile. */
  position: Point
  readonly element: BoardElement & { kind: 'text' }
  private readonly onClick: () => void
  private next: Place | null = null

  constructor(element: BoardElement & { kind: 'text' }, onClick: () => void) {
    this.element = element
    this.position = element.position
    this.onClick = onClick
  }

  get isMoved() {
    return this.position !== this.element.position
  }

  move(place: Place) {
    this.next = place
  }

  frame() {
    if (!this.next) return
    const hit = pickAt(this.next.x, this.next.y)
    this.next = null
    if (!hit) return
    if (!this.isMoved) setDimmed([this.element.id])
    this.position = sceneToSource(hit.point.addScaledVector(hit.normal, INK_LIFT))
  }

  finish({ isClick }: Release) {
    this.frame()
    setDimmed([])
    if (isClick) return this.onClick()
    const element = useBoard.getState().elements.get(this.element.id)
    if (element?.kind === 'text' && this.isMoved) putElement({ ...element, position: this.position })
  }

  cancel() {
    setDimmed([])
  }
}

/** A stroke that takes another form: the old one shows faintly until the release. */
abstract class ChangeGesture implements Gesture {
  protected readonly element: StrokeElement
  private readonly draft: DraftStroke
  private next: Place | null = null

  constructor(element: StrokeElement) {
    this.element = element
    this.draft = new DraftStroke(element.shape, element)
  }

  /** What the drawing becomes with the pointer here, or null when that means nothing. */
  protected abstract change(place: Place, isPreview: boolean): StrokeGeometry | null

  move(place: Place) {
    this.next = place
  }

  frame() {
    if (!this.next) return
    const changed = this.change(this.next, true)
    this.next = null
    if (!changed) return
    setDimmed([this.element.id])
    this.draft.show(changed)
  }

  finish({ x, y, isClick }: Release) {
    const { id } = this.element
    const changed = isClick ? null : this.change({ x, y }, false)
    // As it is by now: someone may have recoloured or removed it meanwhile
    const element = useBoard.getState().elements.get(id)
    if (changed && element?.kind === 'stroke') {
      const { points: _, normals: __, breaks: ___, fill: ____, ...rest } = element
      putElement({ ...rest, ...changed })
    }
    this.cancel()
  }

  cancel() {
    setDimmed([])
    this.draft.drop()
  }
}

/** From a view that is nearer to level than this the ground under the pointer is far behind what hangs in the air. */
const LEVEL_VIEW = Math.sin(THREE.MathUtils.degToRad(15))

/** The whole stroke goes over the ground with the pointer. */
export class MoveGesture extends ChangeGesture {
  private readonly anchor: THREE.Vector3
  private height: number
  /** What hangs in the air and is seen from the side, as arcs are in POV, goes sideways along this instead. */
  private readonly upright: THREE.Plane | null = null

  /** `point` is where on the ink the press was. */
  constructor(element: StrokeElement, point: THREE.Vector3, place: Place) {
    super(element)
    this.height = point.z - (element.normals ? INK_LIFT : 0)
    if (!element.normals && boardMap.ray(place.x, place.y, _ray) && Math.abs(_ray.direction.z) < LEVEL_VIEW) {
      const toward = _ray.direction.clone().setZ(0).normalize()
      this.upright = new THREE.Plane().setFromNormalAndCoplanarPoint(toward, point)
    }
    this.anchor = this.spotAt(place) ?? point
    this.height = this.anchor.z
  }

  private spotAt({ x, y }: Place): THREE.Vector3 | null {
    if (!this.upright) return floorPointAt(boardMap, x, y, this.height)
    return boardMap.ray(x, y, _ray) ? _ray.intersectPlane(this.upright, new THREE.Vector3()) : null
  }

  protected change(place: Place, isPreview: boolean) {
    const { anchor, element } = this
    const to = this.spotAt(place)
    if (!to) return null
    this.height = to.z
    const [dx, dy] = [to.x - anchor.x, to.y - anchor.y]
    if (isPreview && isLongStroke(element)) return shiftStroke(element, dx, dy, element.normals ? to.z - anchor.z : 0)
    return moveStroke(boardMap, element, { dx, dy })
  }
}

/** One end of an arrow, an arc or a sightline, or the top of an arc. */
export class HandleGesture extends ChangeGesture {
  private readonly handle: Handle
  private readonly within: number
  private level: number
  private readonly start: Place
  private readonly startTop: number

  constructor(element: StrokeElement, handle: Handle, place: Place, within: number) {
    super(element)
    this.handle = handle
    this.within = within
    this.start = place
    this.startTop = this.level = handlesOf(element).find(one => one.handle === handle)?.point.z ?? 0
  }

  protected change(place: Place, isPreview: boolean) {
    const { element, handle } = this
    if (handle === 'top') return setArcTop(element, this.topAt(place))
    if (element.shape === 'line') {
      const end = sightEndAt(place, this.within / 2)
      return end && moveSightEnd(boardMap, element, handle, end)
    }
    if (element.shape === 'arc') {
      const hit = pickAt(place.x, place.y)
      return hit && moveArcEnd(element, handle, toSource(hit.point))
    }
    const to = floorPointAt(boardMap, place.x, place.y, this.level)
    if (!to) return null
    this.level = to.z
    return stretchArrow(boardMap, element, handle, to, isPreview)
  }

  /** As far up as the pointer has gone, at the distance the top is. */
  private topAt({ y }: Place) {
    const top = handlesOf(this.element).find(({ handle }) => handle === 'top')!.point
    return this.startTop + ((this.start.y - y) * boardMap.unitsPerPixel(top)) / uprightShare(top)
  }
}

const _ray = new THREE.Ray()

/** How long an upright line looks from here, as a share of its length. From straight above it would be a point. */
const uprightShare = (point: Vec3) => {
  if (!boardMap.ray(0, 0, _ray)) return 1
  const { origin } = _ray
  const flat = Math.hypot(point.x - origin.x, point.y - origin.y)
  return Math.max(0.35, flat / Math.hypot(flat, point.z - origin.z))
}

//
// ─── POINTING ───────────────────────────────────────────────────────────────────
//

/** The laser with the button down. The controller moves it, as it does for the key. */
export class LaserGesture implements Gesture {
  place: Place

  constructor(place: Place) {
    this.place = place
  }

  move(place: Place) {
    this.place = place
  }

  frame() {}
  finish() {}
  cancel() {}
}

/** A tap for the text tool: where it ends the text begins. */
export class TextGesture implements Gesture {
  private readonly open: (place: Place) => void

  constructor(open: (place: Place) => void) {
    this.open = open
  }

  move() {}
  frame() {}

  finish(release: Release) {
    this.open(release)
  }

  cancel() {}
}
