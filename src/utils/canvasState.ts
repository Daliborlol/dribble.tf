import { getRootState, type RootState } from '@react-three/fiber'
import type * as THREE from 'three'

/**
 * The state of the canvas that draws this scene, for code outside of React. Not getRootState: while a layer draws
 * through a portal (as in POV), that is the portal's copy, which keeps the camera it was mounted with.
 */
export const getCanvasState = (scene: THREE.Scene): RootState | undefined => {
  let state = getRootState(scene)
  while (state?.previousRoot) state = state.previousRoot.getState()
  return state
}
