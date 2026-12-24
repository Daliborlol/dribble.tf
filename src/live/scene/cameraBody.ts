import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

//
// ─── A CAMERA IN THE AIR ────────────────────────────────────────────────────────
//

/** From the back to the front of the lens, in units. */
export const CAMERA_LENGTH = 20

/** A film camera looking down -z, with some light from above painted on: the scene has none for it. */
export const createCameraGeometry = (): THREE.BufferGeometry => {
  const body = new THREE.BoxGeometry(8, 9, 14)
  const lens = new THREE.CylinderGeometry(4.6, 2.4, 6, 14).rotateX(-Math.PI / 2).translate(0, 0, -10)
  const reels = [-3.4, 3.8].map(z =>
    new THREE.CylinderGeometry(3.6, 3.6, 5, 16).rotateZ(Math.PI / 2).translate(0, 7.6, z)
  )
  const parts = [body, lens, ...reels]
  const geometry = mergeGeometries(parts)
  parts.forEach(part => part.dispose())

  const normals = geometry.getAttribute('normal')
  const shade = new Float32Array(normals.count * 3)
  for (let i = 0; i < normals.count; i++) {
    const light = 0.55 + 0.45 * Math.max(0, normals.getY(i) * 0.8 + Math.abs(normals.getX(i)) * 0.45)
    shade.fill(light, i * 3, i * 3 + 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(shade, 3))
  geometry.deleteAttribute('normal')
  geometry.deleteAttribute('uv')
  return geometry
}
