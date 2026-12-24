import { useEffect, useRef } from 'react'

import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

import { registerHlProbe } from '@highlander/debug'
import type { Cut } from '@live/shared/protocol'
import { getState, useStore } from '@zus/store'

import { sceneCut } from './cutState'
import { floorBelow, pickAt, storeyBelow, useMapPicking } from './pick'
import { selectCut, useBoard } from './store'
import type { Vec3 } from './stroke/query'
import { getMapWorld } from './trees'

//
// ─── LOOKING INTO BUILDINGS ─────────────────────────────────────────────────────
//
// The cut is a hole in the map: inside a square, everything above a height is not drawn, so that
// one sees the floor of a room from above and can draw on it. `useBoard.cut` holds one's own in
// Source units, and the cut of a person who is followed wins over it (selectCut).
//
// The map's materials get five clipping planes that take away only what is on the far side of
// all of them. Players, buildings, drawings and the sky have other materials and stay. A player's
// eyes see no cut. Without a cut three's clipping is off and costs nothing.
//

/** The hole reaches this far to each side of where it was opened. Further away the roofs stay. */
export const CUT_RADIUS = 700
/** The cut is this far above the floor it opens: over the heads of the players on it. */
export const CUT_ABOVE_FLOOR = 100
/** And at least this far under the roof that was pointed at, which has to go. */
const UNDER_ROOF = 8
/** The height that follows a pen goes up in steps, so that it does not change with every point. */
const RISE_STEP = 16
const MAX_STEPS = 32

/** The cuts before this one, for stepping back. Null stands for the whole map. */
let steps: (Cut | null)[] = []

const toSource = ({ x, y, z }: Vec3): Vec3 => {
  const { min } = getState().scene.bounds
  return { x: x + min.x, y: y + min.y, z: z + min.z }
}

const toScene = (cut: Cut): Cut => {
  const { min } = getState().scene.bounds
  return { x: cut.x - min.x, y: cut.y - min.y, z: cut.z - min.z, r: cut.r }
}

const setCut = (next: Cut | null, { isStep = true }: { isStep?: boolean } = {}) => {
  const { cut } = useBoard.getState()
  if (isStep) steps = [...steps.slice(1 - MAX_STEPS), cut]
  // Whole numbers, as they go to the others in a session
  const rounded = next && { x: Math.round(next.x), y: Math.round(next.y), z: Math.round(next.z), r: Math.round(next.r) }
  useBoard.setState({ cut: rounded })
}

/**
 * Opens the storey under a point of the scene: straight down from it, the next floor that is at least 72 units lower
 * and has room for a player. What is higher than that floor + 100 goes, within 700 units to each side. On an open
 * floor it opens the next one below. False when there is no floor below.
 */
export const openCutAt = (point: Vec3, normal?: Vec3): boolean => {
  // A little way off a wall, or its own top would be the floor found
  const from = normal ? { x: point.x + normal.x * 2, y: point.y + normal.y * 2, z: point.z } : point
  const storey = storeyBelow(from)
  if (!storey) return false
  const height = Math.min(storey.point.z + CUT_ABOVE_FLOOR, point.z - UNDER_ROOF)
  const { x, y, z } = toSource({ x: point.x, y: point.y, z: height })
  setCut({ x, y, z, r: CUT_RADIUS })
  return true
}

/** Opens the storey under a position on the screen. False when nothing is there or no floor is below it. */
export const openCutUnder = (x: number, y: number): boolean => {
  const hit = pickAt(x, y)
  return hit !== null && openCutAt(hit.point, hit.normal)
}

/** Opens the next storey under the one that is open, without the pointer. False when there is none. */
export const deepenCut = (): boolean => {
  const { cut } = useBoard.getState()
  if (!cut) return false
  const { x, y, z } = toScene(cut)
  const open = floorBelow(x, y, z)
  const storey = open && storeyBelow(open.point)
  if (!storey) return false
  setCut({ ...cut, z: toSource({ x, y, z: storey.point.z + CUT_ABOVE_FLOOR }).z })
  return true
}

/** Back to the cut before the last step. False when there was none. */
export const stepBackCut = (): boolean => {
  if (steps.length === 0) return false
  const previous = steps[steps.length - 1]
  steps = steps.slice(0, -1)
  setCut(previous, { isStep: false })
  return true
}

/** Closes the roof again. */
export const clearCut = () => {
  if (useBoard.getState().cut) setCut(null)
}

/** Moves the height of the cut up or down by so many units. */
export const moveCutBy = (units: number) => {
  const { cut } = useBoard.getState()
  if (cut) setCut({ ...cut, z: cut.z + units }, { isStep: false })
}

/**
 * While someone draws at a point of the scene: the cut stays above the head of whoever stands there, so the ink is
 * not hidden behind what is left of the map. It only ever goes up.
 */
export const raiseCutOver = (point: Vec3) => {
  const { cut } = useBoard.getState()
  if (!cut) return
  const { x, y, z } = toSource(point)
  if (Math.abs(x - cut.x) >= cut.r || Math.abs(y - cut.y) >= cut.r || z + CUT_ABOVE_FLOOR <= cut.z) return
  setCut({ ...cut, z: Math.ceil((z + CUT_ABOVE_FLOOR) / RISE_STEP) * RISE_STEP }, { isStep: false })
}

//
// ─── CLIPPING THE MAP ───────────────────────────────────────────────────────────
//

// One set for all materials: moving the cut changes five numbers and no shader
const planes = [0, 1, 2, 3, 4].map(() => new THREE.Plane())
/** Planes that take nothing away, for what shares a material with the map and is not part of it. */
const NO_CUT = planes.map(() => new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e9))

// three clips where the distance to a plane is negative, and with clipIntersection only where it is for all of them
const placePlanes = ({ x, y, z, r }: Cut) => {
  planes[0].normal.set(-1, 0, 0)
  planes[0].constant = x - r
  planes[1].normal.set(1, 0, 0)
  planes[1].constant = -(x + r)
  planes[2].normal.set(0, -1, 0)
  planes[2].constant = y - r
  planes[3].normal.set(0, 1, 0)
  planes[3].constant = -(y + r)
  planes[4].normal.set(0, 0, -1)
  planes[4].constant = z
}

const isSky = (node: THREE.Object3D) => node.userData?.dribble?.kind === 'skybox3d'

/** The materials of the map, each once, and the meshes of the 3D skybox, which is drawn around the camera. */
const mapMaterials = (world: THREE.Object3D) => {
  const materials = new Set<THREE.Material>()
  const sky: THREE.Mesh[] = []
  const visit = (node: THREE.Object3D, inSky: boolean) => {
    const isInSky = inSky || isSky(node)
    const mesh = node as THREE.Mesh
    if (mesh.isMesh && mesh.material) {
      if (isInSky) sky.push(mesh)
      else
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material)
    }
    for (const child of node.children) visit(child, isInSky)
  }
  visit(world, false)
  return { materials, sky }
}

const unclip = (material: THREE.Material) => {
  material.clippingPlanes = null
  material.clipIntersection = false
}

/** How long a cut waits for the map's shaders before it is shown with a freeze instead, in ms. */
const MAX_WAIT_MS = 1500
const SCAN_FRAMES = 20
/** How long a frame may spend asking for shaders that are there already, in ms. A new one ends the frame's share. */
const WARM_UP_MS = 3

/**
 * Puts the planes on the map's materials. A material with planes needs another shader, and compiling those for a whole
 * map in the frame of the first cut freezes the picture for up to two seconds. So they are compiled ahead, one a frame,
 * as soon as the tools are in use (warmUp), and the first cut waits for the last of them.
 */
class MapClipper {
  private materials = new Set<THREE.Material>()
  /** Meshes of the 3D skybox that share a material with the map, and what they did before a draw. */
  private skyMeshes = new Map<
    THREE.Mesh,
    { before: THREE.Mesh['onBeforeRender']; after: THREE.Mesh['onAfterRender'] }
  >()
  private sinceScan = SCAN_FRAMES
  /** The materials whose shader with the planes has been asked for, and for which way of drawing the picture. */
  private warmed = new WeakSet<THREE.Material>()
  private warmedIntoBuffer: boolean | null = null
  /** A mesh for each material that is still to be asked for. */
  private queue: THREE.Mesh[] = []
  private compiling = new Set<{ isReady(): boolean }>()
  private warmUpScene?: ReturnType<typeof makeWarmUpScene>

  /** Gives the planes to every material of the map: its own and those that load later. Takes them off what has gone. */
  scan(world: THREE.Object3D) {
    const { materials, sky } = mapMaterials(world)
    for (const material of this.materials) {
      if (!materials.has(material)) unclip(material)
    }
    for (const material of materials) {
      material.clippingPlanes = planes
      material.clipIntersection = true
    }
    this.materials = materials

    // The hole must not show in the skybox, which is not where the map is
    for (const mesh of sky) {
      const own = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      // The skybox makes copies of the map's materials when it is switched on, and those came with the planes
      for (const material of own) if (!materials.has(material)) unclip(material)
      const shared = own.filter(material => materials.has(material))
      if (shared.length === 0 || this.skyMeshes.has(mesh)) continue
      const before = mesh.onBeforeRender
      const after = mesh.onAfterRender
      this.skyMeshes.set(mesh, { before, after })
      mesh.onBeforeRender = function (this: THREE.Mesh, ...args: Parameters<THREE.Mesh['onBeforeRender']>) {
        before.apply(this, args)
        for (const material of shared) if (material.clippingPlanes) material.clippingPlanes = NO_CUT
      }
      mesh.onAfterRender = function (this: THREE.Mesh, ...args: Parameters<THREE.Mesh['onAfterRender']>) {
        for (const material of shared) if (material.clippingPlanes) material.clippingPlanes = planes
        after.apply(this, args)
      }
    }
  }

  /** Once a frame. True a few times a second, when it is time to look at the map's materials again. */
  isDue() {
    if (++this.sinceScan < SCAN_FRAMES) return false
    this.sinceScan = 0
    return true
  }

  /**
   * Lists the materials of the map whose shader with the planes has not been asked for. The picture is drawn straight
   * to the screen, or with outlines on into a buffer first, and each way has shaders of its own.
   */
  plan(world: THREE.Object3D, isIntoBuffer: boolean) {
    if (isIntoBuffer !== this.warmedIntoBuffer) {
      this.warmedIntoBuffer = isIntoBuffer
      this.warmed = new WeakSet()
    }
    const listed = new Set<THREE.Material>()
    this.queue = []
    const visit = (node: THREE.Object3D) => {
      if (isSky(node)) return
      const mesh = node as THREE.Mesh
      if (mesh.isMesh && mesh.material) {
        let isNew = false
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (this.warmed.has(material) || listed.has(material)) continue
          listed.add(material)
          isNew = true
        }
        if (isNew) this.queue.push(mesh)
      }
      node.children.forEach(visit)
    }
    visit(world)
  }

  /**
   * Asks for the next shaders with the planes, without drawing with them: a frame's share is one new shader, because
   * compiling one holds the picture up for some tens of milliseconds.
   */
  warmUp(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    if (gl.getContext().isContextLost()) {
      // Asking it for a shader throws, and the next one starts without any
      this.warmed = new WeakSet()
      return
    }
    if (this.queue.length === 0) return
    const drawnInto = gl.getRenderTarget()
    const wasClipping = gl.localClippingEnabled
    const { scene: one, target } = (this.warmUpScene ??= makeWarmUpScene())

    // three takes the number of planes of a new shader from the last thing it drew: one clipped triangle sets it
    gl.localClippingEnabled = true
    try {
      gl.setRenderTarget(target)
      gl.render(one, camera)
      gl.setRenderTarget(this.warmedIntoBuffer ? target : null)

      const known = gl.info.programs?.length ?? 0
      const start = performance.now()
      while (
        this.queue.length > 0 &&
        (gl.info.programs?.length ?? 0) === known &&
        performance.now() - start < WARM_UP_MS
      ) {
        const mesh = this.queue.pop()!
        // compile() walks what it is given and looks for the lights in the scene
        const only = { traverse: (visit: (object: THREE.Object3D) => void) => visit(mesh), traverseVisible: () => {} }
        gl.compile(only as unknown as THREE.Object3D, camera, scene)
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const program = gl.properties.get(material).currentProgram
          if (program) this.compiling.add(program)
          this.warmed.add(material)
        }
      }
    } catch (error) {
      // The context went meanwhile. The cut then compiles its shaders when it shows
      console.error('[board] the shaders of the cut could not be prepared', error)
      this.stopWaiting()
    } finally {
      gl.setRenderTarget(drawnInto)
      gl.localClippingEnabled = wasClipping
    }
  }

  /** The shaders asked for are compiled: a cut shows without a freeze. */
  get isWarm() {
    for (const program of this.compiling) if (program.isReady()) this.compiling.delete(program)
    return this.queue.length === 0 && this.compiling.size === 0
  }

  /** The cut is shown now, whatever is still missing. */
  stopWaiting() {
    this.queue = []
    this.compiling.clear()
  }

  release() {
    this.materials.forEach(unclip)
    this.materials = new Set()
    this.skyMeshes.forEach(({ before, after }, mesh) => {
      mesh.onBeforeRender = before
      mesh.onAfterRender = after
    })
    this.skyMeshes.clear()
    this.stopWaiting()
    this.warmUpScene?.dispose()
    this.warmUpScene = undefined
  }

  get materialCount() {
    return this.materials.size
  }
}

const makeWarmUpScene = () => {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3))
  const material = new THREE.MeshBasicMaterial({
    clippingPlanes: planes,
    clipIntersection: true,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const target = new THREE.WebGLRenderTarget(1, 1)
  return {
    scene,
    target,
    dispose() {
      geometry.dispose()
      material.dispose()
      target.dispose()
    },
  }
}

const probe = { isClipping: false, isWarm: false, materials: 0 }

/**
 * Shows the cut on the map and keeps the map ready for picking. Mounted inside the canvas while the drawing tools are
 * in use, a cut is set or a session is on.
 */
export const MapCut = () => {
  const gl = useThree(state => state.gl)
  const scene = useThree(state => state.scene)
  const cut = useBoard(selectCut)
  const isPov = useStore(state => state.scene.controls.mode === 'pov')
  const origin = useStore(state => state.scene.bounds.min)
  const map = useStore(state => state.scene.map)
  const clipper = useRef<MapClipper>()
  /** The cut to show, in scene units, and since when it has been waiting for the map's shaders. */
  const wanted = useRef<Cut | null>(null)
  const waitingSince = useRef<number | null>(null)

  useMapPicking()

  // The cut of one map means nothing on another
  const lastMap = useRef(map)
  useEffect(() => {
    if (lastMap.current === map) return
    lastMap.current = map
    steps = []
    useBoard.setState({ cut: null })
  }, [map])

  const show = (shown: Cut | null) => {
    waitingSince.current = null
    sceneCut.current = shown
    if (shown) placePlanes(shown)
    gl.localClippingEnabled = shown !== null
    probe.isClipping = shown !== null
    const world = shown && getMapWorld()
    if (world) (clipper.current ??= new MapClipper()).scan(world)
  }

  useEffect(() => {
    wanted.current = cut && !isPov ? toScene(cut) : null
    // A cut that is on screen moves at once. The first one waits in the frame loop until it can show without a freeze.
    if (!wanted.current || gl.localClippingEnabled) show(wanted.current)
    else waitingSince.current ??= performance.now()
  }, [cut, isPov, origin, gl])

  useEffect(
    () => () => {
      sceneCut.current = null
      gl.localClippingEnabled = false
      probe.isClipping = false
      clipper.current?.release()
    },
    [gl]
  )

  useFrame(({ camera, internal }) => {
    const world = getMapWorld()
    if (!world) return
    const maps = (clipper.current ??= new MapClipper())
    const isDue = maps.isDue()

    if (gl.localClippingEnabled) {
      if (isDue) maps.scan(world)
      probe.materials = maps.materialCount
      return
    }
    // Something that draws the picture itself, as the outlines do, draws the scene into a buffer
    if (isDue && world.children.length > 0) maps.plan(world, internal.priority > 0)
    maps.warmUp(gl, scene, camera)
    probe.isWarm = maps.isWarm
    if (waitingSince.current === null) return
    if (!probe.isWarm && performance.now() - waitingSince.current <= MAX_WAIT_MS) return
    maps.stopWaiting()
    show(wanted.current)
  })

  return null
}

export default MapCut

// The cut and what is shown of it. With an action it also changes it: `open` under a position on the screen, `deepen`,
// `back`, `clear` and `move` by so many units.
registerHlProbe('board.cut', (action?: string, a = 0, b = 0) => {
  const done =
    action === 'open'
      ? openCutUnder(a, b)
      : action === 'deepen'
        ? deepenCut()
        : action === 'back'
          ? stepBackCut()
          : action === 'clear'
            ? (clearCut(), true)
            : action === 'move'
              ? (moveCutBy(a), true)
              : undefined
  return { done, cut: useBoard.getState().cut, shown: sceneCut.current, steps: steps.length, ...probe }
})
