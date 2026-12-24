import type { RootState } from '@react-three/fiber'
import type { Vector3Like } from 'three'

import { isInSession, selectSelf, useLive } from '@live/store'
import { BOARD_LIMITS, parseText, type BoardElement, type TextElement } from '@live/shared/board'
import { getState, useInstance, useStore } from '@zus/store'

import { clearCut, deepenCut, moveCutBy, openCutUnder, stepBackCut } from '../cut'
import { addPing, lasers, moveLaser, outbox } from '../drafts'
import { canChange, putElement } from '../edit'
import { boardMap, canvasPoint, pickAt, ringTargetAt } from '../pick'
import { momentOpacity } from '../moments'
import { canDrawOnMap, currentBoardMap, sceneToSource } from '../scene'
import { getActiveTool, getCut, useBoard, type BoardState, type BoardTool } from '../store'
import { inkStart } from '../stroke/builder'
import { INK_LIFT } from '../stroke/path'
import { openTextField, type OpenTextField } from '../ui/TextField'
import { cameraControls, ViewWatch } from './camera'
import { begin, keepText, type Begun } from './drafting'
import {
  CircleGesture,
  EndsGesture,
  ERASER_PX,
  eraseCost,
  EraseGesture,
  HandleGesture,
  InkGesture,
  LaserGesture,
  MoveGesture,
  MoveTextGesture,
  TextGesture,
  type Gesture,
} from './gestures'
import { holdDemo, releaseDemo } from './hold'
import { cutKey } from './keys'
import { ToolMarks, type Ring } from './marks'
import { tell, whyNoMap, whyNotDraw } from './notes'
import { isSceneCanvas, pointer } from './pointer'
import { togglePin } from './recent'
import { handlesOf, moveStroke, restackPoint } from './reshape'
import { aimPlace, Screen, type Place } from './screen'
import { HALF_UNITS, reachedAlong, seenPlayerAt, spotAt, type Spot } from './spots'
import { laserKey, type Toolbox } from './toolbox'
import { checkTrace, endTrace, setTraceSeconds } from './trace'

//
// ─── THE POINTER ON THE MAP ─────────────────────────────────────────────────────
//
// Decides what a press is for: a tool, a drawing to select or move, a ping, or the camera. The tools
// themselves are in gestures.ts. Works on plain events and in the frame loop, without React: nothing
// renders while someone draws.
//

/** A press that stays this near is a click, in pixels. A finger is less steady than a mouse. */
const CLICK_PX = 5
const TAP_PX = 10
/** How far off a player, a kit or a drawing a click may be. */
const AIM_PX = 24
const PLAYER_PX = 6
const FINGER_AIM_PX = 28
/** The ring around a player who can be traced or looked through. */
const PLAYER_RADIUS = 34
const SELECT_PX = 7
const FINGER_SELECT_PX = 16
const HANDLE_REACH_PX = 13
const FINGER_HANDLE_REACH_PX = 24
/** Holding a finger still for this long pings. */
const LONG_PRESS_MS = 500
/** A tap that selects is shorter. */
const TAP_MS = 400
/** One notch of the wheel moves the cut by this much. */
const CUT_STEP = 16
const WHEEL_NOTCH = 100
/** What was asked for while the map is loading is still done this long after. */
const WAIT_FOR_MAP_MS = 8000
/** And a press on it waits this long: someone who gets no line begins another one. */
const WAIT_FOR_PRESS_MS = 1000

const DRAWING_TOOLS: ReadonlySet<BoardTool> = new Set(['arrow', 'arc', 'pen', 'sightline', 'circle', 'area', 'text'])
const UP = { x: 0, y: 0, z: 1 }

const svgCursor = (radius: number) => {
  const size = radius * 2 + 4
  const circle = (stroke: string, width: number) =>
    `<circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="${stroke}" stroke-width="${width}"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${circle('black', 3)}${circle('white', 1.5)}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${size / 2} ${size / 2}, crosshair`
}
const ERASER_CURSOR = svgCursor(ERASER_PX)

type Press = {
  pointerId: number
  isTouch: boolean
  start: Place
  at: Place
  hasMoved: boolean
  /** Another button of the mouse is down, which moves the camera. */
  isDragging: boolean
  /** It is, or was until the view comes to rest: the map goes along with the pointer, and the tool waits. */
  isCarried: boolean
  gesture: Gesture
  within: number
  /** Whether the press pauses the demo. With a finger only once it is no pinch. */
  holds: boolean
  controls?: { boostWithShift?: boolean }
}

/** A press that is the camera's unless it turns out to be a click. */
type Tap = { pointerId: number; isTouch: boolean; start: Place; at: number; button: number; spotId?: string }

/** What is on screen, and through whose eyes. */
const sceneNow = () => {
  const { map, controls } = getState().scene
  const { parsedDemo, focusedObject, povCameraOverride } = useInstance.getState()
  // The override is the chase camera, or the one of the dead
  const eyes = controls.mode === 'pov' ? `${focusedObject?.userData?.entityId} ${povCameraOverride?.uuid}` : ''
  return { map, demo: parsedDemo?.id, view: `${controls.mode} ${eyes}` }
}

export class ToolController implements Toolbox {
  readonly marks = new ToolMarks()
  private readonly canvas: HTMLCanvasElement
  private readonly screen = new Screen()
  private readonly view = new ViewWatch()

  private press: Press | null = null
  /** A sightline with one end, waiting for the other. */
  private waiting: Gesture | null = null
  private tap: Tap | null = null
  /** A press that came before the map could be searched, with what its pointer has done since. */
  private early: PointerEvent[] = []
  private longPress: ReturnType<typeof setTimeout> | undefined
  /** Fingers on the scene. */
  private readonly fingers = new Set<number>()
  /** Someone draws with a pen: their fingers are for the camera. */
  private hasStylus = false
  private textField: (OpenTextField & { spot: Ring }) | null = null

  /** Buttons of the mouse that move the camera are down. */
  private isDragging = false
  private isRingStale = true
  private laserPlace: Place | null = null
  private wheel = 0
  private later: { run: () => void; until: number } | null = null
  private handled: BoardElement | undefined
  private scene = sceneNow()
  private readonly stops: (() => void)[] = []

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    // Captured, so that a press on a drawing is taken before the camera gets it
    this.listen(window, 'pointerdown', this.onPointerDown)
    this.listen(window, 'pointermove', this.onPointerMove)
    this.listen(window, 'pointerup', this.onPointerUp)
    this.listen(window, 'pointercancel', this.onPointerCancel)
    this.listen(window, 'wheel', this.onWheel, { passive: false })
    this.listen(window, 'keydown', this.onShift)
    this.listen(window, 'keyup', this.onShift)
    this.listen(window, 'blur', this.onLostFocus)
    this.listen(document, 'visibilitychange', this.onLostFocus)
    this.stops.push(useBoard.subscribe(this.onBoard))
    this.stops.push(useStore.subscribe(this.onScene), useInstance.subscribe(this.onScene))
    this.showCursor()
  }

  private listen<E extends Event>(
    target: EventTarget,
    type: string,
    listener: (event: E) => void,
    options: AddEventListenerOptions = {}
  ) {
    const all = { capture: true, ...options }
    target.addEventListener(type, listener as EventListener, all)
    this.stops.push(() => target.removeEventListener(type, listener as EventListener, all))
  }

  dispose() {
    this.stops.forEach(stop => stop())
    this.dropAll()
    clearTimeout(this.longPress)
    this.canvas.style.cursor = ''
    this.marks.dispose()
  }

  //
  // ─── EACH FRAME ─────────────────────────────────────────────────────────────────
  //

  update({ camera, size, gl }: RootState, delta: number) {
    const hasViewMoved = this.view.hasMoved(camera)
    const { bounds } = getState().scene
    if (this.later) this.runLater()
    if (this.early.length > 0) this.takeEarly()

    const { press, waiting } = this
    if (press) {
      if (press.isCarried) this.carryPress(press, hasViewMoved)
      else if (hasViewMoved) this.slidePress(press)
      if (!press.isCarried) press.gesture.frame(delta * 1000, hasViewMoved)
    } else if (waiting) {
      if (hasViewMoved && pointer.isOnScene) waiting.move(aimPlace())
      waiting.frame(delta * 1000, hasViewMoved)
    }
    this.moveLaser(hasViewMoved)
    this.showRing(hasViewMoved)
    this.showHandles()
    const moving = press?.gesture instanceof MoveTextGesture && press.gesture.isMoved ? press.gesture : null
    this.marks.setText(moving && { ...moving.element, position: moving.position })
    if (this.textField) {
      const { x, y, z } = this.textField.spot.point
      this.textField.moveTo(this.screen.read() ? this.screen.project({ x, y, z }) : null)
    }
    this.marks.update(bounds.min, size, gl.getPixelRatio())
  }

  /** The ring lies where the ink will land. One look at the map a frame at most, and none while the pointer rests. */
  private showRing(hasViewMoved: boolean) {
    if (this.textField) return this.marks.setRing(this.textField.spot)
    const tool = getActiveTool()
    const isHidden =
      !tool ||
      !DRAWING_TOOLS.has(tool) ||
      this.press !== null ||
      this.isDragging ||
      hasViewMoved ||
      !pointer.isOnScene ||
      document.pointerLockElement !== null
    if (isHidden) {
      this.isRingStale = true
      this.marks.setRing(null)
      return
    }
    if (!this.isRingStale || whyNoMap()) return
    this.isRingStale = false
    this.marks.setRing(this.ringAt(aimPlace(), tool))
  }

  private ringAt(place: Place, tool: BoardTool): Ring | null {
    const { blocked, color, width, isPinning, depth } = useBoard.getState()
    const look = { color, canDraw: blocked === null, half: HALF_UNITS[width], isPinning }
    const around = (point: Vector3Like, radius: number): Ring => {
      const [x, y, z] = sceneToSource(point)
      return { ...look, point: { x, y, z }, normal: UP, radius }
    }

    if (tool === 'circle') {
      const target = ringTargetAt(place.x, place.y, AIM_PX)
      if (target) return around(target.position, target.radius)
    }
    if (tool === 'arrow' || tool === 'sightline') {
      const player = seenPlayerAt(place, this.reachOf(tool, false))
      if (player) return around(player.feet, PLAYER_RADIUS)
    }
    if (tool === 'arrow' || tool === 'pen' || tool === 'area' || tool === 'circle') {
      const start = inkStart(boardMap, place.x, place.y, tool, tool === 'circle' ? 'floor' : depth)
      return start && { ...look, point: start.point, normal: start.normal }
    }
    return this.spotOnMap(place, { ...look, half: tool === 'text' ? 0 : look.half })
  }

  private spotOnMap({ x, y }: Place, look: Omit<Ring, 'point' | 'normal'>): Ring | null {
    const hit = pickAt(x, y)
    if (!hit) return null
    const [px, py, pz] = sceneToSource(hit.point)
    return { ...look, point: { x: px, y: py, z: pz }, normal: hit.normal }
  }

  private showHandles() {
    const { elements, selectedId } = useBoard.getState()
    const selected = selectedId && !getActiveTool() && !this.press ? elements.get(selectedId) : undefined
    const shown = selected && momentOpacity(selected.moment) > 0 && canChange(selected) ? selected : undefined
    if (shown === this.handled) return
    this.handled = shown
    this.marks.setHandles(shown?.kind === 'stroke' ? handlesOf(shown).map(({ point }) => point) : [])
  }

  private showCursor() {
    const { blocked } = useBoard.getState()
    const tool = getActiveTool()
    this.canvas.style.cursor =
      !tool || tool === 'screen'
        ? ''
        : tool === 'laser'
          ? 'crosshair'
          : blocked
            ? 'not-allowed'
            : tool === 'eraser'
              ? ERASER_CURSOR
              : 'crosshair'
  }

  //
  // ─── PRESS AND RELEASE ──────────────────────────────────────────────────────────
  //

  private onPointerDown = (event: PointerEvent) => {
    if (!isSceneCanvas(event.target)) return
    const isTouch = event.pointerType === 'touch'
    if (isTouch) {
      // The palm next to a stylus that draws
      if (this.press && !this.press.isTouch) return event.stopImmediatePropagation()
      if (event.isPrimary) this.fingers.clear()
      this.fingers.add(event.pointerId)
      // Two fingers move the camera
      if (this.fingers.size > 1) {
        this.interrupt()
        this.forgetTap()
        return
      }
    }
    if (useInstance.getState().mapCenterPickerActive || getState().drawing.stickerDrag.active) return

    const tool = getActiveTool()
    if (event.pointerType === 'pen') this.takeStylus()
    if (this.hasStylus && tool && tool !== 'screen') {
      const controls = cameraControls()
      // In free flight a finger has nothing to move
      if (controls?.name === 'rts' && !this.press) controls.pointerTool = !isTouch
      if (isTouch) return
    }

    const place = document.pointerLockElement ? aimPlace() : canvasPoint(event)
    if (event.button === 1) {
      this.tap = { pointerId: event.pointerId, isTouch, start: place, at: performance.now(), button: 1 }
      return
    }
    if (event.button !== 0 || this.press || this.early.length > 0) return
    if (tool === 'screen') return
    if (tool) this.pressTool(event, place, tool)
    else if (!document.pointerLockElement) this.pressScene(event, place)
  }

  /** What is on the screen already when a stylus comes down for the first time is no finger that draws, but the palm. */
  private takeStylus() {
    this.hasStylus = true
    if (this.press?.isTouch) this.cancelPress(this.press)
    if (this.early[0]?.pointerType === 'touch') this.early = []
  }

  private pressTool(event: PointerEvent, place: Place, tool: BoardTool) {
    // Or a phone would send a mouse press after the release, which takes the focus from a text field
    if (event.pointerType === 'touch') event.preventDefault()
    if (this.textField) {
      // This press ends the text and begins no other
      this.textField.keep()
      return
    }
    const reason = tool === 'laser' ? whyNoMap() : whyNotDraw()
    if (reason) {
      // The map of the first use answers in a moment: the press waits for that
      if (!useBoard.getState().blocked && canDrawOnMap()) this.early = [event]
      else tell(reason)
      return
    }

    const isTouch = event.pointerType === 'touch'
    const holds = DRAWING_TOOLS.has(tool)
    if (holds && !isTouch) holdDemo()
    if (holds) endTrace()
    const waiting = this.waiting
    this.waiting = null
    waiting?.move(place)
    this.startPress(event, place, waiting ?? this.gestureOf(tool, place, isTouch), this.reachOf(tool, isTouch), holds)
  }

  private gestureOf(tool: BoardTool, place: Place, isTouch: boolean): Gesture {
    switch (tool) {
      case 'arc':
        return new EndsGesture('arc', place, 0)
      case 'sightline':
        return new EndsGesture('line', place, this.reachOf(tool, isTouch))
      case 'circle':
        return new CircleGesture(place)
      case 'text': {
        const begun = begin()
        return new TextGesture(spot => this.openText(spot, begun))
      }
      case 'eraser':
        return new EraseGesture(place, this.screen)
      case 'laser':
        return new LaserGesture(place)
      case 'pen':
      case 'area':
        return new InkGesture(tool, place, useBoard.getState().depth)
      default:
        return new InkGesture('arrow', place, useBoard.getState().depth)
    }
  }

  /** How far off its target a click with a tool may be. */
  private reachOf(tool: BoardTool, isTouch: boolean) {
    return isTouch ? FINGER_AIM_PX : tool === 'circle' ? AIM_PX : PLAYER_PX
  }

  private startPress(event: PointerEvent, place: Place, gesture: Gesture, within: number, holds = false) {
    const controls = cameraControls()
    if (controls) controls.boostWithShift = false
    gesture.setShift?.(event.shiftKey)
    this.press = {
      pointerId: event.pointerId,
      isTouch: event.pointerType === 'touch',
      start: place,
      at: place,
      hasMoved: false,
      isCarried: false,
      isDragging: false,
      gesture,
      within,
      holds,
      controls,
    }
    this.canvas.focus({ preventScroll: true })
    // Goes on outside the canvas. It throws for a pointer that is gone already.
    try {
      this.canvas.setPointerCapture(event.pointerId)
    } catch {}
  }

  private movePress(press: Press, place: Place) {
    press.at = place
    if (!press.hasMoved) {
      const travel = Math.hypot(place.x - press.start.x, place.y - press.start.y)
      if (travel < (press.isTouch ? TAP_PX : CLICK_PX)) return
      press.hasMoved = true
      if (press.isTouch && press.holds) holdDemo()
    }
    press.gesture.move(place)
  }

  /** Under a camera that moves, a resting pointer is somewhere else on the map. */
  private slidePress(press: Press, wasCarried = false) {
    const { gesture } = press
    const goOn = () => (wasCarried && gesture.carry ? gesture.carry(press.at) : gesture.move(press.at))
    if (press.hasMoved) return goOn()
    // Ink that the map has drawn out from under a pen that was only put down is no click either
    if (!gesture.pixels) return
    goOn()
    if (gesture.pixels() < (press.isTouch ? TAP_PX : CLICK_PX)) return
    press.hasMoved = true
    if (press.isTouch && press.holds) holdDemo()
  }

  /**
   * A drag with another button takes the map along with the pointer, and the camera comes after it for some frames.
   * Nothing is drawn on that way; the tool goes on where the pointer is when the view rests.
   */
  private carryPress(press: Press, hasViewMoved: boolean) {
    if (press.isDragging || hasViewMoved) return
    press.isCarried = false
    this.slidePress(press, true)
  }

  private endPress(press: Press, place: Place) {
    if (press.isCarried) {
      press.isCarried = false
      press.at = place
      this.slidePress(press, true)
    }
    this.movePress(press, place)
    if (press.isTouch && press.holds) holdDemo()
    this.press = null
    const result = press.gesture.finish({ ...place, isClick: !press.hasMoved, within: press.within })
    if (result === 'waits') this.waiting = press.gesture
    this.afterPress(press)
  }

  private cancelPress(press: Press) {
    this.press = null
    press.gesture.cancel()
    this.afterPress(press)
  }

  private afterPress({ pointerId, controls, isTouch }: Press) {
    if (controls) controls.boostWithShift = true
    releaseDemo()
    this.isRingStale = true
    // A finger's ends with the finger. Without it the cameras would not hear of a release over the HUD.
    if (isTouch) return
    try {
      this.canvas.releasePointerCapture(pointerId)
    } catch {}
  }

  /** Another finger, a lost focus or a cut to another view ends the press. Only a pen stroke well under way stays. */
  private interrupt() {
    this.early = []
    const { press } = this
    if (!press) return
    if (press.hasMoved && press.gesture.isWorthKeeping?.()) this.endPress(press, press.at)
    else this.cancelPress(press)
  }

  /** Whether an event is of the press that waits for the map, which gets it later. */
  private keepsEarly(event: PointerEvent) {
    const { early } = this
    const last = early[early.length - 1]?.type
    if (early[0]?.pointerId !== event.pointerId || last === 'pointerup' || last === 'pointercancel') return false
    early.push(event)
    return true
  }

  private takeEarly() {
    const events = this.early
    const reason = whyNoMap()
    if (reason && performance.now() - events[0].timeStamp <= WAIT_FOR_PRESS_MS) return
    this.early = []
    if (reason) tell(reason)
    else this.replay(events)
  }

  private dropAll() {
    this.early = []
    if (this.press) this.cancelPress(this.press)
    this.waiting?.cancel()
    this.waiting = null
    this.forgetTap()
    this.textField?.keep()
  }

  private onPointerMove = (event: PointerEvent) => {
    if (this.keepsEarly(event)) return
    const { press } = this
    if (press) {
      if (event.pointerId !== press.pointerId) return
      // Another button is still down, so there is no pointerup for the left one
      if (!press.isTouch && !(event.buttons & 1)) return this.endPress(press, canvasPoint(event))
      press.isDragging = !press.isTouch && (event.buttons & ~1) !== 0
      if (press.isDragging) press.isCarried = true
      if (press.isCarried) {
        press.at = canvasPoint(event)
        return
      }
      const moves = event.getCoalescedEvents?.() ?? []
      for (const move of moves.length > 0 ? moves : [event]) this.movePress(press, canvasPoint(move))
      return
    }

    const isTouch = event.pointerType === 'touch'
    const place = canvasPoint(event)
    const { tap } = this
    if (tap?.pointerId === event.pointerId) {
      const travel = Math.hypot(place.x - tap.start.x, place.y - tap.start.y)
      if (travel >= (isTouch ? TAP_PX : CLICK_PX)) this.forgetTap()
    }
    if (isTouch) return

    this.isDragging = event.buttons !== 0
    this.isRingStale = true
    if (!isSceneCanvas(event.target)) return
    this.waiting?.move(place)
    // The left button went down while another one was: that comes as a move
    const tool = getActiveTool()
    if (event.button === 0 && event.buttons & 1 && tool && tool !== 'screen') this.pressTool(event, place, tool)
  }

  private onPointerUp = (event: PointerEvent) => {
    if (this.keepsEarly(event)) return
    this.fingerIsUp(event)
    this.isDragging = false
    const { press, tap } = this
    const place = canvasPoint(event)
    if (press?.pointerId === event.pointerId) return this.endPress(press, place)
    if (tap?.pointerId !== event.pointerId) return
    this.forgetTap()
    if (tap.button === 1) return this.pingAt(tap.start)
    if (tap.isTouch && performance.now() - tap.at > TAP_MS) return
    const { selectedId, elements } = useBoard.getState()
    if (tap.spotId) useBoard.setState({ selectedId: tap.spotId })
    // Stickers let go of their own
    else if (selectedId && elements.get(selectedId)?.kind !== 'sticker') useBoard.setState({ selectedId: undefined })
  }

  /** A press from before the tools were there, with what its pointer has done since. */
  replay(events: PointerEvent[]) {
    const handlers: Record<string, (event: PointerEvent) => void> = {
      pointerdown: this.onPointerDown,
      pointermove: this.onPointerMove,
      pointerup: this.onPointerUp,
      pointercancel: this.onPointerCancel,
    }
    events.forEach(event => handlers[event.type]?.(event))
  }

  private onPointerCancel = (event: PointerEvent) => {
    if (this.keepsEarly(event)) return
    this.fingerIsUp(event)
    this.isDragging = false
    if (this.press?.pointerId === event.pointerId) this.interrupt()
    if (this.tap?.pointerId === event.pointerId) this.forgetTap()
  }

  private fingerIsUp({ pointerId }: PointerEvent) {
    if (!this.fingers.delete(pointerId) || this.fingers.size > 0 || !this.hasStylus) return
    const controls = cameraControls()
    const tool = getActiveTool()
    if (controls?.name === 'rts') controls.pointerTool = tool !== null && tool !== 'screen'
  }

  private onLostFocus = (event: Event) => {
    // The blur of any element comes by here too
    const isGone = event.target === window || document.visibilityState === 'hidden'
    if (!isGone) return
    this.interrupt()
    this.forgetTap()
    this.fingers.clear()
    this.isDragging = false
  }

  private onShift = (event: KeyboardEvent) => {
    if (event.key === 'Shift') this.press?.gesture.setShift?.(event.type === 'keydown')
  }

  //
  // ─── WITHOUT A TOOL ─────────────────────────────────────────────────────────────
  //

  /**
   * A press on the scene is the camera's, but for the drawing that is selected. A click selects another one, so that
   * nobody moves a drawing who only wants to turn the view.
   */
  private pressScene(event: PointerEvent, place: Place) {
    const isTouch = event.pointerType === 'touch'
    const spot = this.selectableAt(place, isTouch)
    if (spot?.element.kind === 'sticker') return // Stickers.tsx moves those
    const { selectedId, elements } = useBoard.getState()
    const selected = selectedId ? elements.get(selectedId) : undefined
    const gesture = selected && this.changeOf(selected, place, spot, isTouch)
    if (gesture) {
      this.take(event)
      this.startPress(event, place, gesture, isTouch ? FINGER_AIM_PX : PLAYER_PX)
      return
    }

    this.tap = {
      pointerId: event.pointerId,
      isTouch,
      start: place,
      at: performance.now(),
      button: 0,
      spotId: spot?.element.id,
    }
    if (isTouch) {
      this.longPress = setTimeout(() => {
        this.forgetTap()
        this.pingAt(place)
      }, LONG_PRESS_MS)
    }
    // A click would begin to fly
    if (spot && !isTouch && getState().scene.controls.mode === 'spectator') this.take(event)
  }

  /** The drawing under a place that one may change. */
  private selectableAt(place: Place, isTouch: boolean): Spot | undefined {
    if (!this.screen.read()) return undefined
    return spotAt(place, isTouch ? FINGER_SELECT_PX : SELECT_PX, this.screen, canChange)
  }

  /** What a press does to the selected drawing: move a handle, or all of it. */
  private changeOf(selected: BoardElement, place: Place, spot: Spot | undefined, isTouch: boolean): Gesture | null {
    if (selected.kind === 'sticker' || !canChange(selected) || momentOpacity(selected.moment) === 0) return null
    if (selected.kind === 'stroke') {
      const reach = isTouch ? FINGER_HANDLE_REACH_PX : HANDLE_REACH_PX
      const [nearest] = handlesOf(selected)
        .flatMap(({ handle, point }) => {
          const at = this.screen.project(point)
          return at ? [{ handle, away: Math.hypot(at.x - place.x, at.y - place.y) }] : []
        })
        .sort((a, b) => a.away - b.away)
      if (nearest && nearest.away <= reach)
        return new HandleGesture(selected, nearest.handle, place, this.reachOf('sightline', isTouch))
    }
    if (spot?.element.id !== selected.id) return null
    return selected.kind === 'text'
      ? new MoveTextGesture(selected, () => this.editText(selected))
      : new MoveGesture(selected, spot.point, place)
  }

  private take(event: PointerEvent) {
    event.preventDefault()
    event.stopImmediatePropagation()
    this.canvas.focus({ preventScroll: true })
  }

  private forgetTap() {
    clearTimeout(this.longPress)
    this.tap = null
  }

  //
  // ─── TEXTS ──────────────────────────────────────────────────────────────────────
  //

  private openText(place: Place, begun: Begun) {
    // On a text of one's own it is about that one
    if (this.screen.read()) {
      const spot = spotAt(place, 0, this.screen, element => element.kind === 'text' && canChange(element))
      if (spot?.element.kind === 'text') return this.editText(spot.element)
    }
    const spot = this.spotOnMap(place, { color: begun.color, canDraw: true, half: 0, isPinning: begun.isPinned })
    if (!spot) return
    const { point, normal } = spot
    this.writeAt(spot, { color: begun.color }, text => {
      const along = (axis: 'x' | 'y' | 'z') => point[axis] + normal[axis] * INK_LIFT
      if (text) keepText(begun, { position: [along('x'), along('y'), along('z')], text })
    })
  }

  private editText({ id, text, color, position: [x, y, z] }: TextElement) {
    const spot: Ring = { point: { x, y, z }, normal: UP, color, canDraw: true, half: 0, isPinning: false }
    this.writeAt(spot, { color, text }, next => {
      const element = useBoard.getState().elements.get(id)
      if (!next || element?.kind !== 'text' || element.text === next) return
      putElement({ ...element, text: next })
    })
  }

  private writeAt(spot: Ring, look: { color: string; text?: string }, onDone: (text: string | null) => void) {
    const scene = this.canvas.parentElement
    if (!scene) return
    const field = openTextField(scene, {
      ...look,
      onDone: raw => {
        this.textField = null
        this.isRingStale = true
        onDone(raw === null ? null : parseText(raw, BOARD_LIMITS.textLength))
      },
    })
    this.textField = { ...field, spot }
    if (this.screen.read()) field.moveTo(this.screen.project(spot.point))
  }

  //
  // ─── POINTING ───────────────────────────────────────────────────────────────────
  //

  /** One's own colour among the others, else the one that is drawn with. */
  private get pointingColor() {
    const live = useLive.getState()
    return (isInSession(live) ? selectSelf(live)?.color : undefined) ?? useBoard.getState().color
  }

  private moveLaser(hasViewMoved: boolean) {
    const gesture = this.press?.gesture
    const isOn = laserKey.isHeld || gesture instanceof LaserGesture
    if (!isOn || whyNoMap()) {
      this.laserPlace = null
      return
    }
    const place = gesture instanceof LaserGesture ? gesture.place : aimPlace()
    const { laserPlace } = this
    if (laserPlace && !hasViewMoved && laserPlace.x === place.x && laserPlace.y === place.y) {
      const trail = lasers.get('')
      if (trail) trail.lastOnAt = performance.now()
      return
    }
    const hit = pickAt(place.x, place.y)
    // Over the sky it is off, and comes back as a new line
    this.laserPlace = hit && place
    if (hit)
      moveLaser(
        '',
        this.pointingColor,
        currentBoardMap(),
        sceneToSource(hit.point.addScaledVector(hit.normal, INK_LIFT))
      )
  }

  private pingAt(place: Place) {
    this.whenReady(() => {
      const point = seenPlayerAt(place, 2)?.feet ?? pickAt(place.x, place.y)?.point
      if (!point) return
      const position = sceneToSource(point)
      const map = currentBoardMap()
      addPing({ position, map, color: this.pointingColor, at: performance.now() })
      outbox.ping?.(position, map)
    })
  }

  pingAtPointer() {
    this.pingAt(aimPlace())
  }

  //
  // ─── LOOKING INTO BUILDINGS ─────────────────────────────────────────────────────
  //

  /** Why a cut would not show, said to the user. */
  private isCutUseless() {
    if (getState().scene.controls.mode === 'pov') tell('Looking into buildings works outside POV')
    else if (useBoard.getState().followedCut !== undefined) tell('You are watching someone else. Move the camera first')
    else return false
    return true
  }

  deepenCut() {
    if (this.isCutUseless()) return
    this.whenReady(() => {
      const place = aimPlace()
      // Without the pointer it is about the storey that is open, wherever that is on the screen
      const isDone = openCutUnder(place.x, place.y) || (!pointer.isOnScene && deepenCut())
      if (!isDone) tell('No floor below')
    })
  }

  undoCutStep() {
    if (!this.isCutUseless()) stepBackCut()
  }

  clearCut() {
    clearCut()
  }

  moveCut(by: number) {
    moveCutBy(by)
  }

  /** With J held the wheel moves the height of the cut, and opens one first when there is none. */
  private onWheel = (event: WheelEvent) => {
    if (!cutKey.isHeld || !isSceneCanvas(event.target)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!getCut()) {
      if (!cutKey.isUsed) this.deepenCut()
      cutKey.isUsed = true
      return
    }
    cutKey.isUsed = true
    if (useBoard.getState().followedCut !== undefined) return
    // Lines and pages become notches
    this.wheel += event.deltaMode === 0 ? event.deltaY : Math.sign(event.deltaY) * WHEEL_NOTCH
    const notches = Math.trunc(this.wheel / WHEEL_NOTCH)
    if (notches === 0) return
    this.wheel -= notches * WHEEL_NOTCH
    moveCutBy(-notches * CUT_STEP)
  }

  //
  // ─── WHAT THE KEYS AND BUTTONS ASK FOR ──────────────────────────────────────────
  //

  setDepthOfStroke() {
    this.press?.gesture.setDepth?.(useBoard.getState().depth)
  }

  togglePin() {
    togglePin()
  }

  cancelStroke() {
    if (this.press) this.cancelPress(this.press)
    else if (this.early.length > 0) this.early = []
    else if (this.waiting) {
      this.waiting.cancel()
      this.waiting = null
    } else return false
    return true
  }

  dropSelectedToFloor() {
    this.whenReady(() => this.restack('drop'))
  }

  raiseSelected() {
    this.whenReady(() => this.restack('raise'))
  }

  private restack(how: 'drop' | 'raise') {
    const { elements, selectedId } = useBoard.getState()
    const element = selectedId ? elements.get(selectedId) : undefined
    if (!element || !canChange(element)) return
    if (element.kind === 'stroke') {
      const { points: _, normals: __, breaks: ___, fill: ____, ...rest } = element
      const moved = moveStroke(boardMap, element, how)
      if (moved) return void putElement({ ...rest, ...moved })
    } else {
      const [x, y, z] = element.position
      const moved = restackPoint(boardMap, { x, y, z }, how)
      if (moved) return void putElement({ ...element, position: [moved.x, moved.y, moved.z] })
    }
    tell(how === 'drop' ? 'No floor below it' : 'No storey above it')
  }

  setTraceSeconds(seconds: 5 | 10 | 20) {
    setTraceSeconds(seconds)
  }

  /** Does something with the map now, or as soon as the map can be searched. */
  private whenReady(run: () => void) {
    const reason = whyNoMap()
    if (!reason) run()
    else if (canDrawOnMap()) this.later = { run, until: performance.now() + WAIT_FOR_MAP_MS }
    else tell(reason)
  }

  private runLater() {
    const { later } = this
    if (!later) return
    if (performance.now() > later.until) {
      this.later = null
      tell(whyNoMap() ?? 'The map is still loading')
    } else if (!whyNoMap()) {
      this.later = null
      later.run()
    }
  }

  //
  // ─── WHAT CHANGES MEANWHILE ─────────────────────────────────────────────────────
  //

  /**
   * Another camera mode or another player's eyes are no camera that moves over the map: the stroke ends here, while the
   * view it was drawn in is still the one of the picture. Another map or demo leaves nothing of it.
   */
  private onScene = () => {
    const before = this.scene
    const now = (this.scene = sceneNow())
    if (now.map !== before.map) this.later = null
    if (now.map !== before.map || now.demo !== before.demo) this.dropAll()
    else if (now.view !== before.view) this.interrupt()
  }

  private onBoard = (state: BoardState, before: BoardState) => {
    if (state.isOpen !== before.isOpen || state.tool !== before.tool) this.dropAll()
    if (state.elements !== before.elements) checkTrace()
    this.isRingStale = true
    this.showCursor()
  }

  /** For tests: the drawing that a click at a place of the screen selects, what finding it cost, and all in reach. */
  spotAt(x: number, y: number, within = SELECT_PX) {
    if (!this.screen.read()) return null
    const start = performance.now()
    const spot = spotAt({ x, y }, within, this.screen, canChange)
    const ms = performance.now() - start
    const inReach = reachedAlong([{ from: { x, y }, to: { x, y } }], within, this.screen, canChange)
    return { ms, id: spot?.element.id, pixels: spot?.pixels, inReach: inReach.map(({ element }) => element.id) }
  }

  /** For tests. */
  describe() {
    const { press, waiting, textField } = this
    return {
      press: press && { gesture: press.gesture.constructor.name, hasMoved: press.hasMoved },
      isWaiting: waiting !== null,
      isWriting: textField !== null,
      ready: whyNoMap() === null,
      marks: this.marks.describe(),
      eraseCost: { ...eraseCost },
    }
  }
}
