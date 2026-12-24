import * as THREE from 'three'

import { useInstance } from '@zus/store'

//
// ─── THE CAMERA AND THE TOOLS ───────────────────────────────────────────────────
//

type Controls = {
  name?: string
  pointerTool?: boolean
  boostWithShift?: boolean
  setPointerTool?: (on: boolean) => void
}

/** The controls of the camera mode that is on; none in POV. */
export const cameraControls = (): Controls | undefined =>
  (useInstance.getState().threeScene as THREE.Scene & { controls?: Controls }).controls

/** Gives the left button and one finger to the tools, or back to the camera. */
export const givePointer = (on: boolean) => {
  const controls = cameraControls()
  if (controls?.setPointerTool) controls.setPointerTool(on)
  else if (controls?.name === 'rts') controls.pointerTool = on
}

/** Tells whether the picture has another view than when it was asked the last time. */
export class ViewWatch {
  private readonly before = new THREE.Matrix4()
  private readonly now = new THREE.Matrix4()

  hasMoved(camera: THREE.Camera): boolean {
    this.now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const [a, b] = [this.now.elements, this.before.elements]
    // A camera that comes to rest creeps for a while, by less than a pixel
    const isSame = a.every((value, i) => Math.abs(value - b[i]) <= 1e-4 * Math.max(1, Math.abs(value)))
    if (!isSame) this.before.copy(this.now)
    return !isSame
  }
}
