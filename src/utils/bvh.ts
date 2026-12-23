import * as THREE from 'three'
import { MeshBVH, MeshBVHOptions, acceleratedRaycast } from 'three-mesh-bvh'

const BOTH_SIDES = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })

/** World draws a blended two-sided surface with a back and a front material over the same triangles. */
const isOneSurface = ({ groups }: THREE.BufferGeometry) =>
  groups.every(group => group.start === groups[0].start && group.count === groups[0].count)

/**
 * Bounds trees (three-mesh-bvh) make raycasting the map fast: a ray across cp_snakewater takes 46 ms against three's
 * plain raycast (the big map chunks overlap almost every ray) and 4 ms with trees. A mesh whose geometry has no tree
 * raycasts as before; an InstancedMesh raycasts through Mesh, so it uses its geometry's tree too.
 */
THREE.Mesh.prototype.raycast = function (this: THREE.Mesh, raycaster, intersects) {
  const { material } = this
  // A tree tests a triangle against one material only
  if (Array.isArray(material) && this.geometry.boundsTree) this.material = BOTH_SIDES
  acceleratedRaycast.call(this, raycaster, intersects)
  this.material = material
}

/** Build time per frame, in ms. A map's worth is 50 to 450 ms, its largest mesh up to 65 ms on its own. */
const BUDGET_MS = 4
/** How often to look for meshes that came after the trees were built, in ms. */
const RECHECK_MS = 2000
/**
 * New meshes wait this long, in ms: the effects of the component that brought them give some a raycast of their own
 * (propLod's merged batches, 1.4M triangles on pl_vigil), and those must not get a tree.
 */
const SETTLE_MS = 500

/** Geometries three-mesh-bvh could not take; they keep the plain raycast. */
const failed = new WeakSet<THREE.BufferGeometry>()

/** The geometries under `root` that raycast as plain meshes and have no tree yet. */
function* treeless(root: THREE.Object3D): Generator<THREE.BufferGeometry> {
  const stack: THREE.Object3D[] = [root]
  while (stack.length) {
    const object = stack.pop()!
    const mesh = object as THREE.Mesh
    if (
      mesh.isMesh &&
      mesh.geometry.attributes.position &&
      !mesh.geometry.boundsTree &&
      !failed.has(mesh.geometry) &&
      !(mesh as THREE.SkinnedMesh).isSkinnedMesh &&
      (!Array.isArray(mesh.material) || isOneSurface(mesh.geometry)) &&
      !Object.prototype.hasOwnProperty.call(mesh, 'raycast')
    ) {
      yield mesh.geometry
    }
    for (const child of object.children) stack.push(child)
  }
}

const states = new WeakMap<
  THREE.Object3D,
  { ready: boolean; checkedAt: number; buildFrom: number }
>()

/**
 * Call once a frame from whatever raycasts `root`: builds its missing trees a few ms at a time and says whether all
 * are there, so a caller can do without the raycast until then.
 */
export function ensureBoundsTrees(root: THREE.Object3D): boolean {
  if (root.children.length === 0) {
    states.delete(root)
    return false
  }

  const now = performance.now()
  let state = states.get(root)
  if (!state) states.set(root, (state = { ready: false, checkedAt: 0, buildFrom: now + SETTLE_MS }))
  if (state.ready ? now - state.checkedAt < RECHECK_MS : now < state.buildFrom) return state.ready
  state.checkedAt = now

  for (const geometry of treeless(root)) {
    if (state.ready) {
      state.ready = false
      state.buildFrom = now + SETTLE_MS
      return false
    }
    if (performance.now() - now > BUDGET_MS) return false
    try {
      // `indirect` leaves the geometry's index as it is, for drawing and the material groups. 0.7.8 has the option,
      // its types do not.
      geometry.boundsTree = new MeshBVH(geometry, { indirect: true } as MeshBVHOptions)
    } catch (error) {
      failed.add(geometry)
      console.warn('No bounds tree for a map mesh', error)
    }
  }

  return (state.ready = true)
}
