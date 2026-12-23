import * as THREE from 'three'
import { first, last } from 'lodash'

import { ActorDimensions } from '@components/Scene/Actors'
import { MapBoundaries } from '@components/Analyse/Data/PositionCache'

import { objCoordsToVector3 } from './geometry'

const DEFAULT_RTS_CAMERA_OFFSET = new THREE.Vector3(0, 250, 1000)
type VectorLike = { x: number; y: number; z: number }

/**
 * Get all Actors in the scene
 */
export function getSceneActors(scene: THREE.Scene): THREE.Object3D[] {
  const actors: THREE.Object3D[] = []

  scene.traverse(child => {
    if (child.name === 'actor') actors.push(child)
  })

  return actors
}

/**
 * Get a specific Actor in the scene
 */
export function getSceneActor(
  scene: THREE.Scene,
  position: 'first' | 'last'
): THREE.Object3D | undefined
export function getSceneActor(scene: THREE.Scene, entityId: number): THREE.Object3D | undefined
export function getSceneActor(scene: THREE.Scene, value: any): THREE.Object3D | undefined {
  if (typeof value === 'string') {
    switch (value) {
      case 'first':
        return first(scene.children.filter(child => child.name === 'actor'))

      case 'last':
        return last(scene.children.filter(child => child.name === 'actor'))
    }
  }

  if (typeof value === 'number') {
    scene.traverse(child => {
      if (child.name === 'actor' && child.userData.entityId === value) {
        return child
      }
    })
  }

  return undefined
}

export function getSceneProjectiles(scene: THREE.Scene, name: string): THREE.Object3D[] {
  const projectiles: THREE.Object3D[] = []

  if (!name) return projectiles

  scene.traverse(child => {
    if (child.name === name) projectiles.push(child)
  })

  return projectiles
}

export function parseMapBoundaries(boundaries: MapBoundaries) {
  const center = new THREE.Vector3(
    0.5 * (boundaries.boundaryMax.x - boundaries.boundaryMin.x),
    0.5 * (boundaries.boundaryMax.y - boundaries.boundaryMin.y),
    -boundaries.boundaryMin.z - 0.5 * ActorDimensions.z
  )

  return {
    min: objCoordsToVector3(boundaries.boundaryMin),
    max: objCoordsToVector3(boundaries.boundaryMax),
    center,
    defaultCameraOffset: boundaries.cameraOffset
      ? objCoordsToVector3(boundaries.cameraOffset)
      : DEFAULT_RTS_CAMERA_OFFSET.clone(),
    defaultRtsCenter: boundaries.rtsCenter ? objCoordsToVector3(boundaries.rtsCenter) : center,
  }
}

/** Some hand-made boundaries (cp_granary, koth_clearcut, koth_product) end up to 2600 units short of the map. */
const LIMITS_MARGIN = 3000

/**
 * The x/y area the RTS camera's orbit point stays in, in scene coordinates: the scene starts at the map's boundaryMin,
 * while `min` and `max` are Source coordinates. Null when they cannot be the map's: a map script may write other numbers
 * into the demo's world bounds, as tow_tetsudo's does.
 */
export function getOrbitLimits({ min, max }: { min: THREE.Vector3; max: THREE.Vector3 }): THREE.Box2 | null {
  const [x, y] = [max.x - min.x, max.y - min.y]
  if (!(Math.min(x, y) > 1000 && Math.max(x, y) < 65536)) return null

  return new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(x, y)).expandByScalar(LIMITS_MARGIN)
}

export function translatePointBetweenBoundaryMins(
  point: VectorLike,
  fromBoundaryMin?: VectorLike | null,
  toBoundaryMin?: VectorLike | null
) {
  if (!fromBoundaryMin || !toBoundaryMin) {
    return { x: point.x, y: point.y, z: point.z }
  }

  return {
    x: point.x + fromBoundaryMin.x - toBoundaryMin.x,
    y: point.y + fromBoundaryMin.y - toBoundaryMin.y,
    z: point.z + fromBoundaryMin.z - toBoundaryMin.z,
  }
}
