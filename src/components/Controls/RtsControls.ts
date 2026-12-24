import * as THREE from 'three'
import keycode from 'keycode'

import { isCutAway, sceneCut } from '@board/cutState'
import { areMapTreesReady, retainMapTrees } from '@board/trees'
import { isDrawnUnder } from '@utils/raycast'

/**
 * The RTS camera: a map camera that orbits a point on the ground.
 *
 * - The orbit point stays on the map. After a pan, zoom or key move it is moved to the ground at
 *   the centre of the screen (without moving the camera), so rotating swings around what you are
 *   looking at instead of a point in the air.
 * - Dragging to pan keeps the ground you grabbed under the cursor, and zooming goes toward the
 *   cursor, the way map apps and RTS games do. Zooming out always raises the camera, so with the
 *   cursor at the horizon or on a wall it backs away from the middle of the view instead. Zooming
 *   on at the closest distance goes through a roof into the room below it.
 * - Mouse: left drag rotates, right or middle drag pans (Ctrl or Cmd swaps the two, and so does
 *   Shift while no move key is down), the wheel zooms, double-click centres on that spot.
 * - Keys (while the canvas has focus): WASD pan, Q/E turn, Shift goes faster, R resets the view.
 * - Touch: one finger rotates; two fingers pinch to zoom and drag to pan.
 * - With a drawing tool on (`pointerTool`) the left button and one finger are the tool's. The rest stays, also while
 *   something is being drawn, and the middle button rotates.
 *
 * Input moves a goal; the camera eases toward it at a rate in seconds, so it feels the same at
 * any frame rate (`smoothing` off jumps straight there).
 *
 * The world is Z-up. `phi` is the camera's angle from straight above its target (0 looks
 * straight down) and `theta` its heading around the target.
 */

type OrbitState = {
  target: THREE.Vector3
  radius: number
  theta: number
  phi: number
}

/** What a gesture holds under the pointer: the spot on the map, and where the pointer is. */
type Hold = { x: number; y: number; point: THREE.Vector3 | null }

/** A drag, or the two fingers of a pinch. `depth` is how far away the spot was when it was grabbed. */
type Grab = Hold & { depth: number }

/** A run of wheel events, or a pinch. */
type ZoomGesture = Hold & {
  /** Zooming out has moved the spot from under the pointer: about the middle of the view, or at the limits. */
  lost: boolean
  /** The way on from the closest distance: to which surface, how far, and in which direction */
  passage: { point: THREE.Vector3; direction: THREE.Vector3; left: number } | null
  /** What the closest distance has kept the gesture from zooming in: since when, and how much */
  stopped: { since: number; zoom: number } | null
}

/** Radians turned by dragging across the full height of the view, at rotate speed 1. */
const ROTATE_PER_VIEW_HEIGHT = 0.6 * 2 * Math.PI
/** How many pixels a drag has to go to turn the view: a click, a tap and the last finger of a pinch slip a little. */
const TURN_START_PIXELS = 4
/** Zoom per pixel of wheel scroll, and per pixel of trackpad pinch (sent as Ctrl + wheel). */
const WHEEL_ZOOM_PER_PIXEL = 0.002
const PINCH_ZOOM_PER_PIXEL = 0.01
/** Firefox reports a mouse wheel in lines, 3 a notch, where other browsers say 100 to 120 pixels. */
const WHEEL_LINE_PIXELS = 40
/** Keyboard pan per second, as a share of `panDepth`. */
const KEY_PAN_PER_SECOND = 0.6
/** Keyboard turn per second, in radians. */
const KEY_TURN_PER_SECOND = 1.6
const KEY_BOOST = 2.5
/** How quickly the camera catches up with its goal (per second); higher is snappier. */
const SMOOTHING_RATE = 12
/** How long a wheel gesture keeps zooming toward the point it started on, in ms. */
const WHEEL_PICK_MS = 300
/** The least `panDepth`: next to a wall or roof the keys would only crawl. */
const MIN_PAN_DEPTH = 300
/** How many times faster than the ground at the grabbed distance a drag may slide the map. */
const MAX_GRAB_SPEED = 3
/** Zooming out holds the ground under the pointer up to this many times as far away as what the view shows there. */
const MAX_HOLD_DEPTH = 2
/** The free height behind a surface that makes it a roof to zoom through, not a floor. */
const ROOM_HEIGHT = 72
/** How far away the surface behind it may be: across a building, not across the map. */
const MAX_PASSAGE = 1000
/**
 * A zoom that has stood at the closest distance for this long, in ms, and through this much more zooming in (2 wheel
 * notches) goes on through the roof: more than the end of a fast scroll, and nothing a steady one has to know about.
 */
const STOPPED_MS = 400
const STOPPED_ZOOM = 0.4
const DOWN = new THREE.Vector3(0, 0, -1)
/** As close to straight above as a pose can be and still have a heading. */
const STRAIGHT_ABOVE = 1e-6
/** How far the pointer goes, in pixels, before a drag takes the camera back from the person it follows. */
const TAKE_OVER_PX = 5
/** The mouse buttons' bits in PointerEvent.buttons, by PointerEvent.button. */
const BUTTON_BITS = [1, 4, 2]

const MOVE_KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e'])

const cloneState = (state: OrbitState): OrbitState => ({ ...state, target: state.target.clone() })

const copyState = (into: OrbitState, from: OrbitState) => {
  into.target.copy(from.target)
  into.radius = from.radius
  into.theta = from.theta
  into.phi = from.phi
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export class RtsControls extends THREE.EventDispatcher<{ change: object }> {
  object: THREE.PerspectiveCamera
  domElement: HTMLElement
  scene?: THREE.Object3D

  /** Off while something else owns the pointer (dragging a sticker). */
  enabled = true

  /** A drawing tool has the left button, one finger and the double click. */
  pointerTool = false
  /** Off while Shift means something else: a drawing tool draws straight with it. */
  boostWithShift = true

  /** Someone else's camera moves this one (followOrbit) until the user moves it. Called at that moment. */
  onTakeOver: () => void = () => {}
  private isFollowing = false

  // Settings (multipliers; 1 is the default feel)
  rotateSpeed = 1
  zoomSpeed = 1
  keyPanSpeed = 1
  smoothing = true

  minDistance = 100
  maxDistance = 10000
  /** Turning stops here. setLookAt can go straight above, where a share link would lose the heading to its rounding. */
  minPolarAngle = 0.01
  maxPolarAngle = Math.PI / 2.25

  /** Whether zooming in may go through the surface at the first point to the next one, at the second. */
  canZoomThrough: (surface: THREE.Vector3, behind: THREE.Vector3) => boolean = () => true

  /** Where the camera is looking now. Read it; move the camera with setLookAt / setOrbit. */
  readonly target = new THREE.Vector3()

  private current: OrbitState
  private goal: OrbitState
  private saved: OrbitState
  private bounds: THREE.Box2 | null = null
  /** The bounds, widened to the pose set last: a saved view may look at a point outside them. */
  private limits: THREE.Box2 | null = null

  private drag:
    | (Grab & { mode: 'rotate' | 'pan'; pointerId: number; button: number; buttons: number })
    | null = null
  private lastDownAt = -Infinity
  private touches = new Map<number, { x: number; y: number }>()
  /** How far this drag, or the finger that is down, has gone without turning the view; null once it turns. */
  private slip: { x: number; y: number } | null = null
  private pinch: (ZoomGesture & Grab & { distance: number }) | null = null
  private keys = new Set<string>()
  private wheel: (ZoomGesture & { time: number }) | null = null
  /**
   * When to move the orbit point to the ground at the centre of the view: once the view rests, or only before it is
   * turned, which keeps a pose from setLookAt as it was given. Null while it is where it belongs.
   */
  private anchorAt: 'rest' | 'turn' | null = null
  /**
   * The distance that pan speeds go by: the radius of the last pose, as zoomed since. Not the radius now, which
   * changes with every roof that anchoring puts the orbit point on.
   */
  private panDepth = 1000

  private raycaster = new THREE.Raycaster()
  private worldCache?: THREE.Object3D
  /** Picks the map only once its bounds trees are built; until then the flat ground stands in. */
  private treesReady = false
  private releaseTrees?: () => void
  private scratchCamera = new THREE.PerspectiveCamera()
  private lastTarget = new THREE.Vector3(NaN, NaN, NaN)
  private lastTheta = NaN

  constructor(object: THREE.PerspectiveCamera, domElement: HTMLElement, scene?: THREE.Object3D) {
    super()
    this.object = object
    this.domElement = domElement
    this.scene = scene
    if (scene) this.releaseTrees = retainMapTrees(scene)

    this.current = { target: new THREE.Vector3(), radius: 1000, theta: 0, phi: 1 }
    this.goal = cloneState(this.current)
    this.saved = cloneState(this.current)
    this.setLookAt(object.position, new THREE.Vector3())

    domElement.style.touchAction = 'none'
    if (domElement.tabIndex === -1) domElement.tabIndex = 0

    domElement.addEventListener('pointerdown', this.onPointerDown)
    domElement.addEventListener('pointermove', this.onPointerMove)
    domElement.addEventListener('pointerup', this.onPointerUp)
    domElement.addEventListener('pointercancel', this.onPointerUp)
    domElement.addEventListener('wheel', this.onWheel, { passive: false })
    domElement.addEventListener('dblclick', this.onDoubleClick)
    domElement.addEventListener('contextmenu', this.preventDefault)
    // No emulated mouse events, and no text selection from a long press on iOS
    domElement.addEventListener('touchstart', this.preventDefault, { passive: false })
    domElement.addEventListener('keydown', this.onKeyDown)
    domElement.addEventListener('keyup', this.onKeyUp)
    domElement.addEventListener('blur', this.onBlur)
    window.addEventListener('blur', this.onBlur)
  }

  //
  // ─── PUBLIC ─────────────────────────────────────────────────────────────────────
  //

  /** Puts the camera at `position` looking at `target`; eases there unless `immediate`. */
  setLookAt(position: THREE.Vector3, target: THREE.Vector3, immediate = true) {
    const offset = position.clone().sub(target)
    const radius = Math.max(offset.length(), 1e-3)
    this.setOrbit(
      {
        target,
        radius,
        // Exactly above there is no heading: north is up then, as in every share link made from straight above
        theta: offset.x || offset.y ? Math.atan2(offset.y, offset.x) : -Math.PI / 2,
        phi: Math.acos(clamp(offset.z / radius, -1, 1)),
      },
      immediate
    )
    this.anchorAt = 'turn'
  }

  /** Orbits `target` at `radius`, heading `theta` and angle `phi` from straight above. */
  setOrbit(orbit: OrbitState, immediate = true) {
    copyState(this.goal, orbit)
    this.widenLimits()
    this.clampState(this.goal)
    if (immediate) copyState(this.current, this.goal)
    // Ease the short way round, however often the camera was turned
    else
      this.goal.theta +=
        2 * Math.PI * Math.round((this.current.theta - orbit.theta) / (2 * Math.PI))
    this.anchorAt = null
    this.panDepth = Math.max(this.goal.radius, MIN_PAN_DEPTH)
    // What these hold is in the old view: the next move would go back there
    this.drag = this.pinch = this.wheel = null
    this.apply()
  }

  /**
   * Shows the view of another RTS camera; call it every frame. Unlike setOrbit it leaves the user's own gesture alone,
   * so that their first drag, scroll or key takes over from this view and goes on with it.
   */
  followOrbit(orbit: OrbitState) {
    this.isFollowing = true
    copyState(this.goal, orbit)
    this.widenLimits()
    this.clampState(this.goal)
    copyState(this.current, this.goal)
    this.panDepth = Math.max(orbit.radius, MIN_PAN_DEPTH)
    this.wheel = null
    this.anchorAt = 'turn'
  }

  /** The watched view stays as the user's own. */
  stopFollowing() {
    this.isFollowing = false
  }

  /** The heading and distance of the view now, for others to follow. */
  get orbit(): Readonly<OrbitState> {
    return this.current
  }

  /** Keeps the orbit point inside these x/y limits (scene coordinates); null lifts them. */
  setBounds(bounds: THREE.Box2 | null) {
    this.bounds = bounds
    this.widenLimits()
  }

  /** Remembers the current view for reset(). */
  saveState() {
    this.saved = cloneState(this.goal)
  }

  /** Goes back to the view saveState() remembered. */
  reset(immediate = false) {
    this.takeOver()
    this.setOrbit(cloneState(this.saved), immediate)
    this.anchorAt = 'turn'
  }

  /** Moves the camera toward its goal; call once a frame with the frame's duration (seconds). */
  update(delta = 1 / 60) {
    const dt = clamp(delta, 0, 0.1)
    this.buildTrees()

    if (this.enabled) this.applyKeys(dt)
    this.clampState(this.goal)

    const t = this.smoothing ? 1 - Math.exp(-SMOOTHING_RATE * dt) : 1
    const { current, goal } = this
    const { radius } = current
    current.radius = Math.exp(lerp(Math.log(radius), Math.log(goal.radius), t))
    // As far along as the distance is, or the spot under the cursor would swing away and back during a fast zoom
    const zooming = Math.abs(Math.log(radius / goal.radius)) > 1e-3
    const share = zooming ? (current.radius - radius) / (goal.radius - radius) : t
    current.target.lerp(goal.target, share)
    current.theta = lerp(current.theta, goal.theta, t)
    current.phi = lerp(current.phi, goal.phi, t)

    if (this.isSettled()) {
      copyState(current, goal)
      if (this.anchorAt === 'rest' && !this.isInteracting()) {
        this.anchorAt = this.anchor(goal) ? 'turn' : null
        copyState(current, goal)
        this.leaveHill()
      }
    }

    return this.apply()
  }

  dispose() {
    this.releaseTrees?.()
    const { domElement } = this
    domElement.removeEventListener('pointerdown', this.onPointerDown)
    domElement.removeEventListener('pointermove', this.onPointerMove)
    domElement.removeEventListener('pointerup', this.onPointerUp)
    domElement.removeEventListener('pointercancel', this.onPointerUp)
    domElement.removeEventListener('wheel', this.onWheel)
    domElement.removeEventListener('dblclick', this.onDoubleClick)
    domElement.removeEventListener('contextmenu', this.preventDefault)
    domElement.removeEventListener('touchstart', this.preventDefault)
    domElement.removeEventListener('keydown', this.onKeyDown)
    domElement.removeEventListener('keyup', this.onKeyUp)
    domElement.removeEventListener('blur', this.onBlur)
    window.removeEventListener('blur', this.onBlur)
  }

  //
  // ─── CAMERA STATE ───────────────────────────────────────────────────────────────
  //

  private positionOf(state: OrbitState, into = new THREE.Vector3()) {
    const { radius, theta, phi } = state
    return into
      .set(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi)
      )
      .add(state.target)
  }

  private widenLimits() {
    const { x, y } = this.goal.target
    this.limits = this.bounds?.clone().expandByPoint(new THREE.Vector2(x, y)) ?? null
  }

  private clampState(state: OrbitState) {
    // The camera of someone else can be nearer while it backs off for a turn (anchorToTurn)
    state.radius = clamp(state.radius, this.isFollowing ? 1 : this.minDistance, this.maxDistance)
    state.phi = clamp(state.phi, STRAIGHT_ABOVE, this.maxPolarAngle)
    if (this.limits) {
      const { min, max } = this.limits
      state.target.x = clamp(state.target.x, min.x, max.x)
      state.target.y = clamp(state.target.y, min.y, max.y)
    }
  }

  private isSettled() {
    const { current, goal } = this
    return (
      current.target.distanceToSquared(goal.target) < 0.25 &&
      Math.abs(Math.log(current.radius / goal.radius)) < 1e-3 &&
      Math.abs(current.theta - goal.theta) < 1e-4 &&
      Math.abs(current.phi - goal.phi) < 1e-4
    )
  }

  /** The user moves the camera while it follows someone: from here on it is theirs. */
  private takeOver() {
    if (!this.isFollowing) return
    this.isFollowing = false
    this.onTakeOver()
    // What a gesture took hold of belongs to an older view
    const { drag } = this
    if (drag?.mode === 'pan') {
      drag.point = this.pickGround(drag.x, drag.y, this.goal)
      drag.depth = this.depthOf(drag.point)
    } else {
      // A turn that goes on finds its orbit point anew
      this.slip = { x: 0, y: 0 }
    }
    if (this.pinch) this.startPinch()
  }

  private isInteracting() {
    return !!this.drag || this.touches.size > 0 || this.isMoving()
  }

  private isMoving() {
    for (const key of this.keys) if (MOVE_KEYS.has(key)) return true
    return false
  }

  private isClosest() {
    return this.goal.radius < this.minDistance * 1.01
  }

  /** Points the camera at the current state; true when it moved. */
  private apply() {
    const position = this.positionOf(this.current)
    if (
      position.distanceToSquared(this.object.position) < 1e-8 &&
      this.current.target.distanceToSquared(this.lastTarget) < 1e-8 &&
      this.current.theta === this.lastTheta
    ) {
      return false
    }

    this.object.up.set(0, 0, 1)
    this.object.position.copy(position)
    this.object.lookAt(this.current.target)
    this.object.updateMatrixWorld()
    this.target.copy(this.current.target)
    this.lastTarget.copy(this.current.target)
    this.lastTheta = this.current.theta
    this.dispatchEvent({ type: 'change' })
    return true
  }

  /**
   * Moves the orbit point to the ground at the centre of the view, keeping the camera where it
   * is. Skipped when that ground is out of reach or outside the limits, which would move it. When it
   * is nearer than `nearest`, the orbit point stays behind it, and the spot in view is returned.
   */
  private anchor(state: OrbitState, nearest = this.minDistance): THREE.Vector3 | null {
    const position = this.positionOf(state)
    const direction = state.target.clone().sub(position).normalize()
    const hit = this.raycastWorld(position, direction)
    if (!hit) return null

    const distance = hit.distanceTo(position)
    if (distance > this.maxDistance) return null
    if (this.limits && !this.limits.containsPoint(new THREE.Vector2(hit.x, hit.y))) return null
    if (distance < nearest) return hit.distanceTo(state.target) > 1 ? hit : null

    state.target.copy(hit)
    state.radius = distance
    return null
  }

  /** Before a turn: anchors both where the camera is and where it is heading. */
  private anchorToTurn() {
    if (!this.anchorAt) return
    const { goal, minDistance } = this
    this.anchor(this.current, 1)
    const near = this.anchor(goal)
    if (near) {
      // Around a point far behind that surface the turn would take the camera through it
      const camera = this.positionOf(goal)
      const back = camera.clone().sub(goal.target).normalize()
      const behind = this.raycastWorld(camera, back)
      const missing = minDistance - near.distanceTo(camera)
      if (!this.isClosest() && (!behind || behind.distanceTo(camera) > missing)) {
        // The camera backs off to the closest distance from it
        goal.target.copy(near)
      } else {
        // Low in a room the orbit point can be under the floor, and the turn would take the camera there
        goal.target.copy(camera).addScaledVector(back, -minDistance)
        const floor = this.raycastWorld(camera, DOWN)
        if (floor) goal.target.z = Math.max(goal.target.z, floor.z)
      }
      goal.radius = minDistance
    }
    // The turn does not get it out of a hill
    this.anchorAt = this.hillOver() ? 'rest' : null
    this.apply()
  }

  /**
   * The ground over a camera that a pan took into a hill. Surfaces are only there from the front, so the camera has
   * nothing below it then and nothing in view. Null anywhere else, such as in a room or under a bridge.
   */
  private hillOver() {
    const { goal } = this
    const position = this.positionOf(goal)
    if (this.raycastWorld(position, DOWN)) return null
    if (this.raycastWorld(position, goal.target.clone().sub(position).normalize())) return null
    position.z += this.maxDistance
    return this.intersectWorld(position, DOWN, false).pop()?.point ?? null
  }

  /** Raises a camera that has come to rest inside a hill to as high over it as the view is zoomed out. */
  private leaveHill() {
    const { goal } = this
    const ground = this.hillOver()
    if (!ground) return
    const height = Math.min(goal.radius, this.panDepth) * Math.cos(goal.phi)
    goal.target.z += ground.z + height - this.positionOf(goal).z
    this.anchorAt = 'rest'
    // Other ground is under the pointer now
    this.wheel = null
  }

  //
  // ─── PICKING ────────────────────────────────────────────────────────────────────
  //

  private findWorld() {
    if (!this.worldCache?.parent) {
      this.worldCache = this.scene?.getObjectByName('world')
      this.treesReady = false
    }
    return this.worldCache
  }

  /** The map's bounds trees are built a few ms a frame by their one owner; until all are there the flat ground stands in. */
  private buildTrees() {
    this.treesReady = !!this.findWorld() && areMapTreesReady()
  }

  private intersectWorld(origin: THREE.Vector3, direction: THREE.Vector3, firstHitOnly: boolean) {
    const world = this.findWorld()
    if (!world || !this.treesReady) return []

    this.raycaster.set(origin, direction)
    this.raycaster.near = 0
    this.raycaster.far = this.maxDistance * 2
    // The camera looks through what the user has cut away
    const isCut = sceneCut.current !== null
    this.raycaster.firstHitOnly = firstHitOnly && !isCut
    return this.raycaster
      .intersectObject(world, true)
      .filter(({ object, point }) => isDrawnUnder(object, world) && !(isCut && isCutAway(point)))
  }

  private raycastWorld(origin: THREE.Vector3, direction: THREE.Vector3) {
    return this.intersectWorld(origin, direction, true)[0]?.point.clone() ?? null
  }

  /** The ray under a screen position, from the camera as it would be in `state`. */
  private rayAt(clientX: number, clientY: number, state: OrbitState) {
    const rect = this.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null

    const camera = this.scratchCamera
    camera.copy(this.object, false)
    this.positionOf(state, camera.position)
    camera.up.set(0, 0, 1)
    camera.lookAt(state.target)
    camera.updateMatrixWorld()

    const pointer = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    )
    this.raycaster.setFromCamera(pointer, camera)
    return this.raycaster.ray.clone()
  }

  /**
   * Where a ray from the screen meets the flat ground at `height`, if it does within reach. Rays
   * close to the horizon don't count: there a few pixels span thousands of units.
   */
  private planeAt(clientX: number, clientY: number, state: OrbitState, height: number) {
    const ray = this.rayAt(clientX, clientY, state)
    if (!ray || ray.direction.z > -0.05) return null
    const distance = (height - ray.origin.z) / ray.direction.z
    if (distance <= 0 || distance > this.maxDistance) return null
    return ray.at(distance, new THREE.Vector3())
  }

  /** The map under a screen position, or the flat ground at the target's height. */
  private pickGround(clientX: number, clientY: number, state: OrbitState) {
    const ray = this.rayAt(clientX, clientY, state)
    if (!ray) return null
    return (
      this.raycastWorld(ray.origin, ray.direction) ??
      this.planeAt(clientX, clientY, state, state.target.z)
    )
  }

  //
  // ─── MOVES ──────────────────────────────────────────────────────────────────────
  //

  private rotateBy(dx: number, dy: number) {
    const { slip } = this
    if (slip) {
      // Once it is a turn, it makes up for what was held back
      dx = slip.x += dx
      dy = slip.y += dy
      if (Math.hypot(dx, dy) < TURN_START_PIXELS) return
      this.slip = null
      this.anchorToTurn()
    }
    const height = this.domElement.clientHeight || 1
    const speed = (ROTATE_PER_VIEW_HEIGHT * this.rotateSpeed) / height
    this.goal.theta -= dx * speed
    this.goal.phi = clamp(this.goal.phi - dy * speed, this.minPolarAngle, this.maxPolarAngle)
  }

  /** Slides the view across the map. What a gesture holds goes along, so that it is still what is under the pointer. */
  private slide(x: number, y: number) {
    const { target } = this.goal
    const step = target.clone()
    target.x += x
    target.y += y
    this.clampState(this.goal)
    step.subVectors(target, step)
    for (const hold of [this.drag, this.pinch, this.wheel]) hold?.point?.add(step)
    this.anchorAt = 'rest'
  }

  /**
   * Slides the map with the pointer, so that the ground it grabbed stays under it. Toward the horizon a pixel spans
   * thousands of units; there the map falls behind, and the pointer holds the ground that is under it by then.
   */
  private panTo(grab: Grab, x: number, y: number) {
    const [dx, dy] = [x - grab.x, y - grab.y]
    Object.assign(grab, { x, y })

    const { point } = grab
    const hit = point && this.planeAt(x, y, this.goal, point.z)
    if (point && hit) {
      const depth = Math.max(grab.depth, this.panDepth)
      const most = Math.hypot(dx, dy) * depth * this.unitsPerPixel() * MAX_GRAB_SPEED
      const step = point.clone().sub(hit).clampLength(0, most)
      this.slide(step.x, step.y)
    } else {
      const { theta } = this.goal
      const scale = this.panDepth * this.unitsPerPixel()
      // Drag right: the map follows, so the camera goes left. Drag down: the camera goes forward.
      this.slide(
        (Math.sin(theta) * dx - Math.cos(theta) * dy) * scale,
        (-Math.cos(theta) * dx - Math.sin(theta) * dy) * scale
      )
    }
    this.regrab(grab)
  }

  /** Holds the ground that is under the pointer now, at the height of what was held. */
  private regrab(grab: Grab) {
    const height = (grab.point ?? this.goal.target).z
    grab.point = this.planeAt(grab.x, grab.y, this.goal, height) ?? grab.point
  }

  /** What a pixel spans across the view, per unit of distance. */
  private unitsPerPixel() {
    const height = this.domElement.clientHeight || 1
    return (2 * Math.tan(THREE.MathUtils.degToRad(this.object.fov / 2))) / height
  }

  /** How far the near plane reaches below the camera. */
  private nearPlaneDrop() {
    const { near, fov } = this.object
    const { phi } = this.goal
    return near * (Math.cos(phi) + Math.tan(THREE.MathUtils.degToRad(fov / 2)) * Math.sin(phi))
  }

  /**
   * What zooming out keeps under the pointer: the ground there, at the orbit point's height. The camera then always
   * rises, and the orbit point stays on the ground. About a wall higher than the camera it would sink under the map.
   * Null for the middle of the view: at the horizon, and where that ground is far behind what is under the pointer.
   */
  private groundUnder({ x, y, point }: ZoomGesture) {
    const ground = this.planeAt(x, y, this.goal, this.goal.target.z)
    const reach = MAX_HOLD_DEPTH * Math.max(this.goal.radius, this.depthOf(point))
    return this.depthOf(ground) < reach ? ground : null
  }

  /** Scales the distance by `factor`, keeping `point` (if any) where it is on screen. */
  private zoomAt(point: THREE.Vector3 | null, factor: number) {
    const radius = clamp(this.goal.radius * factor, this.minDistance, this.maxDistance)
    const scale = radius / this.goal.radius
    if (scale === 1) return
    if (point) this.goal.target.sub(point).multiplyScalar(scale).add(point)
    this.goal.radius = radius
    const depth = this.depthOf(point) || radius
    this.panDepth = Math.max(
      clamp(this.panDepth * scale, Math.min(depth, radius), Math.max(depth, radius)),
      MIN_PAN_DEPTH
    )
    this.anchorAt = 'rest'
  }

  private startZoom(x: number, y: number): ZoomGesture {
    const point = this.pickGround(x, y, this.goal)
    const gesture: ZoomGesture = { x, y, point, lost: false, passage: null, stopped: null }
    if (this.isClosest()) this.findPassage(gesture)
    return gesture
  }

  /**
   * The orbit point is on the nearest surface, so zooming in ends in front of every roof. This is
   * the way on from there: to the next surface with free space in front of it, if there is one.
   */
  private findPassage(gesture: ZoomGesture) {
    const ray = this.rayAt(gesture.x, gesture.y, this.goal)
    if (!ray) return
    let surface: THREE.Vector3 | null = null
    let passed = 0
    for (const { distance, point } of this.intersectWorld(ray.origin, ray.direction, false)) {
      if (surface && distance > MAX_PASSAGE) return
      if (distance < this.minDistance * 1.1) surface = point
      else if (
        distance - passed > ROOM_HEIGHT &&
        (!surface || this.canZoomThrough(surface, point))
      ) {
        const { direction } = ray
        let left = distance - this.minDistance
        const floor = this.raycastWorld(ray.at(distance - 1, new THREE.Vector3()), DOWN)
        if (floor && direction.z < 0) {
          // On a floor the camera stops as high as it stands over the orbit point, which goes along
          let height = this.minDistance * Math.cos(this.goal.phi)
          const above = point.z - floor.z
          // Toward the foot of a wall it stops before the near plane cuts the floor there
          if (above >= 2) height = this.nearPlaneDrop() + 1 - above
          left = Math.min(left, distance - height / -direction.z)
        }
        if (surface) left = Math.max(left, passed + ROOM_HEIGHT / 4)
        if (left > 1) {
          gesture.passage = { point, direction, left }
          return
        }
        surface = point
      }
      passed = distance
    }
  }

  private zoomBy(gesture: ZoomGesture, factor: number) {
    const zoom = -Math.log(factor)
    if (zoom <= 0 || !this.isClosest()) {
      gesture.passage = gesture.stopped = null
      if (zoom > 0 && gesture.lost) {
        gesture.point = this.pickGround(gesture.x, gesture.y, this.goal)
        gesture.lost = false
      }
      const point = zoom > 0 ? gesture.point : this.groundUnder(gesture)
      this.zoomAt(point, factor)
      const { target } = this.goal
      const { x, y } = target
      this.clampState(this.goal)
      if (zoom < 0 && (!point || target.x !== x || target.y !== y)) gesture.lost = true
      return
    }

    if (!gesture.passage) {
      const now = performance.now()
      const stopped = (gesture.stopped ??= { since: now, zoom: 0 })
      stopped.zoom += zoom
      if (now - stopped.since < STOPPED_MS || stopped.zoom < STOPPED_ZOOM) return
      gesture.stopped = null
      this.findPassage(gesture)
    }

    const { passage } = gesture
    if (!passage) return
    gesture.point = passage.point
    const step = Math.min(passage.left, zoom * 2 * this.minDistance)
    this.goal.target.addScaledVector(passage.direction, step)
    passage.left -= step
    if (passage.left <= 0) gesture.passage = null
    this.anchorAt = 'rest'
  }

  private applyKeys(dt: number) {
    if (this.keys.size === 0) return
    const has = (key: string) => (this.keys.has(key) ? 1 : 0)
    const forward = has('w') - has('s')
    const right = has('d') - has('a')
    // Q swings the camera left around the target (the map turns right), as in most RTS games.
    const turn = has('e') - has('q')
    const boost = this.boostWithShift && this.keys.has('shift') ? KEY_BOOST : 1

    if (forward || right) {
      const { theta } = this.goal
      const step =
        (KEY_PAN_PER_SECOND * this.panDepth * this.keyPanSpeed * boost * dt) /
        Math.hypot(forward, right)
      // Facing the target: forward is away from the camera, right is forward × up.
      this.slide(
        (-Math.cos(theta) * forward - Math.sin(theta) * right) * step,
        (-Math.sin(theta) * forward + Math.cos(theta) * right) * step
      )
    }

    if (turn) {
      this.goal.theta += turn * KEY_TURN_PER_SECOND * this.rotateSpeed * boost * dt
      this.goal.phi = Math.max(this.goal.phi, this.minPolarAngle)
      // Other ground is under the pointer now
      this.wheel = null
      if (this.drag?.mode === 'pan') this.regrab(this.drag)
    }
  }

  //
  // ─── EVENTS ─────────────────────────────────────────────────────────────────────
  //

  private onPointerDown = (event: PointerEvent) => {
    if (!this.enabled) return
    const isTool = this.pointerTool && event.button === 0
    if (isTool && event.pointerType !== 'touch') return
    this.lastDownAt = performance.now()

    if (event.pointerType === 'touch') {
      // The first finger: none that was missed on its way out is still there
      if (event.isPrimary) this.touches.clear()
      this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      this.slip = { x: 0, y: 0 }
      if (this.touches.size === 2) this.startPinch()
      return
    }

    if (this.drag || !BUTTON_BITS[event.button]) return
    event.preventDefault()
    this.domElement.focus({ preventScroll: true })
    // Keeps the drag going outside the canvas; it can throw for a pointer that is already gone.
    try {
      this.domElement.setPointerCapture(event.pointerId)
    } catch {}

    this.startDrag(event, event.button)
  }

  private startDrag(event: PointerEvent, button: number) {
    const { pointerId, clientX: x, clientY: y } = event
    // Shift swaps the buttons, but not in flight, where it is the boost
    const swap = event.ctrlKey || event.metaKey || (event.shiftKey && !this.isMoving())
    // The left button that turns the view belongs to a tool then, so the middle one does it
    const pans = button === 0 || (button === 1 && this.pointerTool) ? swap : !swap
    const mode = pans ? 'pan' : 'rotate'
    this.slip = { x: 0, y: 0 }

    const buttons = event.buttons || BUTTON_BITS[button]
    const point = mode === 'pan' ? this.pickGround(x, y, this.goal) : null
    this.drag = { mode, pointerId, button, buttons, x, y, point, depth: this.depthOf(point) }
  }

  private depthOf(point: THREE.Vector3 | null) {
    return point ? this.positionOf(this.goal).distanceTo(point) : 0
  }

  private onPointerMove = (event: PointerEvent) => {
    if (!this.enabled) return

    if (event.pointerType === 'touch') {
      const previous = this.touches.get(event.pointerId)
      if (!previous) return
      const next = { x: event.clientX, y: event.clientY }
      if (this.isFollowing && !(this.touches.size === 1 && this.pointerTool)) {
        // A finger that only rests on the screen does not end the following
        if (Math.hypot(next.x - previous.x, next.y - previous.y) < TAKE_OVER_PX) return
        this.takeOver()
      }
      this.touches.set(event.pointerId, next)

      if (this.touches.size === 1 && !this.pointerTool) {
        this.rotateBy(next.x - previous.x, next.y - previous.y)
      }
      const { pinch } = this
      if (this.touches.size === 2 && pinch) {
        const { x, y, distance } = this.pinchPoints()
        this.zoomBy(pinch, (pinch.distance / distance) ** this.zoomSpeed)
        pinch.distance = distance
        this.panTo(pinch, x, y)
      }
      return
    }

    const { drag } = this
    const { clientX: x, clientY: y, buttons } = event
    if (!drag && this.pointerTool && buttons & 1 && buttons & ~1) {
      // The tool took the press, and a second button of the same mouse only shows in the moves
      return this.startDrag(event, BUTTON_BITS.findIndex((bit, i) => i > 0 && buttons & bit))
    }
    if (!drag || drag.pointerId !== event.pointerId) return
    // Released where the canvas did not hear of it, such as in a system dialog
    if (!buttons) return this.onPointerUp(event)

    // While a button is down, another one only sends a pointermove: the drag goes on with the one pressed last
    if (buttons !== drag.buttons) {
      // The left button is the tool's, also when it goes down during a drag of the camera
      const isOurs = (index: number) => !(this.pointerTool && index === 0)
      const added = BUTTON_BITS.findIndex((bit, i) => isOurs(i) && buttons & bit & ~drag.buttons)
      const held = BUTTON_BITS.findIndex((bit, i) => isOurs(i) && buttons & bit)
      drag.buttons = buttons
      if (added >= 0) return this.startDrag(event, added)
      if (!(buttons & BUTTON_BITS[drag.button])) {
        if (held >= 0) return this.startDrag(event, held)
        // Only the tool's button is left, and with it the capture of the pointer
        this.drag = null
        return
      }
    }

    if (this.isFollowing) {
      // A click that slips a little is no wish to leave
      if (Math.hypot(x - drag.x, y - drag.y) < TAKE_OVER_PX) return
      this.takeOver()
    }
    if (drag.mode === 'pan') return this.panTo(drag, x, y)
    this.rotateBy(x - drag.x, y - drag.y)
    Object.assign(drag, { x, y })
  }

  private onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      if (!this.touches.delete(event.pointerId)) return
      this.pinch = null
      // The finger that stays goes on turning the view
      this.slip = { x: 0, y: 0 }
      if (this.touches.size === 2) this.startPinch()
      return
    }

    if (!this.drag || this.drag.pointerId !== event.pointerId) return
    try {
      this.domElement.releasePointerCapture(event.pointerId)
    } catch {}
    this.drag = null
  }

  private pinchPoints() {
    const [a, b] = [...this.touches.values()]
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    }
  }

  private startPinch() {
    const { x, y, distance } = this.pinchPoints()
    const zoom = this.startZoom(x, y)
    this.pinch = { ...zoom, distance, depth: this.depthOf(zoom.point) }
  }

  private onWheel = (event: WheelEvent) => {
    if (!this.enabled) return
    event.preventDefault()

    // Before deltaY: Firefox turns lines into its own, fewer pixels for a page that reads that first
    const { deltaMode } = event
    const unit =
      deltaMode === 1 ? WHEEL_LINE_PIXELS : deltaMode === 2 ? this.domElement.clientHeight : 1
    // Shift, which speeds up the keys, makes a mouse wheel scroll sideways
    const pixels = (event.deltaY || (event.shiftKey ? event.deltaX : 0)) * unit
    if (!pixels) return
    this.takeOver()
    const rate = event.ctrlKey ? PINCH_ZOOM_PER_PIXEL : WHEEL_ZOOM_PER_PIXEL
    const factor = Math.exp(clamp(pixels * rate * this.zoomSpeed, -1, 1))

    // Picking the map is the costly part, so a run of wheel events keeps the first pick: zooming
    // about that point leaves it under the cursor.
    const now = performance.now()
    let { wheel } = this
    if (
      !wheel ||
      now - wheel.time > WHEEL_PICK_MS ||
      Math.abs(wheel.x - event.clientX) > 3 ||
      Math.abs(wheel.y - event.clientY) > 3
    ) {
      const { clientX: x, clientY: y } = event
      this.wheel = wheel = { time: now, ...this.startZoom(x, y) }
    }
    wheel.time = now

    this.zoomBy(wheel, factor)
  }

  private onDoubleClick = (event: MouseEvent) => {
    // A double-click on a sticker is not for the camera: Stickers takes its presses before they get here
    if (!this.enabled || this.pointerTool || performance.now() - this.lastDownAt > 1000) return
    this.takeOver()
    const point = this.pickGround(event.clientX, event.clientY, this.goal)
    if (!point) return
    this.goal.target.copy(point)
    this.wheel = null
    this.anchorAt = 'rest'
  }

  private preventDefault = (event: Event) => event.preventDefault()

  private onKeyDown = (event: KeyboardEvent) => {
    // Ctrl+D, Cmd+R and so on belong to the browser. macOS sends no keyup for a letter released under Cmd, so
    // whatever is held then counts as released
    if (event.ctrlKey || event.metaKey || event.altKey) return this.keys.clear()
    if (!this.enabled) return
    if (event.shiftKey) this.keys.add('shift')
    else this.keys.delete('shift')

    const key = keycode(event)
    if (MOVE_KEYS.has(key)) {
      this.takeOver()
      if ((key === 'q' || key === 'e') && !event.repeat) this.anchorToTurn()
      this.keys.add(key)
      event.preventDefault()
    } else if (key === 'r' && !event.repeat) {
      this.reset()
      event.preventDefault()
    }
  }

  private onKeyUp = (event: KeyboardEvent) => {
    this.keys.delete(keycode(event))
    if (!event.shiftKey) this.keys.delete('shift')
  }

  private onBlur = () => {
    this.keys.clear()
  }
}
