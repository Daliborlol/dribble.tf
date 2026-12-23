// Which rows of a pack's props-sky.glb belong to the 3D skybox.
//
// The converter (scripts/lib/static-props.mjs) writes every prop more than 64 units outside the map's world bounds to
// that file. On koth_product_final, tow_tetsudo_b10c, pl_divulgence_b4b and pl_downfall_b13 this also catches props at
// the edge of the playable map (cliff walls, trees), which would hang in the sky and follow the camera. They are taken
// out here, once at load, before the file's textures are requested.

import * as THREE from 'three'

import type { MapMeta } from '@highlander/map/mapMeta'

/** Source units. Over all pack maps, map edge rows lie 72 to 462 outside the bounds, sky rows 1,417 or more. */
const MAP_EDGE = 1024

/** The per-row lists of a staticProps node of this file (it is written without LODs and row light). */
const ROW_LISTS = ['staticProps', 'entities', 'origins', 'solid', 'lighting', 'models']

const matrix = new THREE.Matrix4()
const color = new THREE.Color()
const point = new THREE.Vector3()

function atMapEdge(
  [x, y, z]: number[],
  { boundaryMin: lo, boundaryMax: hi }: MapMeta['worldBounds']
): boolean {
  const dx = Math.max(lo.x - x, 0, x - hi.x)
  const dy = Math.max(lo.y - y, 0, y - hi.y)
  const dz = Math.max(lo.z - z, 0, z - hi.z)
  return Math.hypot(dx, dy, dz) < MAP_EDGE
}

/** Removes the props at the edge of the playable map from a loaded props-sky.glb. */
export function dropMapEdgeProps(root: THREE.Object3D, bounds: MapMeta['worldBounds']) {
  root.updateMatrixWorld(true)
  const nodes: THREE.Object3D[] = []
  root.traverse(node => {
    if (node.userData?.dribble?.kind === 'staticProps') nodes.push(node)
  })
  for (const node of nodes) {
    const info = node.userData.dribble
    const origins: number[][] = info.origins ?? []
    const edge = origins.map(origin => atMapEdge(origin, bounds))
    if (!edge.includes(true)) continue
    if (!edge.includes(false)) {
      node.removeFromParent()
      continue
    }
    const meshes: THREE.InstancedMesh[] = []
    node.traverse(child => {
      if ((child as THREE.InstancedMesh).isInstancedMesh) meshes.push(child as THREE.InstancedMesh)
    })
    for (const mesh of meshes) {
      if (info.merged) dropTriangles(mesh, origins, edge)
      else dropInstances(mesh, edge)
    }
    for (const key of ROW_LISTS) {
      if (Array.isArray(info[key]))
        info[key] = info[key].filter((_: unknown, i: number) => !edge[i])
    }
    info.instances = info.origins.length
  }
}

function dropInstances(mesh: THREE.InstancedMesh, edge: boolean[]) {
  let kept = 0
  edge.forEach((drop, i) => {
    if (drop) return
    mesh.getMatrixAt(i, matrix)
    mesh.setMatrixAt(kept, matrix)
    if (mesh.instanceColor) {
      mesh.getColorAt(i, color)
      mesh.setColorAt(kept, color)
    }
    kept += 1
  })
  mesh.count = kept
}

/**
 * The merged node (static_props_baked) holds its rows in one geometry per material without saying which vertex is
 * whose. Edge and sky rows stand thousands of units apart, so a triangle belongs to the row with the nearest origin.
 */
function dropTriangles(mesh: THREE.InstancedMesh, origins: number[][], edge: boolean[]) {
  const { geometry } = mesh
  const index = geometry.index
  if (!index) return
  mesh.getMatrixAt(0, matrix)
  matrix.premultiply(mesh.matrixWorld)
  const kept: number[] = []
  for (let i = 0; i < index.count; i += 3) {
    point.fromBufferAttribute(geometry.attributes.position, index.getX(i)).applyMatrix4(matrix)
    let row = 0
    let best = Infinity
    for (let r = 0; r < origins.length; r++) {
      const [x, y, z] = origins[r]
      const distance = (point.x - x) ** 2 + (point.y - z) ** 2 + (point.z + y) ** 2 // glTF = (x, z, -y) of Source
      if (distance >= best) continue
      best = distance
      row = r
    }
    if (!edge[row]) kept.push(index.getX(i), index.getX(i + 1), index.getX(i + 2))
  }
  if (kept.length) geometry.setIndex(kept)
  else mesh.removeFromParent()
}
