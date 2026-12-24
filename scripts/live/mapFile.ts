// A converted map as the viewer has it in its scene, for tests that draw on real geometry in Node: the same meshes
// under the same turned `world` group, with bounds trees, hidden where the viewer hides them. The group stands at the
// origin, so the scene's coordinates are Source units here.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { NodeIO, type Node as GltfNode } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { MeshoptDecoder } from 'meshoptimizer'
import * as THREE from 'three'
// The package's main entry is a CommonJS build that would bring a second copy of three
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh/src/index.js'

THREE.Mesh.prototype.raycast = acceleratedRaycast

const MAPS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'models', 'maps')

// World.tsx hides these in the older textured maps
const TOOL_MATERIALS =
  /^tools(invisible|nodraw|clip|playerclip|npcclip|trigger|capture|nobuild|regenerate|respawn|areaportal|occluder|blockbullets|hint|skip|fog|skybox)/

export type MapFile = {
  world: THREE.Group
  /** conversion.json and map-meta.json of the folder. */
  conversion: any
  meta: any
  triangles: number
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
let isReady = false

async function addFile(world: THREE.Group, file: string, isOlderMap: boolean) {
  if (!isReady) {
    await MeshoptDecoder.ready
    io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
    isReady = true
  }
  const document = await io.read(file)
  const geometries = new Map<unknown, THREE.BufferGeometry>()
  let triangles = 0

  const visit = (node: GltfNode, parent: THREE.Object3D) => {
    const group = new THREE.Group()
    group.name = node.getName()
    group.userData = { ...node.getExtras() }
    group.matrixAutoUpdate = false
    group.matrix.fromArray(node.getMatrix())
    parent.add(group)

    const info = group.userData.dribble
    if (info?.kind === 'skybox3d' || info?.hiddenByDefault === true) group.visible = false
    else if (info?.kind === 'brushEntity' || info?.kind === 'respawnVisualizer')
      group.visible = info.initiallyVisible !== false
    if (isOlderMap && group.name.toLowerCase().startsWith('team_control_point')) group.visible = false

    const instances = node.getExtension<any>('EXT_mesh_gpu_instancing')
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const position = primitive.getAttribute('POSITION')
      if (primitive.getMode() !== 4 || !position) continue
      let geometry = geometries.get(primitive)
      if (!geometry) {
        geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(position.getArray()!, 3, position.getNormalized()))
        const indices = primitive.getIndices()
        if (indices) geometry.setIndex(new THREE.BufferAttribute(indices.getArray()!, 1))
        geometry.boundsTree = new MeshBVH(geometry, { indirect: true })
        geometries.set(primitive, geometry)
      }
      const count = (geometry.index ?? geometry.attributes.position).count / 3

      const source = primitive.getMaterial()
      const name = (source?.getName() ?? '').toLowerCase()
      const kind = (source?.getExtras() as any)?.dribble?.kind
      const isTwoSided = isOlderMap
        ? source?.getAlphaMode() === 'BLEND' && source.getDoubleSided()
        : kind === 'water' || kind === 'visualizer'
      const material = new THREE.MeshBasicMaterial({ side: isTwoSided ? THREE.DoubleSide : THREE.FrontSide })

      let mesh: THREE.Mesh
      if (instances) {
        const translation = instances.getAttribute('TRANSLATION')
        const rotation = instances.getAttribute('ROTATION')
        const scale = instances.getAttribute('SCALE')
        const total = (translation ?? rotation ?? scale).getCount()
        const instanced = new THREE.InstancedMesh(geometry, material, total)
        const t = new THREE.Vector3()
        const r = new THREE.Quaternion()
        const s = new THREE.Vector3(1, 1, 1)
        const matrix = new THREE.Matrix4()
        for (let i = 0; i < total; i++) {
          if (translation) t.fromArray(translation.getElement(i, []))
          if (rotation) r.fromArray(rotation.getElement(i, [])).normalize()
          if (scale) s.fromArray(scale.getElement(i, []))
          instanced.setMatrixAt(i, matrix.compose(t, r, s))
        }
        mesh = instanced
        triangles += count * total
      } else {
        mesh = new THREE.Mesh(geometry, material)
        triangles += count
      }
      mesh.matrixAutoUpdate = false
      if ((source?.getExtras() as any)?.dribble?.hiddenByDefault) mesh.visible = false
      if (isOlderMap && TOOL_MATERIALS.test(name.split('/').pop()!)) mesh.visible = false
      group.add(mesh)
    }
    node.listChildren().forEach(child => visit(child, group))
  }

  const root = new THREE.Group()
  world.add(root)
  for (const scene of document.getRoot().listScenes().slice(0, 1))
    scene.listChildren().forEach(node => visit(node, root))
  return triangles
}

/** The map of a folder under public/models/maps, with its props when it has some. */
export async function loadMapFile(folder: string): Promise<MapFile> {
  const directory = path.join(MAPS, folder)
  const read = (name: string) => {
    const file = path.join(directory, name)
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  }
  const conversion = read('conversion.json')
  const world = new THREE.Group()
  world.name = 'world'
  world.rotation.x = Math.PI / 2
  world.updateMatrix()

  const isOlderMap = conversion?.pipeline !== 'bsp-to-glb'
  let triangles = await addFile(
    world,
    path.join(directory, isOlderMap ? 'textured_compressed.glb' : conversion.files.model),
    isOlderMap
  )
  if (conversion?.files?.props) triangles += await addFile(world, path.join(directory, conversion.files.props), false)
  world.updateMatrixWorld(true)
  return { world, conversion, meta: read('map-meta.json'), triangles }
}

/**
 * A camera as the RTS view has it: looking at a point from so many units away, `pitch` degrees down from level, from
 * the heading `heading` (degrees). With the viewer's field of view of 90 degrees over the height of the picture.
 */
export function rtsView(
  target: THREE.Vector3Like,
  distance: number,
  pitch: number,
  heading: number,
  width = 1280,
  height = 720
) {
  const camera = new THREE.PerspectiveCamera(90, width / height, 10, 15000)
  const down = THREE.MathUtils.degToRad(pitch)
  const around = THREE.MathUtils.degToRad(heading)
  camera.up.set(0, 0, 1)
  camera.position.set(
    target.x + Math.cos(around) * Math.cos(down) * distance,
    target.y + Math.sin(around) * Math.cos(down) * distance,
    target.z + Math.sin(down) * distance
  )
  camera.lookAt(target.x, target.y, target.z)
  camera.updateMatrixWorld(true)
  return { camera, width, height }
}

/** Where a point of the scene is on the screen of a view, in pixels from its top left corner. */
export function toScreen(point: THREE.Vector3Like, view: { camera: THREE.Camera; width: number; height: number }) {
  const projected = new THREE.Vector3(point.x, point.y, point.z).project(view.camera)
  return {
    x: ((projected.x + 1) / 2) * view.width,
    y: ((1 - projected.y) / 2) * view.height,
    isInFront: projected.z < 1,
  }
}
