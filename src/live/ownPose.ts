import { addAfterEffect } from '@react-three/fiber'
import { isEqual } from 'lodash'
import * as THREE from 'three'

import { lasers } from '@board/drafts'
import { sceneToSource } from '@board/scene'
import { useBoard } from '@board/store'
import type { RtsControls } from '@components/Controls/RtsControls'
import { getCanvasState } from '@utils/canvasState'
import { getState, useInstance } from '@zus/store'

import type { Point } from './shared/board'
import { POSE_INTERVAL_MS, type Pose } from './shared/protocol'
import { useLive } from './store'

//
// ─── ONE'S OWN CAMERA ───────────────────────────────────────────────────────────
//
// Read after each frame and sent up to 20 times a second while it moves, with the spot on the map
// under the pointer. Nothing is sent while nobody else is there.
//

/** Finding the spot under the pointer costs a ray through the map. */
const CURSOR_INTERVAL_MS = 80
/** The laser counts as on for this long after its last point. */
const LASER_MS = 120

const position = new THREE.Vector3()
const quaternion = new THREE.Quaternion()

/** Loaded with the first session: nobody else needs it at the start of the page. */
let picking: typeof import('@board/pick') | undefined

let stop: (() => void) | undefined
let sentAt = 0
let sent: Pose | undefined

let pointer: { clientX: number; clientY: number } | null = null
let isPointerNew = false
let cursor: Point | undefined
let cursorAt = 0

const onPointerMove = (event: PointerEvent) => {
  const isOnScene = event.target instanceof HTMLCanvasElement && !!event.target.closest('#main-canvas')
  // A finger points at something only while it draws, and then the pen says where
  pointer = isOnScene && event.pointerType !== 'touch' ? { clientX: event.clientX, clientY: event.clientY } : null
  isPointerNew = true
}
const onPointerLeave = () => {
  pointer = null
  isPointerNew = true
}

const readSpot = (at: { clientX: number; clientY: number }): Point | undefined => {
  // Until the map can be searched quickly one ray would cost a frame
  if (!picking?.isPickReady()) return undefined
  const { x, y } = picking.canvasPoint(at)
  const hit = picking.pickAt(x, y)
  return hit ? sceneToSource(hit.point) : undefined
}

const readCursor = (hasMoved: boolean) => {
  const trail = lasers.get('')
  const now = performance.now()
  if (trail && now - trail.lastOnAt < LASER_MS && trail.points.length > 0) {
    cursor = trail.points[trail.points.length - 1].position
    return true
  }
  const isFree = getState().scene.controls.mode !== 'pov' && !document.pointerLockElement
  if (!pointer || !isFree) {
    cursor = undefined
  } else if ((isPointerNew || hasMoved) && now - cursorAt > CURSOR_INTERVAL_MS) {
    cursorAt = now
    isPointerNew = false
    cursor = readSpot(pointer)
  }
  return false
}

const readPose = (): Pose | undefined => {
  const { threeScene, focusedObject } = useInstance.getState()
  const root = getCanvasState(threeScene)
  const camera = root?.camera as THREE.PerspectiveCamera | undefined
  if (!root || !camera?.isPerspectiveCamera) return undefined
  const { mode } = getState().scene.controls

  camera.getWorldPosition(position)
  camera.getWorldQuaternion(quaternion)
  const at = sceneToSource(position)
  const hasMoved = !sent || at.some((value, axis) => Math.abs(value - sent!.position[axis]) > 1)
  const isLaser = readCursor(hasMoved)

  const pose: Pose = {
    mode,
    position: at,
    quaternion: quaternion.toArray() as Pose['quaternion'],
    fov: camera.fov,
    aspect: root.size.width / Math.max(1, root.size.height),
  }
  if (mode === 'rts') {
    const { controls } = threeScene as THREE.Scene & { controls?: RtsControls & { name?: string } }
    if (controls?.name === 'rts') {
      pose.target = sceneToSource(controls.target)
      pose.theta = controls.orbit.theta
    }
  }
  if (mode === 'pov') {
    const entityId = focusedObject?.userData?.entityId
    if (typeof entityId === 'number') pose.entityId = entityId
    if (getState().settings.highlander?.pov?.chase) pose.chase = true
  }
  const { cut, followedCut } = useBoard.getState()
  const shownCut = followedCut !== undefined ? followedCut : cut
  if (shownCut) pose.cut = shownCut
  if (cursor) pose.cursor = cursor
  if (cursor && isLaser) pose.laser = true
  return round(pose)
}

const round = (pose: Pose): Pose => {
  const to = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals
  const point = (value: Point) => value.map(part => to(part, 1)) as Point
  return {
    ...pose,
    position: point(pose.position),
    quaternion: pose.quaternion.map(part => to(part, 4)) as Pose['quaternion'],
    fov: to(pose.fov, 1),
    aspect: to(pose.aspect, 3),
    ...(pose.target ? { target: point(pose.target) } : {}),
    ...(pose.theta !== undefined ? { theta: to(pose.theta, 4) } : {}),
    ...(pose.cursor ? { cursor: point(pose.cursor) } : {}),
  }
}

export const startOwnPose = (send: (pose: Pose) => boolean) => {
  stopOwnPose()
  import('@board/pick').then(module => (picking = module), console.error)
  window.addEventListener('pointermove', onPointerMove)
  document.documentElement.addEventListener('pointerleave', onPointerLeave)
  const stopReading = addAfterEffect(() => {
    const now = performance.now()
    if (now - sentAt < POSE_INTERVAL_MS || useLive.getState().people.length < 2) return
    const pose = readPose()
    if (!pose || isEqual(pose, sent)) return
    if (!send(pose)) return
    sent = pose
    sentAt = now
  })
  stop = () => {
    stopReading()
    window.removeEventListener('pointermove', onPointerMove)
    document.documentElement.removeEventListener('pointerleave', onPointerLeave)
  }
}

/** Someone new, or the server after a break, has not seen the camera yet. */
export const resendOwnPose = () => {
  sent = undefined
}

export const stopOwnPose = () => {
  stop?.()
  stop = undefined
  sent = undefined
  pointer = null
  cursor = undefined
}
