import * as THREE from 'three'

import { getCanvasState } from '@utils/canvasState'
import { getState, useInstance } from '@zus/store'

import { boardMap } from '../pick'
import type { Vec3 } from '../stroke/query'
import { pointer } from './pointer'

//
// ─── THE BOARD ON THE SCREEN ────────────────────────────────────────────────────
//
// Where points of the board are in the picture. Points are in Source units, places on the screen in
// CSS pixels from the top left corner of the canvas, as in pick.ts.
//

export type Place = { x: number; y: number }

/** The view that draws the picture now, from Source units to the screen. */
export class Screen {
  width = 0
  height = 0
  /** Where the camera stands. */
  readonly eye = new THREE.Vector3()
  private near = 1
  private readonly toClip = new THREE.Matrix4()
  private readonly corner = new THREE.Matrix4()

  /** Takes the camera as it is now. False before there is a picture. */
  read(): boolean {
    const root = getCanvasState(useInstance.getState().threeScene)
    const camera = root?.camera as THREE.PerspectiveCamera | undefined
    if (!root || !camera?.isPerspectiveCamera) return false
    const { min } = getState().scene.bounds
    camera.updateWorldMatrix(true, false)
    this.width = root.size.width
    this.height = root.size.height
    this.near = camera.near
    this.eye.setFromMatrixPosition(camera.matrixWorld).add(min)
    this.toClip
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.corner.makeTranslation(-min.x, -min.y, -min.z))
    return true
  }

  /** x and y in pixels, and as w how far in front of the camera. Null for what is behind it. */
  project({ x, y, z }: Vec3, into = new THREE.Vector4()): THREE.Vector4 | null {
    into.set(x, y, z, 1).applyMatrix4(this.toClip)
    if (into.w < this.near) return null
    into.x = ((into.x / into.w + 1) / 2) * this.width
    into.y = ((1 - into.y / into.w) / 2) * this.height
    return into
  }

  /**
   * How near a place on the screen comes to the line between two points, in pixels, and the point of the line that is
   * nearest. Infinity when all of it is behind the camera.
   */
  distanceToLine({ x, y }: Place, from: THREE.Vector3, to: THREE.Vector3, nearest: THREE.Vector3): number {
    const a = _a.set(from.x, from.y, from.z, 1).applyMatrix4(this.toClip)
    const b = _b.set(to.x, to.y, to.z, 1).applyMatrix4(this.toClip)
    if (a.w < this.near && b.w < this.near) return Infinity
    // The part behind the camera is cut off
    let start = 0
    let end = 1
    if (a.w < this.near) {
      start = (this.near - a.w) / (b.w - a.w)
      a.lerp(b, start)
    } else if (b.w < this.near) {
      end = (this.near - a.w) / (b.w - a.w)
      b.lerpVectors(a, b, end)
    }
    const ax = ((a.x / a.w + 1) / 2) * this.width
    const ay = ((1 - a.y / a.w) / 2) * this.height
    const bx = ((b.x / b.w + 1) / 2) * this.width
    const by = ((1 - b.y / b.w) / 2) * this.height
    const lengthSq = (bx - ax) ** 2 + (by - ay) ** 2
    const share =
      lengthSq > 0 ? THREE.MathUtils.clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / lengthSq, 0, 1) : 0
    // Half way on the screen is not half way in the world
    const along = share / b.w / ((1 - share) / a.w + share / b.w)
    nearest.lerpVectors(from, to, start + (end - start) * along)
    return Math.hypot(ax + (bx - ax) * share - x, ay + (by - ay) * share - y)
  }

  /** Whether nothing of the map hides a point. Ink lies on what is right behind it. */
  sees(point: THREE.Vector3): boolean {
    _ray.origin.copy(this.eye)
    _ray.direction.copy(point).sub(this.eye)
    const distance = _ray.direction.length()
    _ray.direction.divideScalar(distance)
    const hit = boardMap.hit(_ray)
    return !hit || hit.distance > distance - Math.max(8, distance * 0.01)
  }
}

const _a = new THREE.Vector4()
const _b = new THREE.Vector4()
const _ray = new THREE.Ray()

/** The spot that keys act on: the pointer, or the middle of the screen while it is elsewhere or flies the camera. */
export const aimPlace = (): Place => {
  const size = getCanvasState(useInstance.getState().threeScene)?.size
  if (!size) return { x: 0, y: 0 }
  if (!pointer.isOnScene || document.pointerLockElement) return { x: size.width / 2, y: size.height / 2 }
  return { x: pointer.clientX - size.left, y: pointer.clientY - size.top }
}
