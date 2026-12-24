import { addEffect } from '@react-three/fiber'
import type * as THREE from 'three'

//
// ─── THE MAP'S BOUNDS TREES ─────────────────────────────────────────────────────
//
// Rays against the map are fast only with bounds trees (@utils/bvh), and those are built a few
// ms a frame by one caller: ensureBoundsTrees counts its calls as frames, so a second caller
// would give trees to meshes that must not have one. This is that caller, for the RTS camera and
// for the drawing tools in every camera mode. It runs while someone holds on to it.
//
// Small and free of the drawing code, because the camera needs it from the first frame.
//

let bvh: typeof import('@utils/bvh') | undefined
let isLoading = false

let holders = 0
let stop: (() => void) | null = null
let scene: THREE.Object3D | null = null
let world: THREE.Object3D | undefined
let isReady = false
let lastCheck = 0

/** How often the listeners hear whether the map's meshes are still the same, in ms. */
const CHECK_MS = 1000
const listeners = new Set<(world: THREE.Object3D | null) => void>()

const step = () => {
  // World mounts its group once and swaps the maps inside it
  if (!world?.parent) world = scene?.getObjectByName('world')

  const wasReady = isReady
  if (!world || world.children.length === 0) isReady = false
  else if (bvh) isReady = bvh.ensureBoundsTrees(world)
  else if (!isLoading) {
    isLoading = true
    import('@utils/bvh').then(module => (bvh = module), console.error)
  }

  const now = performance.now()
  // At once when the map can be searched: another one may have taken the place of what is known
  if (world && (now - lastCheck >= CHECK_MS || (isReady && !wasReady))) {
    lastCheck = now
    listeners.forEach(listener => listener(world!))
  }
}

/**
 * Builds the trees of the map in this scene and keeps them up to date as meshes come and go, until the function it
 * returns is called. Any number of holders share one builder.
 */
export const retainMapTrees = (inScene: THREE.Object3D): (() => void) => {
  if (scene !== inScene) {
    scene = inScene
    world = undefined
    isReady = false
  }
  holders++
  if (!stop) {
    stop = addEffect(step)
    // The first holder would wait a frame for an answer that is there already
    step()
  }

  let isHeld = true
  return () => {
    if (!isHeld) return
    isHeld = false
    if (--holders > 0) return
    stop?.()
    stop = null
    scene = null
    world = undefined
    isReady = false
    listeners.forEach(listener => listener(null))
  }
}

/** Every mesh of the map has its tree: rays are fast and may be cast. False while nobody holds the trees. */
export const areMapTreesReady = () => isReady

/** The group the map's meshes are in, while someone holds the trees. */
export const getMapWorld = () => world

/**
 * Tells about once a second, while the trees are held, which group the map is in, and null once when nobody holds
 * them any more. For what is kept about the map's meshes besides the trees.
 */
export const watchMapWorld = (listener: (world: THREE.Object3D | null) => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
