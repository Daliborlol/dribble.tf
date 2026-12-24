import type * as THREE from 'three'

import type { Cut } from '@live/shared/protocol'

// The hole in the map in scene coordinates, for the raycasts of the cameras and tools. cut.ts keeps it up to date; it is
// here so that the viewer does not have to load the drawing code to ask.

export const sceneCut: { current: Cut | null } = { current: null }

/** Whether a point of the map is cut away. The hole is a square, as the clipping planes of the materials are. */
export const isCutAway = ({ x, y, z }: THREE.Vector3): boolean => {
  const { current: cut } = sceneCut
  return cut !== null && z > cut.z && Math.abs(x - cut.x) < cut.r && Math.abs(y - cut.y) < cut.r
}
