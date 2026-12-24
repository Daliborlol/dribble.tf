import * as THREE from 'three'

import type { MapHit, MapIndex } from './mapIndex.ts'

//
// ─── WHAT THE DRAWING RULES ASK THE MAP ─────────────────────────────────────────
//
// The rules in this folder never see the scene, the camera or the stores: they ask a MapQuery.
// The viewer hands them one that answers in Source units (pick.ts), the tests one over a map file.
// What comes back from a rule is in the units of its MapQuery.
//

export type Vec3 = { x: number; y: number; z: number }

/**
 * How far above or below its level a floor may be to take the ink, and how far apart two hits may be and still lie on
 * one surface. A step of stairs is 16 to 18 units, a storey over 100.
 */
export const FLOOR_REACH = 48

export type Cut = { x: number; y: number; z: number; r: number }

export interface MapQuery {
  /**
   * The ray under a position on the screen, with the camera that draws the picture now. Positions are in CSS pixels
   * from the top left corner of the canvas. False when there is no picture.
   */
  ray(x: number, y: number, into: THREE.Ray): boolean
  /** How many map units one pixel covers at a point, for the same camera. */
  unitsPerPixel(point: Vec3): number
  /** The first surface along a ray that is on screen: not what the near plane or the cut takes away, nor a fence. */
  hit(ray: THREE.Ray): MapHit | null
  /** The floor at x, y nearest to the height z, at most `tolerance` above or below. The cut hides no floor. */
  floorNear(x: number, y: number, z: number, tolerance: number): MapHit | null
  /** The next floor at or below z. */
  floorBelow(x: number, y: number, z: number): MapHit | null
  /** The next floor above z. */
  floorAbove(x: number, y: number, z: number): MapHit | null
  /** What hides two points from each other, seen from the first, or null. */
  blocked(from: Vec3, to: Vec3): MapHit | null
}

/** The camera of a view, for the rays under its pixels. */
export type View = {
  camera: THREE.PerspectiveCamera
  width: number
  height: number
}

const _local = new THREE.Vector3()
const _far = new THREE.Vector3()
const _eye = new THREE.Vector3()
const _forward = new THREE.Vector3()
const _ray = new THREE.Ray()
const _to = new THREE.Vector3()

/** How far along a ray the box of a cut begins, or Infinity when the ray never enters it. */
const cutEntry = ({ origin, direction }: THREE.Ray, cut: Cut) => {
  let t0 = 0
  let t1 = Infinity
  const slab = (o: number, d: number, low: number, high: number) => {
    if (Math.abs(d) < 1e-12) return o >= low && o <= high
    let a = (low - o) / d
    let b = (high - o) / d
    if (a > b) [a, b] = [b, a]
    t0 = Math.max(t0, a)
    t1 = Math.min(t1, b)
    return t0 <= t1
  }
  const inside =
    slab(origin.x, direction.x, cut.x - cut.r, cut.x + cut.r) &&
    slab(origin.y, direction.y, cut.y - cut.r, cut.y + cut.r) &&
    slab(origin.z, direction.z, cut.z, Infinity)
  return inside ? t0 : Infinity
}

/**
 * Answers for one map and one view. `view` and `cut` are asked every time, so the camera may move and the cut may
 * change between two questions. `origin` is added to every point that goes out and taken off every one that comes in:
 * the lower corner of the map's bounds turns scene coordinates into Source units.
 */
export class GeometryQuery implements MapQuery {
  private index: () => MapIndex | null
  private view: () => View | null
  private cut: () => Cut | null
  private origin: () => Vec3

  constructor(source: {
    index: () => MapIndex | null
    view: () => View | null
    /** In the coordinates of the index. */
    cut?: () => Cut | null
    origin?: () => Vec3
  }) {
    this.index = source.index
    this.view = source.view
    this.cut = source.cut ?? (() => null)
    this.origin = source.origin ?? (() => ({ x: 0, y: 0, z: 0 }))
  }

  private out<T extends MapHit | null>(hit: T): T {
    if (hit) hit.point.add(this.origin())
    return hit
  }

  ray(x: number, y: number, into: THREE.Ray): boolean {
    const view = this.view()
    if (!view || view.width <= 0 || view.height <= 0) return false
    const { camera } = view
    camera.updateWorldMatrix(true, false)
    into.origin.setFromMatrixPosition(camera.matrixWorld)
    _far
      .set((x / view.width) * 2 - 1, 1 - (y / view.height) * 2, 0.5)
      .applyMatrix4(camera.projectionMatrixInverse)
      .applyMatrix4(camera.matrixWorld)
    into.direction.copy(_far).sub(into.origin).normalize()
    into.origin.add(this.origin())
    return true
  }

  unitsPerPixel(point: Vec3): number {
    const view = this.view()
    if (!view) return 1
    const { camera } = view
    const { x, y, z } = this.origin()
    _local.set(point.x - x, point.y - y, point.z - z).applyMatrix4(camera.matrixWorldInverse)
    const depth = Math.max(-_local.z, camera.near)
    return (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / (camera.zoom * view.height)
  }

  hit(ray: THREE.Ray): MapHit | null {
    const index = this.index()
    if (!index) return null
    const view = this.view()
    _ray.origin.copy(ray.origin).sub(this.origin())
    _ray.direction.copy(ray.direction)

    // What is nearer than the near plane is not in the picture. Only a ray from the camera itself can meet it.
    let near = 0
    if (view && _eye.setFromMatrixPosition(view.camera.matrixWorld).distanceToSquared(_ray.origin) < 1) {
      const facing = _forward.setFromMatrixColumn(view.camera.matrixWorld, 2).negate().dot(_ray.direction)
      if (facing > 1e-3) near = view.camera.near / facing
    }

    const cut = this.cut()
    const isCutAway = ({ x, y, z }: THREE.Vector3) =>
      cut !== null && z > cut.z && Math.abs(x - cut.x) < cut.r && Math.abs(y - cut.y) < cut.r
    const looksThrough = cut !== null && cutEntry(_ray, cut) < Infinity
    return this.out(
      index.first(_ray.origin, _ray.direction, near, Infinity, {
        accept: looksThrough ? point => !isCutAway(point) : undefined,
        isSight: true,
      })
    )
  }

  floorNear(x: number, y: number, z: number, tolerance: number): MapHit | null {
    const origin = this.origin()
    return this.out(this.index()?.floorNear(x - origin.x, y - origin.y, z - origin.z, tolerance) ?? null)
  }

  floorBelow(x: number, y: number, z: number): MapHit | null {
    const origin = this.origin()
    return this.out(this.index()?.floorBelow(x - origin.x, y - origin.y, z - origin.z) ?? null)
  }

  floorAbove(x: number, y: number, z: number): MapHit | null {
    const origin = this.origin()
    return this.out(this.index()?.floorAbove(x - origin.x, y - origin.y, z - origin.z) ?? null)
  }

  blocked(from: Vec3, to: Vec3): MapHit | null {
    const origin = this.origin()
    _local.set(from.x - origin.x, from.y - origin.y, from.z - origin.z)
    _to.set(to.x - origin.x, to.y - origin.y, to.z - origin.z)
    return this.out(this.index()?.blocked(_local, _to, true) ?? null)
  }
}

/** Where a ray meets the level plane at a height, or false when it does not get there. */
export const meetLevel = (ray: THREE.Ray, z: number, into: THREE.Vector3): boolean => {
  const { origin, direction } = ray
  if (Math.abs(direction.z) < 1e-9) return false
  const distance = (z - origin.z) / direction.z
  if (!(distance > 0)) return false
  into.copy(direction).multiplyScalar(distance).add(origin)
  into.z = z
  return true
}
