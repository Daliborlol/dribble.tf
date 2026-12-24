import * as THREE from 'three'
import { clamp } from 'lodash'
import keycode from 'keycode'

// Custom override of SpectatorControls by isRyven
// https://github.com/isRyven/SpectatorControls

// actions
const FORWARD = 1 << 0
const LEFT = 1 << 1
const RIGHT = 1 << 2
const BACK = 1 << 3
const UP = 1 << 4
const DOWN = 1 << 5
const SPRINT = 1 << 6

// defaults
const MOVESPEED = 20
const FRICTION = 0.8
const LOOKSPEED = 5
const SPRINTMULT = 3
const KEYMAPPING = {
  [keycode('w')]: 'FORWARD',
  [keycode('a')]: 'LEFT',
  [keycode('s')]: 'BACK',
  [keycode('d')]: 'RIGHT',
  // [keycode('space')]: 'UP',
  // [keycode('ctrl')]: 'DOWN',
  [keycode('e')]: 'UP',
  [keycode('c')]: 'DOWN',
  [keycode('shift')]: 'SPRINT',
}
const MOUSEMAPPING = {
  LEFT: 0,
  MIDDLE: 1,
  RIGHT: 2,
}
const ESCLOCKDELAY = 1500 // millis
const LOOKTHRESHOLD = 5 // pixels

let releasedByApp = false

/** Gives the mouse back for something that needs the cursor. Unlike after Esc, a click may take it again at once. */
export function releasePointerLock() {
  if (!document.pointerLockElement) return
  releasedByApp = true
  document.exitPointerLock()
}

export class SpectatorControls {
  constructor(camera, domElement) {
    this.camera = camera
    this.domElement = domElement
    this.lookSpeed = LOOKSPEED
    this.moveSpeed = MOVESPEED
    this.friction = FRICTION
    this.sprintMultiplier = SPRINTMULT
    this.keyMapping = Object.assign({}, KEYMAPPING, KEYMAPPING)
    this.enabled = false
    this.allowPointerLock = true
    // A drawing tool has the left button and the cursor stays free: the right or middle button held looks around and
    // the move keys work without the pointer lock. Set it with setPointerTool().
    this.pointerTool = false
    // Off while Shift means something else: a drawing tool draws straight with it
    this.boostWithShift = true
    // The user takes the camera, which may have been showing someone else's view until then
    this.onTakeOver = () => {}
    this._lookButton = null
    this._lookTravel = 0
    // Where each finger on the scene went down
    this._touches = new Map()
    this.lastEscFromPointerLock = 0
    this._mouseState = { x: 0, y: 0 }
    this._keyState = { press: 0, prevPress: 0 }
    this._moveState = { velocity: new THREE.Vector3(0, 0, 0) }
    this._processMouseMoveEvent = this._processMouseMoveEvent.bind(this)
    this._processMouseDownEvent = this._processMouseDownEvent.bind(this)
    this._processMouseUpEvent = this._processMouseUpEvent.bind(this)
    this._processPointerLockChangeEvent = this._processPointerLockChangeEvent.bind(this)
    this._processPointerLockRefused = this._processPointerLockRefused.bind(this)
    this._processKeyEvent = this._processKeyEvent.bind(this)
    this._processLookEvent = this._processLookEvent.bind(this)
    this._endLook = this._endLook.bind(this)
    this._processTouchDownEvent = this._processTouchDownEvent.bind(this)
    this._processTouchMoveEvent = this._processTouchMoveEvent.bind(this)
    this._processTouchUpEvent = this._processTouchUpEvent.bind(this)
    this._releaseKeys = this._releaseKeys.bind(this)
    this.isEnabled = this.isEnabled.bind(this)
  }
  _processMouseMoveEvent(event) {
    this._processMouseMove(
      event.movementX || event.mozMovementX || event.webkitMovementX,
      event.movementY || event.mozMovementY || event.webkitMovementY
    )
  }
  _processMouseMove(x = 0, y = 0) {
    // division by clientHeight makes sensitivity consistent between different window dimensions
    // added up, because a key event between two moves makes the browser send both within one frame
    this._mouseState.x += (2 * Math.PI * x) / this.domElement.clientHeight
    this._mouseState.y += (2 * Math.PI * y) / this.domElement.clientHeight
  }
  /** A drag with the right or middle button while a drawing tool is on. */
  _processLookEvent(event) {
    if (!event.buttons) return this._endLook()
    const x = event.movementX || 0
    const y = event.movementY || 0
    this._lookTravel += Math.hypot(x, y)
    // A middle click that slips a little is a ping and no look around
    if (this._lookTravel < LOOKTHRESHOLD) return
    this.onTakeOver()
    this._processMouseMove(x, y)
  }
  _endLook() {
    this._lookButton = null
    document.removeEventListener('mousemove', this._processLookEvent)
  }
  /** Fingers cannot fly, but a drag or a pinch ends the view of someone else. A tap does not. */
  _processTouchDownEvent({ pointerType, pointerId, isPrimary, clientX: x, clientY: y }) {
    if (pointerType !== 'touch') return
    if (isPrimary) this._touches.clear()
    this._touches.set(pointerId, { x, y })
  }
  _processTouchMoveEvent({ pointerId, clientX: x, clientY: y }) {
    const start = this._touches.get(pointerId)
    if (!start) return
    // One finger draws while a drawing tool is on. How far it went does not count when a second one follows.
    if (this.pointerTool && this._touches.size === 1) {
      this._touches.set(pointerId, { x, y })
      return
    }
    if (Math.hypot(x - start.x, y - start.y) < LOOKTHRESHOLD) return
    this._touches.clear()
    this.onTakeOver()
  }
  _processTouchUpEvent(event) {
    this._touches.delete(event.pointerId)
  }
  _preventDefault(event) {
    event.preventDefault()
  }
  _releaseKeys() {
    this._keyState.press = 0
  }
  /** Gives the left button to a drawing tool, or takes it back. */
  setPointerTool(on) {
    if (this.pointerTool === on) return
    if (on) {
      this.disable()
      this.pointerTool = true
      this.camera.rotation.reorder('ZYX')
      // On the canvas only: a text field over the scene keeps its letters
      this.domElement.addEventListener('keydown', this._processKeyEvent)
      document.addEventListener('keyup', this._processKeyEvent)
      window.addEventListener('blur', this._releaseKeys)
      this.domElement.addEventListener('blur', this._releaseKeys)
    } else {
      this.pointerTool = false
      this._endLook()
      this.domElement.removeEventListener('keydown', this._processKeyEvent)
      document.removeEventListener('keyup', this._processKeyEvent)
      window.removeEventListener('blur', this._releaseKeys)
      this.domElement.removeEventListener('blur', this._releaseKeys)
      this._releaseKeys()
      this._mouseState = { x: 0, y: 0 }
      this.camera.rotation.reorder('XYZ')
    }
  }
  _processMouseDownEvent(event) {
    if (this.pointerTool) {
      if (event.button === MOUSEMAPPING.LEFT || this._lookButton !== null) return null
      this._lookButton = event.button
      this._lookTravel = 0
      document.addEventListener('mousemove', this._processLookEvent)
      return null
    }

    if (event.button === MOUSEMAPPING.LEFT) {
      if (!this.allowPointerLock) return null
      const timeSinceLastEsc = performance.now() - this.lastEscFromPointerLock
      if (timeSinceLastEsc <= ESCLOCKDELAY) return null
      this.enable()
    }

    if (event.button === MOUSEMAPPING.RIGHT) {
      this.disable()
    }
  }
  _processPointerLockChangeEvent() {
    const byApp = releasedByApp
    releasedByApp = false

    // The lock was granted after disable(), e.g. the brush opened while the request was pending in Firefox
    if (document.pointerLockElement === this.domElement && !this.isEnabled()) {
      document.exitPointerLock()
      return
    }

    // specific handling in case disable() wasn't triggered via RMB (e.g. user pressed ESC)
    // this is necessary because there is an explicit delay between when we can allow user
    // to re-enter pointer lock.
    // https://discourse.threejs.org/t/how-to-avoid-pointerlockcontrols-error/33017/2
    if (!document.pointerLockElement && this.isEnabled()) {
      this.disable()
      if (!byApp) this.lastEscFromPointerLock = performance.now()
    }
  }
  _processPointerLockRefused() {
    // Without the lock the free cursor would steer the camera and a click could not take the lock, so go back to idle
    if (this.isEnabled() && !document.pointerLockElement) this.disable()
  }
  _processMouseUpEvent(event) {
    if (event.button === this._lookButton) this._endLook()
  }
  _processKeyEvent(event) {
    const isPressed = event.type === 'keydown'
    // Ctrl+D, Cmd+S and so on belong to the browser, and macOS sends no keyup for a letter released under Cmd
    if (isPressed && (event.ctrlKey || event.metaKey || event.altKey)) return
    this._processKey(event.keyCode, isPressed)
  }
  _processKey(key, isPressed) {
    const { press } = this._keyState
    let newPress = press
    switch (this.keyMapping[key]) {
      case 'FORWARD':
        isPressed ? (newPress |= FORWARD) : (newPress &= ~FORWARD)
        break
      case 'BACK':
        isPressed ? (newPress |= BACK) : (newPress &= ~BACK)
        break
      case 'LEFT':
        isPressed ? (newPress |= LEFT) : (newPress &= ~LEFT)
        break
      case 'RIGHT':
        isPressed ? (newPress |= RIGHT) : (newPress &= ~RIGHT)
        break
      case 'UP':
        isPressed ? (newPress |= UP) : (newPress &= ~UP)
        break
      case 'DOWN':
        isPressed ? (newPress |= DOWN) : (newPress &= ~DOWN)
        break
      case 'SPRINT':
        isPressed ? (newPress |= SPRINT) : (newPress &= ~SPRINT)
        break
      default:
        break
    }
    this._keyState.press = newPress
    if (isPressed && newPress & ~SPRINT) this.onTakeOver()
  }
  listen() {
    this.domElement.addEventListener('mousedown', this._processMouseDownEvent)
    this.domElement.addEventListener('mouseup', this._processMouseUpEvent)
    this.domElement.addEventListener('pointerdown', this._processTouchDownEvent)
    this.domElement.addEventListener('pointermove', this._processTouchMoveEvent)
    this.domElement.addEventListener('pointerup', this._processTouchUpEvent)
    this.domElement.addEventListener('pointercancel', this._processTouchUpEvent)
    // A tap would send a mousedown too, which takes the camera and the pointer lock
    this.domElement.addEventListener('touchstart', this._preventDefault, { passive: false })
    document.addEventListener('pointerlockchange', this._processPointerLockChangeEvent)
  }
  unlisten() {
    this.domElement.removeEventListener('mousedown', this._processMouseDownEvent)
    this.domElement.removeEventListener('mouseup', this._processMouseUpEvent)
    this.domElement.removeEventListener('pointerdown', this._processTouchDownEvent)
    this.domElement.removeEventListener('pointermove', this._processTouchMoveEvent)
    this.domElement.removeEventListener('pointerup', this._processTouchUpEvent)
    this.domElement.removeEventListener('pointercancel', this._processTouchUpEvent)
    this.domElement.removeEventListener('touchstart', this._preventDefault)
    this._touches.clear()
    document.removeEventListener('pointerlockchange', this._processPointerLockChangeEvent)
    document.removeEventListener('pointerlockerror', this._processPointerLockRefused)
  }
  enable() {
    if (!this.allowPointerLock || this.pointerTool) return null
    if (this.isEnabled()) return null
    // iOS and iPadOS Safari have no Pointer Lock, and a throw here (inside a React effect) blanks the page
    if (typeof this.domElement.requestPointerLock !== 'function') return null
    document.addEventListener('mousemove', this._processMouseMoveEvent)
    document.addEventListener('keydown', this._processKeyEvent)
    document.addEventListener('keyup', this._processKeyEvent)
    this.enabled = true
    this.onTakeOver()
    this.camera.rotation.reorder('ZYX')
    this._requestPointerLock()
  }
  _requestPointerLock() {
    // Raw mouse input where the platform has it; Linux Chromium rejects unadjustedMovement with NotSupportedError,
    // so retry with a plain lock there (contract F4). A plain lock can still be refused (no user gesture, document
    // not focused, too soon after Esc); that is not an error worth reporting either.
    const lock = this.domElement.requestPointerLock({ unadjustedMovement: true })
    if (!lock || typeof lock.catch !== 'function') {
      // no promise (Firefox, older Safari): a refusal only shows as this event
      document.addEventListener('pointerlockerror', this._processPointerLockRefused, { once: true })
      return
    }
    lock.catch(() => {
      if (!this.isEnabled()) return
      Promise.resolve(this.domElement.requestPointerLock()).catch(this._processPointerLockRefused)
    })
  }
  disable() {
    if (!this.isEnabled()) return null
    document.removeEventListener('mousemove', this._processMouseMoveEvent)
    document.removeEventListener('keydown', this._processKeyEvent)
    document.removeEventListener('keyup', this._processKeyEvent)
    this.enabled = false
    this._keyState.press = 0
    this._keyState.prevPress = 0
    this._mouseState = { x: 0, y: 0 }
    this.camera.rotation.reorder('XYZ')
    document.exitPointerLock?.()
  }
  isEnabled() {
    return this.enabled
  }
  /** Stops a glide that is still running out, when the camera is put somewhere else. */
  stop() {
    this._moveState.velocity.set(0, 0, 0)
  }
  dispose() {
    this.setPointerTool(false)
    this.unlisten()
    this.disable()
    document.exitPointerLock?.()
  }
  /** `delta` is the frame time in seconds; moveSpeed and friction are meant per frame at 60 fps */
  update(delta = 1 / 60) {
    const frames = Math.min(delta, 0.1) * 60

    if (!this.enabled && !this.pointerTool) {
      // finish move transition
      if (this._moveState.velocity.length() > 0) {
        this._moveCamera(this._moveState.velocity, frames)
      }
      return
    }

    // view angles
    const lon = this._mouseState.x * (this.lookSpeed / 10)
    const lat = this._mouseState.y * (this.lookSpeed / 10)

    // keep vertical mouse angles within 180deg
    this.camera.rotation.x = clamp(this.camera.rotation.x - lat, 0, Math.PI)

    // keep horizontal mouse angles within 360deg
    // NOTE: this is rotation.z instead of rotation.y because our DefaultUp is Z axis!
    this.camera.rotation.z = (this.camera.rotation.z - lon) % (Math.PI * 2)

    this._mouseState = { x: 0, y: 0 }

    // movements
    let actualMoveSpeed = this.moveSpeed
    const velocity = this._moveState.velocity.clone()
    const { press } = this._keyState

    const isSprinting = press & SPRINT && this.boostWithShift
    if (isSprinting) actualMoveSpeed *= this.sprintMultiplier
    if (press & FORWARD) velocity.z = -actualMoveSpeed
    if (press & BACK) velocity.z = actualMoveSpeed
    if (press & LEFT) velocity.x = -actualMoveSpeed
    if (press & RIGHT) velocity.x = actualMoveSpeed

    if (press & UP) {
      velocity.add(this._applyCameraInverse(new THREE.Vector3(0, 0, actualMoveSpeed)))
    }
    if (press & DOWN) {
      velocity.add(this._applyCameraInverse(new THREE.Vector3(0, 0, -actualMoveSpeed)))
    }

    this._moveCamera(velocity, frames)

    this._moveState.velocity = velocity
    this._keyState.prevPress = press
  }
  _applyCameraInverse(vector) {
    const quat = new THREE.Quaternion()
    quat.setFromEuler(this.camera.rotation)
    quat.invert()
    return vector.clone().applyQuaternion(quat)
  }
  _moveCamera(velocity, frames) {
    let maxSpeed = this.moveSpeed
    if (this._keyState.press & SPRINT && this.boostWithShift) {
      maxSpeed *= this.sprintMultiplier
    }

    const step = velocity.clone().multiplyScalar(this.friction).clampLength(0, maxSpeed)
    this.camera.translateZ(step.z * frames)
    this.camera.translateX(step.x * frames)
    this.camera.translateY(step.y * frames)

    velocity.multiplyScalar(Math.pow(this.friction, frames)).clampLength(0, maxSpeed)
  }
  mapKey(key, action) {
    this.keyMapping = Object.assign({}, this.keyMapping, { [key]: action })
  }
}

export default SpectatorControls
