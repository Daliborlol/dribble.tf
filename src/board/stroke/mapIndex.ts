import * as THREE from 'three'

//
// ─── THE MAP AS GEOMETRY ────────────────────────────────────────────────────────
//
// Rays against the meshes of a map, fast enough for many a frame: the meshes and their boxes are
// listed once, a ray visits only the boxes it crosses, nearest first, and stops at the first hit.
// three's own Raycaster walks the whole graph and asks every mesh, which takes milliseconds on a
// map with a thousand props.
//
// Everything here is in the coordinates of the scene the root is in, z up. No DOM and no stores,
// so that Node tests run it against the real map files.
//

/** A surface people can stand on has a normal at least this far up. Doors, walls and ceilings do not. */
export const FLOOR_NORMAL_Z = 0.7

export type MapHit = {
  point: THREE.Vector3
  /** The surface's normal, turned toward where the ray came from. */
  normal: THREE.Vector3
  distance: number
  /** People can stand on it, and it was met from above. */
  isFloor: boolean
}

type Entry = {
  mesh: THREE.Mesh
  /** All of the mesh, every instance of it too. */
  box: THREE.Box3
  /** One box for each instance, six numbers each, for a mesh that raycasts as an InstancedMesh. */
  instanceBoxes: Float32Array | null
  instanceVersion: number
  /** May move with the demo, as doors and trains do: its box is checked before every ray. */
  isMoving: boolean
  placedAt: THREE.Matrix4
}

const NO_BOX = new THREE.Box3(
  new THREE.Vector3(-Infinity, -Infinity, -Infinity),
  new THREE.Vector3(Infinity, Infinity, Infinity)
)
const DOWN = new THREE.Vector3(0, 0, -1)
/** A standing player is this tall. Where less is free above a floor, nobody walks on it. */
const HEAD_ROOM = 83
/** How far to the sides a floor is looked for to tell it from a rail, and how much higher or lower it may be there. */
const SIDE_STEP = 16
const SIDES = [
  [SIDE_STEP, 0],
  [-SIDE_STEP, 0],
  [0, SIDE_STEP],
  [0, -SIDE_STEP],
]
const UP = new THREE.Vector3(0, 0, 1)

/** The nodes of a converted map that are no ground to draw on, with everything below them. */
const isNoGround = (node: THREE.Object3D) => {
  const kind = node.userData?.dribble?.kind
  return kind === 'skybox3d' || kind === 'overlays' || kind === 'staticBrushBatch'
}

const movesWithTheDemo = (node: THREE.Object3D) => {
  const kind = node.userData?.dribble?.kind
  return kind === 'brushEntity' || kind === 'respawnVisualizer'
}

/**
 * Fences, windows, leaves and beams of light: one sees what is behind them. The converter's kind counts too, because
 * a texture with holes is cut out and drawn in the opaque pass. Wireframe mode draws the whole map half transparent.
 */
const isSeeThrough = ({ material }: THREE.Mesh) => {
  const own = Array.isArray(material) ? material[0] : material
  const isCutOut = own.userData.dribble?.kind === 'translucent'
  return (own.transparent || isCutOut) && !(own as THREE.MeshBasicMaterial).wireframe
}

const _matrix = new THREE.Matrix4()
const _instance = new THREE.Matrix4()
const _normalMatrix = new THREE.Matrix3()
const _box = new THREE.Box3()
const _origin = new THREE.Vector3()
const _from = new THREE.Vector3()
const _direction = new THREE.Vector3()
const _single = new THREE.Mesh()

/** Where a ray enters a box between `near` and `far`, or Infinity when it misses. */
const entryDistance = (
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  min: ArrayLike<number>,
  at: number,
  near: number,
  far: number
) => {
  let t0 = near
  let t1 = far
  for (let axis = 0; axis < 3; axis++) {
    const o = origin.getComponent(axis)
    const d = direction.getComponent(axis)
    const low = min[at + axis]
    const high = min[at + 3 + axis]
    if (Math.abs(d) < 1e-12) {
      if (o < low || o > high) return Infinity
      continue
    }
    let a = (low - o) / d
    let b = (high - o) / d
    if (a > b) [a, b] = [b, a]
    if (a > t0) t0 = a
    if (b < t1) t1 = b
    if (t0 > t1) return Infinity
  }
  return t0
}

const _flat = new Float64Array(6)
const entryOfBox = (
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  { min, max }: THREE.Box3,
  near: number,
  far: number
) => {
  _flat[0] = min.x
  _flat[1] = min.y
  _flat[2] = min.z
  _flat[3] = max.x
  _flat[4] = max.y
  _flat[5] = max.z
  return entryDistance(origin, direction, _flat, 0, near, far)
}

export class MapIndex {
  readonly root: THREE.Object3D
  private entries: Entry[] = []
  private signature = NaN
  private raycaster = new THREE.Raycaster()
  private found: THREE.Intersection[] = []
  private order: { entry: Entry; at: number }[] = []

  constructor(root: THREE.Object3D) {
    this.root = root
    this.refresh()
  }

  get meshCount() {
    return this.entries.length
  }

  /**
   * Lists the meshes again when some have come or gone, or the map has been put elsewhere. Walks the graph, so call it
   * now and then, not before every ray. A mesh that has just come may not be in its place yet, so the next call looks
   * at it again.
   */
  refresh(): boolean {
    const meshes: THREE.Mesh[] = []
    const { elements } = this.root.matrixWorld
    let signature = elements[12] * 3 + elements[13] * 5 + elements[14] * 7
    const stack: THREE.Object3D[] = [this.root]
    while (stack.length > 0) {
      const node = stack.pop()!
      if (isNoGround(node)) continue
      const mesh = node as THREE.Mesh
      if (mesh.isMesh && mesh.geometry?.attributes.position) {
        meshes.push(mesh)
        signature = (signature * 31 + mesh.id * 7 + mesh.geometry.id) % 4294967296
      }
      for (const child of node.children) stack.push(child)
    }
    if (signature === this.signature) {
      for (const entry of this.entries) if (!entry.placedAt.equals(entry.mesh.matrixWorld)) this.place(entry)
      return false
    }
    this.signature = signature

    this.entries = meshes.map(mesh => {
      let isMoving = false
      for (let node: THREE.Object3D | null = mesh; node && node !== this.root; node = node.parent) {
        if (movesWithTheDemo(node)) isMoving = true
      }
      const entry: Entry = {
        mesh,
        box: new THREE.Box3(),
        instanceBoxes: null,
        instanceVersion: -1,
        isMoving,
        placedAt: new THREE.Matrix4(),
      }
      this.place(entry)
      return entry
    })
    return true
  }

  private place(entry: Entry) {
    const { mesh, box } = entry
    entry.placedAt.copy(mesh.matrixWorld)
    const { geometry } = mesh
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) return void box.copy(NO_BOX)
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    const own = geometry.boundingBox!

    const instanced = mesh as THREE.InstancedMesh
    // A mesh with a raycast of its own (the merged prop batches) is asked as a whole
    if (!instanced.isInstancedMesh || Object.prototype.hasOwnProperty.call(mesh, 'raycast')) {
      box.copy(own).applyMatrix4(mesh.matrixWorld)
      return
    }

    const { count } = instanced
    const boxes = new Float32Array(count * 6)
    box.makeEmpty()
    for (let i = 0; i < count; i++) {
      instanced.getMatrixAt(i, _instance)
      _box.copy(own).applyMatrix4(_matrix.multiplyMatrices(mesh.matrixWorld, _instance))
      _box.min.toArray(boxes, i * 6)
      _box.max.toArray(boxes, i * 6 + 3)
      box.union(_box)
    }
    entry.instanceBoxes = boxes
    entry.instanceVersion = instanced.instanceMatrix.version + count * 1e6
  }

  private isPlaced(entry: Entry) {
    const { mesh } = entry
    const instanced = mesh as THREE.InstancedMesh
    if (entry.instanceBoxes && entry.instanceVersion !== instanced.instanceMatrix.version + instanced.count * 1e6) {
      return false
    }
    return !entry.isMoving || entry.placedAt.equals(mesh.matrixWorld)
  }

  private isDrawn(mesh: THREE.Object3D) {
    for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
      if (!node.visible) return false
      if (node === this.root) return true
    }
    return true
  }

  /** The meshes whose boxes the ray crosses, in the order it reaches them. */
  private reach(origin: THREE.Vector3, direction: THREE.Vector3, near: number, far: number) {
    const { order } = this
    let count = 0
    for (const entry of this.entries) {
      if (!this.isPlaced(entry)) this.place(entry)
      const at = entryOfBox(origin, direction, entry.box, near, far)
      if (at === Infinity || !this.isDrawn(entry.mesh)) continue
      if (count === order.length) order.push({ entry, at })
      else {
        order[count].entry = entry
        order[count].at = at
      }
      count++
    }
    // Insertion sort: a handful of boxes, mostly in order already
    for (let i = 1; i < count; i++) {
      const item = order[i]
      let j = i - 1
      for (; j >= 0 && order[j].at > item.at; j--) order[j + 1] = order[j]
      order[j + 1] = item
    }
    return count
  }

  private cast(entry: Entry, origin: THREE.Vector3, direction: THREE.Vector3, into: THREE.Intersection[]) {
    const { mesh, instanceBoxes } = entry
    const { raycaster } = this
    if (!instanceBoxes) return void mesh.raycast(raycaster, into)

    const instanced = mesh as THREE.InstancedMesh
    _single.geometry = mesh.geometry
    _single.material = mesh.material
    for (let i = 0; i < instanced.count; i++) {
      if (entryDistance(origin, direction, instanceBoxes, i * 6, raycaster.near, raycaster.far) === Infinity) continue
      instanced.getMatrixAt(i, _instance)
      _single.matrixWorld.multiplyMatrices(mesh.matrixWorld, _instance)
      const before = into.length
      THREE.Mesh.prototype.raycast.call(_single, raycaster, into)
      for (let j = before; j < into.length; j++) {
        into[j].object = mesh
        into[j].instanceId = i
      }
    }
  }

  private toHit({ point, distance, face, object, instanceId }: THREE.Intersection, direction: THREE.Vector3): MapHit {
    _matrix.copy(object.matrixWorld)
    if (instanceId !== undefined) {
      ;(object as THREE.InstancedMesh).getMatrixAt(instanceId, _instance)
      _matrix.multiply(_instance)
    }
    const normal = new THREE.Vector3()
    if (face) normal.copy(face.normal).applyNormalMatrix(_normalMatrix.getNormalMatrix(_matrix))
    // A sliver without an area has no normal: the side that is looked at stands in
    if (!(normal.lengthSq() > 0.25)) normal.copy(direction).negate()
    if (normal.dot(direction) > 0) normal.negate()
    return { point, normal, distance, isFloor: normal.z >= FLOOR_NORMAL_Z }
  }

  /**
   * The first surface a ray meets between `near` and `far` units from its origin. With `accept`, the first one whose
   * point it takes: the way to look through what is cut away. A line of sight goes through fences and windows, and of
   * what one sees through it meets only the floors, such as a grate people walk on.
   */
  first(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    near = 0,
    far = Infinity,
    { accept, isSight = false }: { accept?: (point: THREE.Vector3) => boolean; isSight?: boolean } = {}
  ): MapHit | null {
    const { raycaster, found, order } = this
    raycaster.ray.origin.copy(origin)
    raycaster.ray.direction.copy(direction)
    raycaster.near = near
    raycaster.far = far

    const count = this.reach(origin, direction, near, far)
    let best: THREE.Intersection | null = null
    for (let i = 0; i < count; i++) {
      if (best && order[i].at > best.distance) break
      const { entry } = order[i]
      const isFloorOnly = isSight && isSeeThrough(entry.mesh)
      raycaster.firstHitOnly = !accept && !isFloorOnly
      found.length = 0
      this.cast(entry, origin, direction, found)
      for (const hit of found) {
        if (best && hit.distance >= best.distance) continue
        if (accept && !accept(hit.point)) continue
        if (isFloorOnly && !this.toHit(hit, direction).isFloor) continue
        best = hit
      }
      if (best) raycaster.far = best.distance
    }
    found.length = 0
    return best && this.toHit(best, direction)
  }

  /** Every surface a ray meets, nearest first. */
  all(origin: THREE.Vector3, direction: THREE.Vector3, near = 0, far = Infinity): MapHit[] {
    const { raycaster, found, order } = this
    raycaster.ray.origin.copy(origin)
    raycaster.ray.direction.copy(direction)
    raycaster.near = near
    raycaster.far = far
    raycaster.firstHitOnly = false

    const count = this.reach(origin, direction, near, far)
    found.length = 0
    for (let i = 0; i < count; i++) this.cast(order[i].entry, origin, direction, found)
    const hits = found.map(hit => this.toHit(hit, direction)).sort((a, b) => a.distance - b.distance)
    found.length = 0
    return hits
  }

  /**
   * Whether a floor is more than a rail or a beam lying on the lower floor: there is floor at about its height a little
   * way off in three of four directions, and it does not go down to the lower one to both sides.
   */
  private isWide(x: number, y: number, z: number, lower: number) {
    let sides = 0
    const drops: boolean[] = []
    for (const [dx, dy] of SIDES) {
      const hits = this.all(_origin.set(x + dx, y + dy, z + SIDE_STEP), DOWN, 0, SIDE_STEP * 2)
      const floor = hits.find(hit => hit.isFloor)
      drops.push(!floor || floor.point.z < (z + lower) / 2)
      if (floor) sides++
    }
    return sides >= 3 && !(drops[0] && drops[1]) && !(drops[2] && drops[3])
  }

  /**
   * The floor at x, y whose height is nearest to `z`, no further than `tolerance` above or below it. A floor with
   * another one close above it is buried, as the ground under a ramp is, and nobody walks there: the upper one counts,
   * unless it is only a rail.
   */
  floorNear(x: number, y: number, z: number, tolerance: number): MapHit | null {
    const floors = this.all(_origin.set(x, y, z + tolerance), DOWN, 0, tolerance * 2).filter(hit => hit.isFloor)
    let best: MapHit | null = null
    let above: MapHit | null = null
    for (const floor of floors) {
      const isBuried =
        above !== null &&
        above.point.z - floor.point.z > 1 &&
        above.point.z - floor.point.z < HEAD_ROOM &&
        this.isWide(x, y, above.point.z, floor.point.z)
      if (!isBuried) {
        above = floor
        if (!best || Math.abs(floor.point.z - z) < Math.abs(best.point.z - z)) best = floor
      }
    }
    return best
  }

  /**
   * The next floor at or below `z`, at most `reach` units down: further than the highest cliffs go, and not as far as
   * the ground that lies under many maps.
   */
  floorBelow(x: number, y: number, z: number, reach = 1024): MapHit | null {
    return this.all(_origin.set(x, y, z + 0.5), DOWN, 0, reach).find(hit => hit.isFloor) ?? null
  }

  /** The next floor above `z`, at most `reach` units up. */
  floorAbove(x: number, y: number, z: number, reach = 1024): MapHit | null {
    const floors = this.all(_origin.set(x, y, z + reach), DOWN, 0, reach - 0.5).filter(hit => hit.isFloor)
    return floors.length > 0 ? floors[floors.length - 1] : null
  }

  /**
   * The next storey under a point: a floor at least `drop` units lower with room for a player to stand on it.
   * Shelves, beams and the tops of walls inside a ceiling have none.
   */
  storeyBelow(point: THREE.Vector3Like, drop = 72, headRoom = HEAD_ROOM, reach = 1024): MapHit | null {
    const floors = this.all(_origin.set(point.x, point.y, point.z - drop), DOWN, 0, reach).filter(hit => hit.isFloor)
    for (const floor of floors) {
      _from.copy(floor.point)
      _from.z += 2
      if (!this.first(_from, UP, 0, headRoom - 2)) return floor
    }
    return null
  }

  /** What stands between two points, seen from the first. Null when the way is free, or with `isSight` the view. */
  blocked(from: THREE.Vector3Like, to: THREE.Vector3Like, isSight = false): MapHit | null {
    _direction.set(to.x - from.x, to.y - from.y, to.z - from.z)
    const length = _direction.length()
    if (length < 1e-6) return null
    return this.first(_from.set(from.x, from.y, from.z), _direction.divideScalar(length), 0, length, {
      isSight,
    })
  }
}
