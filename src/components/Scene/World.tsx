import { useRef, useState, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'

import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { GLTF, GLTFLoader } from 'three/examples/jsm/Addons.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

import { ActorDimensions } from '@components/Scene/Actors'

import mapChunkingConfig from '@constants/mapChunking.json'
import { MapVisibilityMetadata } from '@constants/types'
import { useInstance, useStore } from '@zus/store'
import { getMapVisibilityUrl } from '@utils/game'
import { dropOtherMapModels, loadMapModel } from '@utils/mapDownload'
import {
  MapConversion,
  fetchMapConversion,
  getMapFileUrl,
  getMapFolder,
  getMapModelUrl,
  isCachedMapConversion,
  publicMapIdentity,
} from '@utils/mapAssets'
import { useHlSetting } from '@highlander/extras/hooks'
import {
  BspMaterialInfo,
  BspMaterials,
  MAP_WIREFRAME_MATERIAL,
  applyBspMaterials,
  isSharedMapMaterial,
} from '@highlander/map/bspMaterials'
import { collectMapNodes } from '@highlander/map/mapNodes'
import { batchStaticBrushes } from '@highlander/map/staticBatch'
import { freezeGeometryAfterFirstDraw } from '@highlander/perf/sceneUpdate'
import '@highlander/map/probes'
import { StaticProps, usePackPakProps, usePackSkyProps, useStockProps } from '@highlander/map/StaticProps'
import { Skybox3D } from '@highlander/map/Skybox3D'
import { getAssetSetting, useAssetSetting } from '@pack/hooks'
import { getAssetItem, loadPackItem, subscribeAssetItems } from '@pack/items'
import { useMapPropPoses } from '@pack/mapPropPoses'
import { loadPackGltf, warmUpObject } from '@pack/loaders'
import { assetPackFile, getAssetPackState, isAssetPackSettled, resolveAssetPack } from '@pack/pack'
import { acquirePackTexture, releasePackTexture, setPackWorldInfo } from '@pack/textures'

const INVISIBLE_TOOL_MATERIALS = new Set([
  'toolsnodraw',
  'toolsclip',
  'toolsplayerclip',
  'toolsnpcclip',
  'toolstrigger',
  'toolscapture',
  'toolsnobuild',
  'toolsregenerate',
  'toolsrespawn',
  'toolsareaportal',
  'toolsoccluder',
  'toolsblockbullets',
  'toolshint',
  'toolsskip',
  'toolsfog',
  'toolsskybox',
])

// Entity prefixes that are game-logic helpers and should never be rendered.
// These may appear in older GLB files that were exported before the VMF filter
// was updated to strip them.
const INVISIBLE_NODE_PREFIXES = ['team_control_point']

function isInvisibleToolMaterial(materialName: string): boolean {
  const name = materialName.toLowerCase()
  const baseName = name.includes('/') ? name.split('/').pop()! : name
  // toolsinvisible, toolsinvisibleladder, toolsinvisibledisplacement (villa, process), ...2 (sultry)
  return baseName.startsWith('toolsinvisible') || INVISIBLE_TOOL_MATERIALS.has(baseName)
}

// Opaque materials of the older textured maps that TF2 draws from both sides ($nocull in their VMT): open sheets
// and shells without modelled backs. The GLBs mark every material double-sided, so they cannot tell.
const TWO_SIDED_MATERIALS =
  /\/(props_2fort\/(blue_window|chimney|corrugated_metal|lantern|roof_metal|sniper_fence)|props_decker\/tf2_crane|props_farm\/(drain_pipe|lamp|silo)|props_forest\/wall019|props_manor\/(cardboard_box_sheet|portrait|table_01b)|props_mining\/factory_pipe|props_skybox\/(horizon_facade|windmill)|props_spytech\/time_card_machine|props_trainyard\/train_loader|water\/waterfall|crasher\/tarp)/

function isInvisibleEntityNode(nodeName: string): boolean {
  const name = nodeName.toLowerCase()
  return INVISIBLE_NODE_PREFIXES.some(prefix => name.startsWith(prefix))
}

// three looks a material's program up again every time it moves between a plain, an instanced and a skinned mesh, so
// the older textured maps, which mix hundreds of each, get one copy per kind.
const materialPerMeshKind = (material: THREE.Material) => ({
  plain: material,
  instanced: material.clone(),
  skinned: material.clone(),
})

const MAP_UNTEXTURED_MATERIALS = materialPerMeshKind(new THREE.MeshStandardMaterial({ color: 'white' }))
const MAP_WIREFRAME_MATERIALS = materialPerMeshKind(MAP_WIREFRAME_MATERIAL)

const MAP_CHUNKING_ENABLED = mapChunkingConfig.enabled

type MapPipeline = 'bsp-to-glb' | 'textured'

interface LoadedMap {
  root: THREE.Group
  pipeline: MapPipeline
  folder: string
  conversion: MapConversion | null
  lightmap: THREE.Texture | null
  /** assets.mapTextures when this load picked its files; the pack props follow it, not the live setting. */
  mapTextures?: boolean
  /** A textured world from the asset pack (asset contract 12.5): its materials, made before it was shown. */
  pack?: { materials: BspMaterials; textureKeys: string[]; released: boolean }
  /** Older textured maps: the GLB's own material of every mesh, which the other render modes replace. */
  ownMaterials?: Map<THREE.Mesh, THREE.Material | THREE.Material[]>
}

export interface WorldProps {
  map: string
  mode?: 'textured' | 'untextured' | 'wireframe'
}

export const World = (props: WorldProps) => {
  const ref = useRef<THREE.Group>(null)
  const cameraWorldPositionRef = useRef(new THREE.Vector3())
  const chunkRootsByNameRef = useRef<Map<string, THREE.Object3D>>(new Map())
  const visibilityCullingEnabledRef = useRef(false)
  const currentClusterRef = useRef<number | null>(null)
  const mapLoadRequestIdRef = useRef(0)
  const visibilityRequestIdRef = useRef(0)
  const bspMaterialsRef = useRef<BspMaterials | null>(null)
  const [loadedMap, setLoadedMap] = useState<LoadedMap | null>(null)
  // Skinned props baked in their reference pose (older textured GLBs) take their default-sequence pose from the pack.
  useMapPropPoses(loadedMap?.root ?? null)
  const [mapOverlay, setMapOverlay] = useState<THREE.Group | null>()
  const [mapVisibility, setMapVisibility] = useState<MapVisibilityMetadata | null>(null)
  const { map, mode } = props
  const mapModel = loadedMap?.root ?? null
  const scene = useThree(state => state.scene)
  const gl = useThree(state => state.gl)
  const camera = useThree(state => state.camera)

  const bounds = useStore(state => state.scene.bounds)
  const mapRetries = useInstance(state => state.mapRetries)
  const brightness = useHlSetting<number>('map.brightness') ?? 1
  const showRespawnVisualizers = useHlSetting<boolean>('map.respawnVisualizers') ?? false
  const fogSetting = useHlSetting<boolean>('map.fog') ?? false
  const brightnessRef = useRef(brightness)
  brightnessRef.current = brightness

  // Briefly ensure the map is cleared when the map changes
  // to prevent lingering of the previous map
  useEffect(() => {
    setLoadedMap(null)
    setMapOverlay(null)
    chunkRootsByNameRef.current = new Map()
    visibilityCullingEnabledRef.current = false
    currentClusterRef.current = null
    useInstance.getState().setMapNodes(undefined)
    useInstance.getState().setRuntimePerf({
      visibleChunkCount: 0,
      currentCluster: null,
    })
    setMapVisibility(null)

    return () => {
      useInstance.getState().setMapNodes(undefined)
    }
  }, [map])

  useEffect(() => {
    if (!MAP_CHUNKING_ENABLED) {
      setMapVisibility(null)
      return
    }

    const visibilityUrl = getMapVisibilityUrl(map)
    if (!visibilityUrl) {
      setMapVisibility(null)
      return
    }

    const requestId = ++visibilityRequestIdRef.current

    fetch(visibilityUrl)
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to load visibility metadata: ${response.status}`)
        }
        return response.json()
      })
      .then(data => {
        if (requestId !== visibilityRequestIdRef.current) return
        setMapVisibility(isMapVisibilityMetadata(data) ? data : null)
      })
      .catch(() => {
        if (requestId === visibilityRequestIdRef.current) {
          setMapVisibility(null)
        }
      })

    return () => {
      if (visibilityRequestIdRef.current === requestId) {
        visibilityRequestIdRef.current += 1
      }
    }
  }, [map])

  // Load the map model. bsp-to-glb maps (conversion.json pipeline) load files.model plus the lightmap
  // atlas; older maps load textured_compressed.glb. Failures end in
  // mapStatus 'missing' or 'error', which MapNotice shows (no blocking alerts).
  useEffect(() => {
    const requestId = ++mapLoadRequestIdRef.current
    const isStale = () => requestId !== mapLoadRequestIdRef.current
    const { setMapStatus } = useInstance.getState()
    const folder = getMapFolder(map)
    dropOtherMapModels(folder)

    if (!folder) {
      setMapStatus({ state: 'missing', message: `No converted geometry for ${map}` })
      return
    }
    setMapStatus({ state: 'loading', folder })

    let pipeline: MapPipeline | undefined
    const load = async () => {
      // Asset contract 3.5: the pack resolves before conversion.json; a settled pack adds no await.
      if (!isAssetPackSettled()) {
        await resolveAssetPack()
        if (isStale()) return
      }
      const request = fetchMapConversion(map)
      const conversion = await request
      if (isStale()) return
      // Without it the map would pass for one of the older textured ones, whose model a bsp-to-glb folder does not have
      if (!conversion && !isCachedMapConversion(map, request)) {
        throw new Error(`conversion.json of ${folder} did not load`)
      }
      pipeline = conversion?.pipeline === 'bsp-to-glb' ? 'bsp-to-glb' : 'textured'

      // Textured world from the asset pack (contract 12.5); any failure falls back to the public files. A folder
      // whose public files are an older textured GLB (koth_product_final) loads a pack world as well when its
      // entry lists one: the pack world is a bsp-to-glb world from the same BSP (as/product).
      const mapTextures = getAssetSetting('mapTextures')
      const packFiles = packWorldFiles(folder, conversion, mode)
      if (packFiles) {
        const packed = await loadPackWorld(packFiles, folder, conversion, {
          gl,
          camera,
          scene,
          brightness: brightnessRef.current,
        })
        if (isStale()) {
          if (packed) disposeLoadedMap(packed)
          return
        }
        if (packed) {
          setLoadedMap(packed)
          return
        }
      }
      setPackWorldInfo(folder, packFiles ? 'fallback' : null)
      const modelUrl = getMapModelUrl(map, conversion)
      if (!modelUrl) throw new Error(`No model file for ${map}`)

      const lightmapFile = pipeline === 'bsp-to-glb' ? conversion?.lightmap?.file : undefined
      const lightmapUrl = lightmapFile ? getMapFileUrl(map, lightmapFile) : undefined
      const [gltf, lightmap] = await Promise.all([
        loadMapModel(
          folder,
          modelUrl,
          `${map} (${pipeline === 'bsp-to-glb' ? 'geometry' : 'textured'})`
        ).then(bytes => (isStale() ? null : parseMapModel(bytes, modelUrl))),
        lightmapUrl
          ? loadLightmap(lightmapUrl, conversion?.lightmap?.uvChannel ?? 0)
          : Promise.resolve(null),
      ])
      if (isStale() || !gltf?.scene) {
        lightmap?.dispose()
        return
      }
      const ownMaterials = pipeline === 'textured' ? prepareTexturedMap(gltf.scene) : undefined
      setLoadedMap({
        root: gltf.scene,
        pipeline,
        folder,
        conversion,
        lightmap,
        mapTextures,
        ownMaterials,
      })
    }

    load().catch(error => {
      if (isStale()) return
      const status = (error as { response?: Response })?.response?.status
      const message = error instanceof Error ? error.message : String(error)
      setMapStatus({ state: status === 404 ? 'missing' : 'error', folder, pipeline, message })
      console.error(`Unable to load map: ${map} (${mode})`, error)
    })

    return () => {
      if (mapLoadRequestIdRef.current === requestId) {
        mapLoadRequestIdRef.current += 1
      }
    }
  }, [map, mode, mapRetries])

  // Free the GPU resources of a replaced map (module-level shared materials stay).
  useEffect(() => {
    if (!loadedMap) return
    return () => disposeLoadedMap(loadedMap)
  }, [loadedMap])

  useEffect(() => {
    if (!mapModel || !MAP_CHUNKING_ENABLED) {
      chunkRootsByNameRef.current = new Map()
      visibilityCullingEnabledRef.current = false
      currentClusterRef.current = null
      useInstance.getState().setRuntimePerf({
        visibleChunkCount: 0,
        currentCluster: null,
      })
      return
    }

    const chunkRootsByName = collectChunkRoots(mapModel)
    chunkRootsByNameRef.current = chunkRootsByName
    currentClusterRef.current = null
    setChunkRootVisibility(chunkRootsByName, true)
    useInstance.getState().setRuntimePerf({
      visibleChunkCount: chunkRootsByName.size,
      currentCluster: null,
    })

    if (!mapVisibility) {
      visibilityCullingEnabledRef.current = false
      return
    }

    const missingChunkNames = mapVisibility.chunkNames.filter(
      chunkName => !chunkRootsByName.has(chunkName)
    )

    if (missingChunkNames.length > 0) {
      visibilityCullingEnabledRef.current = false
      setChunkRootVisibility(chunkRootsByName, true)
      console.warn(
        `Visibility culling disabled for ${map}: missing chunk roots ${missingChunkNames.join(', ')}`
      )
      return
    }

    visibilityCullingEnabledRef.current = true
  }, [map, mapModel, mapVisibility])

  useFrame(state => {
    const chunkRootsByName = chunkRootsByNameRef.current
    if (chunkRootsByName.size === 0) return

    if (!visibilityCullingEnabledRef.current || !mapVisibility || !ref.current) {
      if (currentClusterRef.current !== null) {
        setChunkRootVisibility(chunkRootsByName, true)
        currentClusterRef.current = null
        useInstance.getState().setRuntimePerf({
          visibleChunkCount: chunkRootsByName.size,
          currentCluster: null,
        })
      }
      return
    }

    const cameraWorldPosition = state.camera.getWorldPosition(cameraWorldPositionRef.current)
    const currentCluster = getClusterIndexForWorldPoint(
      cameraWorldPosition,
      ref.current,
      mapVisibility
    )

    if (currentCluster < 0) {
      if (currentClusterRef.current !== -1) {
        setChunkRootVisibility(chunkRootsByName, true)
        currentClusterRef.current = -1
        useInstance.getState().setRuntimePerf({
          visibleChunkCount: chunkRootsByName.size,
          currentCluster: -1,
        })
      }
      return
    }

    if (currentCluster === currentClusterRef.current) {
      return
    }

    const visibleChunkIndices = mapVisibility.visibleChunksByCluster[currentCluster]
    if (!Array.isArray(visibleChunkIndices) || visibleChunkIndices.length === 0) {
      setChunkRootVisibility(chunkRootsByName, true)
      currentClusterRef.current = -1
      useInstance.getState().setRuntimePerf({
        visibleChunkCount: chunkRootsByName.size,
        currentCluster: -1,
      })
      return
    }

    setChunkVisibilityForCluster(
      chunkRootsByName,
      mapVisibility.chunkNames,
      visibleChunkIndices
    )
    currentClusterRef.current = currentCluster
    useInstance.getState().setRuntimePerf({
      visibleChunkCount: visibleChunkIndices.length,
      currentCluster,
    })
  })

  // Update map overlay materials
  useEffect(() => {
    if (mapOverlay) {
      mapOverlay.traverse((child: THREE.Object3D) => {
        traverseMaterials(child, (material: any) => {
          // if (material.map) material.map.encoding = THREE.sRGBEncoding
          // if (material.emissiveMap) material.emissiveMap.encoding = THREE.sRGBEncoding
          material.depthWrite = true
          material.needsUpdate = true

          material.polygonOffset = true
          material.polygonOffsetUnits = 1
          material.polygonOffsetFactor = -10
          material.vertexColors = false
        })
      })
    }
  }, [mapOverlay, mode])

  // bsp-to-glb nodes start with their converter visibility: the 3D skybox is hidden, brush entities that
  // start hidden (initiallyVisible false) wait for runtime code. A layout effect, because Skybox3D mounts in
  // the same commit and shows its node in a passive effect, which runs before this component's.
  useLayoutEffect(() => {
    if (loadedMap?.pipeline === 'bsp-to-glb') applyBspInitialVisibility(loadedMap.root)
  }, [loadedMap])

  // Freeze the static map, then publish the brush-entity nodes (F6 moves and toggles them) and the
  // ready status.
  useEffect(() => {
    if (loadedMap) {
      freezeStaticMapSubtree(loadedMap.root)
      if (loadedMap.pack) {
        loadedMap.root.traverse(node => {
          if ((node as THREE.Mesh).isMesh) freezeGeometryAfterFirstDraw(node as THREE.Mesh)
        })
      }
    }

    if (mapOverlay) {
      freezeStaticMapSubtree(mapOverlay)
    }

    if (loadedMap) {
      const { setMapNodes, setMapStatus } = useInstance.getState()
      setMapNodes(loadedMap.pipeline === 'bsp-to-glb' ? collectMapNodes(loadedMap.root) : new Map())
      setMapStatus({ state: 'ready', folder: loadedMap.folder, pipeline: loadedMap.pipeline })
    }
  }, [loadedMap, mapOverlay])

  // Update map model materials
  useEffect(() => {
    if (!loadedMap) return
    const mapModel = loadedMap.root

    if (loadedMap.pack) {
      // Materials were made, and their programs compiled, before the pack world was shown (load above).
      bspMaterialsRef.current = loadedMap.pack.materials
      return () => {
        if (bspMaterialsRef.current === loadedMap.pack?.materials) bspMaterialsRef.current = null
      }
    }

    if (loadedMap.pipeline === 'bsp-to-glb') {
      // One shared material per kind (src/highlander/map/bspMaterials.ts). Vertex colours are the
      // albedo (texdata reflectivity) and the lightmap lights them, so none of the textured-GLB fixes
      // below apply.
      const materials = applyBspMaterials(mapModel, {
        mode: mode ?? 'textured',
        lightmap: loadedMap.lightmap,
        lightmapRange: loadedMap.conversion?.lightmap?.range ?? 1,
        brightness: brightnessRef.current,
      })
      bspMaterialsRef.current = materials

      return () => {
        if (bspMaterialsRef.current === materials) bspMaterialsRef.current = null
        materials.dispose()
      }
    }

    const replacement =
      mode === 'untextured'
        ? MAP_UNTEXTURED_MATERIALS
        : mode === 'wireframe'
          ? MAP_WIREFRAME_MATERIALS
          : null
    loadedMap.ownMaterials?.forEach((material, mesh) => {
      if (!replacement) mesh.material = material
      else if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) mesh.material = replacement.skinned
      else if ((mesh as THREE.InstancedMesh).isInstancedMesh) mesh.material = replacement.instanced
      else mesh.material = replacement.plain
    })
  }, [loadedMap, mode])

  // Map brightness (settings.highlander.map.brightness) scales the lightmap without a reload.
  useEffect(() => {
    bspMaterialsRef.current?.setBrightness(brightness)
  }, [brightness, loadedMap, mode])

  // Respawn-room visualizer meshes (material hiddenByDefault) follow map.respawnVisualizers.
  useEffect(() => {
    if (loadedMap?.pipeline !== 'bsp-to-glb') return
    loadedMap.root.traverse(node => {
      const info = node.userData.dribbleMaterial as BspMaterialInfo | undefined
      if (info?.hiddenByDefault) node.visible = showRespawnVisualizers
    })
  }, [loadedMap, mode, showRespawnVisualizers])

  // Fog from the map's env_fog_controller (bsp-to-glb maps, setting map.fog).
  useEffect(() => {
    const fog = loadedMap?.pipeline === 'bsp-to-glb' ? loadedMap.conversion?.fog : null
    if (!fogSetting || !fog?.enabled || !Array.isArray(fog.color)) return
    const [r, g, b] = fog.color.map(value => Math.min(255, Math.max(0, Number(value) || 0)) / 255)
    const sceneFog = new THREE.Fog(
      new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
      fog.start,
      fog.end
    )
    scene.fog = sceneFog
    return () => {
      if (scene.fog === sceneFog) scene.fog = null
    }
  }, [scene, loadedMap, fogSetting])

  // Reposition the world to the center of the scene bounds
  useEffect(() => {
    // Not entirely sure if this logic is correct
    const x = bounds.center.x - bounds.max.x
    const y = -bounds.center.y - bounds.min.y
    const z = ActorDimensions.z * 0.5

    ref.current?.position.copy(bounds.center).add(new THREE.Vector3(x, y, z))
    ref.current?.updateMatrix()
  }, [bounds])

  // as/perf: the world group's matrix is composed here, not on every frame. A group that composes its matrix
  // every frame marks its world matrix dirty every frame, which made three recompute the world matrix of every
  // node of the (frozen) map, its props and overlays on every frame.
  useLayoutEffect(() => {
    ref.current?.updateMatrix()
  }, [])

  // PAK static props (task M2): props.glb shares the world group's transform and material rules. The
  // URL comes from the loaded map's own folder, so a render between a map change and the reset above
  // never pairs the new map name with the previous map's file list.
  const propsFile = loadedMap?.pipeline === 'bsp-to-glb' ? loadedMap.conversion?.files?.props : undefined
  const propsUrl = loadedMap && propsFile ? getMapFileUrl(loadedMap.folder, propsFile) : undefined
  // Stock props of a local asset pack (asset contract 9 "M3-props"), beside props.glb.
  const stockProps = useStockProps(
    loadedMap?.pipeline === 'bsp-to-glb' ? loadedMap.folder : undefined,
    loadedMap?.conversion ?? null
  )

  // Textured PAK props of the pack (M3-props2) replace props.glb when assets.mapTextures was on at load. A pack world
  // over an older textured folder (no public props.glb) draws them too.
  const pakProps = usePackPakProps(
    loadedMap?.pipeline === 'bsp-to-glb' && loadedMap.mapTextures && (propsUrl || loadedMap.pack)
      ? loadedMap.folder
      : undefined,
    loadedMap?.conversion ?? null
  )
  // A props-pak.glb that failed or was skipped falls back to public props.glb (per-item fallback, asset contract 3.6).
  const pakKey = pakProps?.key
  const pakUnavailable = useSyncExternalStore(subscribeAssetItems, () => {
    const state = pakKey ? getAssetItem(pakKey)?.state : undefined
    return state === 'failed' || state === 'skipped'
  })
  const pakPropsDrawn = pakProps && !pakUnavailable ? pakProps : null
  // The 3D skybox and its props (as/mapfx): pack worlds only, while assets.enabled and assets.skybox3d are on.
  const skyboxSetting = useAssetSetting('skybox3d')
  const assetsEnabled = useAssetSetting('enabled')
  const skybox3d = skyboxSetting && assetsEnabled
  const skyProps = usePackSkyProps(loadedMap?.pack ? loadedMap.folder : undefined, loadedMap?.conversion ?? null)

  return (
    // Account for valve maps using different axis system
    <group ref={ref} name="world" rotation={[Math.PI / 2, 0, 0]} matrixAutoUpdate={false}>
      {mapModel ? <primitive object={mapModel} /> : null}
      {loadedMap?.pack && skybox3d && (mode ?? 'textured') === 'textured' ? (
        <Skybox3D
          key={loadedMap.root.uuid}
          root={loadedMap.root}
          folder={loadedMap.folder}
          props={skyProps}
          mode={mode ?? 'textured'}
        />
      ) : null}
      {mapOverlay ? <primitive object={mapOverlay} /> : null}
      {pakPropsDrawn ? (
        <StaticProps
          key={pakPropsDrawn.key}
          url={pakPropsDrawn.url}
          itemKey={pakPropsDrawn.key}
          mode={mode ?? 'textured'}
          packTextures
        />
      ) : propsUrl ? (
        <StaticProps url={propsUrl} mode={mode ?? 'textured'} />
      ) : null}
      {stockProps ? (
        <StaticProps
          key={`${stockProps.key}:${!!loadedMap?.mapTextures}`}
          source="stock"
          url={stockProps.url}
          itemKey={stockProps.key}
          mode={mode ?? 'textured'}
          packTextures={loadedMap?.mapTextures}
        />
      ) : null}
    </group>
  )
}

function isMapVisibilityMetadata(data: unknown): data is MapVisibilityMetadata {
  if (!data || typeof data !== 'object') return false

  const candidate = data as Record<string, unknown>
  return (
    candidate.version === 2 &&
    candidate.transform === 'gltf-to-source:x,-z,y' &&
    Array.isArray(candidate.chunkNames) &&
    Array.isArray(candidate.chunkBounds) &&
    Array.isArray(candidate.planes) &&
    Array.isArray(candidate.nodes) &&
    Array.isArray(candidate.leafClusters) &&
    Array.isArray(candidate.visibleChunksByCluster)
  )
}

function collectChunkRoots(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const chunkRootsByName = new Map<string, THREE.Object3D>()

  root.traverse(node => {
    if (/^chunk_\d+_\d+$/.test(node.name)) {
      chunkRootsByName.set(node.name, node)
    }
  })

  return chunkRootsByName
}

function setChunkRootVisibility(chunkRootsByName: Map<string, THREE.Object3D>, visible: boolean) {
  chunkRootsByName.forEach(chunkRoot => {
    chunkRoot.visible = visible
  })
}

function setChunkVisibilityForCluster(
  chunkRootsByName: Map<string, THREE.Object3D>,
  chunkNames: string[],
  visibleChunkIndices: number[]
) {
  const visibleChunkIndexSet = new Set(visibleChunkIndices)

  chunkNames.forEach((chunkName, chunkIndex) => {
    const chunkRoot = chunkRootsByName.get(chunkName)
    if (!chunkRoot) return
    chunkRoot.visible = visibleChunkIndexSet.has(chunkIndex)
  })
}

// bsp-to-glb node visibility at load: the 3D skybox (drawn x16 around sky_camera in game) stays hidden,
// and brush-entity parents start as the converter marked them (initiallyVisible false: func_brush
// StartDisabled, rendermode 6/10 collision brushes).
function applyBspInitialVisibility(root: THREE.Object3D) {
  root.traverse(node => {
    const info = node.userData?.dribble
    if (!info) return
    if (info.kind === 'skybox3d' || info.hiddenByDefault === true) {
      node.visible = false
    } else if (info.kind === 'brushEntity' || info.kind === 'respawnVisualizer') {
      node.visible = info.initiallyVisible !== false
    }
  })
}

function freezeStaticMapSubtree(root: THREE.Object3D) {
  root.traverse(node => {
    node.matrixAutoUpdate = false
    // as/perf: a frozen leaf never changes its own matrix, so three's per-frame scene update skips it; whenever an
    // ancestor moves (doors, trains, the 3D skybox) the update reaches it forced, as before
    if (node.children.length === 0) node.matrixWorldAutoUpdate = false

    if (node.type !== 'Mesh') return

    const mesh = node as THREE.Mesh
    if (!mesh.geometry.boundingBox) {
      mesh.geometry.computeBoundingBox()
    }
    if (!mesh.geometry.boundingSphere) {
      mesh.geometry.computeBoundingSphere()
    }
    mesh.frustumCulled = true
  })

  root.updateMatrixWorld(true)
}

const WHITE = new THREE.Color(1, 1, 1)

/**
 * Nearly every material of these GLBs has KHR_materials_specular, for a single factor, which makes GLTFLoader build a
 * physical material. A standard one with that factor (three's lights_physical_fragment, ior 1.5) draws the same
 * picture and takes about a fifth less script time per draw.
 */
function standardMapMaterial(material: THREE.Material, side: THREE.Side): THREE.Material {
  const physical = material as THREE.MeshPhysicalMaterial
  const plain =
    physical.isMeshPhysicalMaterial &&
    !physical.specularIntensityMap &&
    !physical.specularColorMap &&
    physical.specularColor.equals(WHITE)
  if (!plain) {
    const copy = material.clone()
    copy.side = side
    return copy
  }
  const standard = new THREE.MeshStandardMaterial().copy(physical)
  standard.side = side
  standard.onBeforeCompile = shader => {
    shader.uniforms.mapSpecular = { value: physical.specularIntensity }
    shader.fragmentShader = `uniform float mapSpecular;\n${shader.fragmentShader.replace(
      '#include <lights_physical_fragment>',
      `#include <lights_physical_fragment>
      material.specularColor = mix( vec3( 0.04 * mapSpecular ), diffuseColor.rgb, metalnessFactor );
      material.specularF90 = mix( mapSpecular, 1.0, metalnessFactor );`
    )}`
  }
  standard.customProgramCacheKey = () => 'map-specular'
  return standard
}

/**
 * Once per loaded textured GLB, before it is shown: hides what the game never draws, and draws opaque surfaces from
 * the front only, as TF2 does. Returns each mesh's own material.
 */
function prepareTexturedMap(root: THREE.Object3D) {
  const ownMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  const prepared = new Map<THREE.Material, THREE.Material | THREE.Material[]>()

  const prepare = (material: THREE.Material, skinned: boolean) => {
    material.vertexColors = false
    // Skinned props keep the loader's choice: two of them blend (sawblade blur, oil spill)
    if (!skinned) material.depthWrite = true
    // three draws a blended two-sided material twice, back faces first, and looks its program up each time. The same
    // two passes as two materials need no lookup.
    if (material.transparent && material.side === THREE.DoubleSide) {
      return [
        standardMapMaterial(material, THREE.BackSide),
        standardMapMaterial(material, THREE.FrontSide),
      ]
    }
    const keepSide =
      material.transparent ||
      material.alphaTest > 0 ||
      TWO_SIDED_MATERIALS.test(material.name.toLowerCase())
    return standardMapMaterial(material, keepSide ? material.side : THREE.FrontSide)
  }

  root.traverse(node => {
    // Hide invisible game-logic entity nodes (e.g. team_control_point brushes)
    if (isInvisibleEntityNode(node.name)) node.visible = false

    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    const material = mesh.material as THREE.Material // a GLB primitive has one
    // Hide invisible tool materials (nodraw, clip, trigger, etc.)
    if (isInvisibleToolMaterial(material.name)) mesh.visible = false

    let own = prepared.get(material)
    if (!own) {
      own = prepare(material, (mesh as THREE.SkinnedMesh).isSkinnedMesh === true)
      prepared.set(material, own)
    }
    if (Array.isArray(own)) {
      const { geometry } = mesh
      const count = geometry.index?.count ?? geometry.attributes.position.count
      geometry.clearGroups()
      geometry.addGroup(0, count, 0)
      geometry.addGroup(0, count, 1)
    }
    mesh.material = own
    ownMaterials.set(mesh, own)
  })
  return ownMaterials
}

function disposeLoadedMap(loaded: LoadedMap) {
  if (loaded.pack && !loaded.pack.released) {
    loaded.pack.released = true
    loaded.pack.materials.dispose()
    loaded.pack.textureKeys.forEach(releasePackTexture)
  }
  const textures = new Set<THREE.Texture>()
  loaded.root.traverse(node => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.geometry?.dispose()
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) (mesh as THREE.InstancedMesh).dispose()
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) (mesh as THREE.SkinnedMesh).skeleton.dispose()
    const own = loaded.ownMaterials?.get(mesh) ?? mesh.material
    const materials = Array.isArray(own) ? own : [own]
    materials.forEach(material => {
      if (!material || isSharedMapMaterial(material)) return
      Object.values(material).forEach(value => {
        // Pack textures are shared and released above, never disposed here.
        if (value instanceof THREE.Texture && !value.userData.dribblePack) textures.add(value)
      })
      material.dispose()
    })
  })
  if (loaded.lightmap) textures.add(loaded.lightmap)
  textures.forEach(texture => texture.dispose())
}

function getMapLocalPoint(worldPoint: THREE.Vector3, mapRoot: THREE.Object3D): THREE.Vector3 | null {
  mapRoot.updateWorldMatrix(true, false)

  const inverseWorldMatrix = new THREE.Matrix4().copy(mapRoot.matrixWorld)
  if (inverseWorldMatrix.determinant() === 0) {
    return null
  }

  return worldPoint.clone().applyMatrix4(inverseWorldMatrix.invert())
}

function convertGltfPointToSource(point: THREE.Vector3): [number, number, number] {
  return [point.x, -point.z, point.y]
}

function getLeafIndexForSourcePoint(
  sourcePoint: [number, number, number],
  metadata: MapVisibilityMetadata
): number {
  let nodeIndex = 0

  while (Number.isInteger(nodeIndex) && nodeIndex >= 0) {
    if (nodeIndex >= metadata.nodes.length) return -1

    const [planeIndex, frontChild, backChild] = metadata.nodes[nodeIndex]
    const plane = metadata.planes[planeIndex]
    if (!plane) return -1

    const distance =
      sourcePoint[0] * plane[0] + sourcePoint[1] * plane[1] + sourcePoint[2] * plane[2] - plane[3]
    nodeIndex = distance >= 0 ? frontChild : backChild
  }

  const leafIndex = -nodeIndex - 1
  return leafIndex >= 0 && leafIndex < metadata.leafClusters.length ? leafIndex : -1
}

function getClusterIndexForLeaf(leafIndex: number, metadata: MapVisibilityMetadata): number {
  if (leafIndex < 0 || leafIndex >= metadata.leafClusters.length) {
    return -1
  }

  const clusterIndex = metadata.leafClusters[leafIndex]
  return Number.isInteger(clusterIndex) && clusterIndex >= 0 ? clusterIndex : -1
}

function getClusterIndexForWorldPoint(
  worldPoint: THREE.Vector3,
  mapRoot: THREE.Object3D | null,
  metadata: MapVisibilityMetadata | null
): number {
  if (!mapRoot || !metadata) {
    return -1
  }

  const mapLocalPoint = getMapLocalPoint(worldPoint, mapRoot)
  if (!mapLocalPoint) {
    return -1
  }

  const leafIndex = getLeafIndexForSourcePoint(convertGltfPointToSource(mapLocalPoint), metadata)
  return getClusterIndexForLeaf(leafIndex, metadata)
}

//
// ─── HELPERS ────────────────────────────────────────────────────────────────────
//

// Useful resource: https://github.com/donmccurdy/three-gltf-viewer/blob/master/src/viewer.js

// Every map GLB, old and new, is EXT_meshopt_compression + KHR_mesh_quantization.
function parseMapModel(bytes: ArrayBuffer, url: string): Promise<GLTF> {
  return new GLTFLoader()
    .setCrossOrigin('anonymous')
    .setMeshoptDecoder(MeshoptDecoder)
    .parseAsync(bytes, THREE.LoaderUtils.extractUrlBase(url))
}

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

interface PackWorldFiles {
  world: string
  lightmap: string
  conversion: string
}

/**
 * The pack world files of a folder (contract 12.5), or null: pack not ready, assets.enabled or
 * assets.mapTextures off, a render mode other than textured (untextured and wireframe keep the public look), no
 * world in the entry, or an entry built from another BSP (3.5; StaticProps logs that once). Synchronous, so a
 * page without a pack adds no await to the map load.
 */
function packWorldFiles(
  folder: string,
  conversion: MapConversion | null,
  mode: WorldProps['mode']
): PackWorldFiles | null {
  const pack = getAssetPackState()
  if (pack.status !== 'ready' || (mode ?? 'textured') !== 'textured') return null
  if (!getAssetSetting('enabled') || !getAssetSetting('mapTextures')) return null
  const entry = pack.manifest?.maps?.[folder]
  const files = entry?.files
  if (!entry || !files?.world || !files.lightmap || !files.conversion) return null
  const identity = publicMapIdentity(conversion)
  if (
    !identity ||
    entry.mapName !== identity.mapName ||
    canonicalJson(entry.publicProps ?? null) !== canonicalJson(identity.props)
  )
    return null
  if (!assetPackFile(files.world) || !assetPackFile(files.lightmap) || !assetPackFile(files.conversion))
    return null
  return { world: files.world, lightmap: files.lightmap, conversion: files.conversion }
}

/**
 * Loads the pack's conversion.json, world.glb and lightmap (one converter run), acquires every texture the
 * world's materials name, builds the materials and compiles their programs before the world is shown (4.3).
 * Null when any of the three files fails (each warns once through loadPackItem); a missing texture only leaves
 * its material on the flat albedo.
 */
async function loadPackWorld(
  files: PackWorldFiles,
  folder: string,
  conversion: MapConversion | null,
  ctx: { gl: THREE.WebGLRenderer; camera: THREE.Camera; scene: THREE.Scene; brightness: number }
): Promise<LoadedMap | null> {
  const packConversion = await loadPackItem(files.conversion, async url => {
    const response = await fetch(url, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`conversion.json answered ${response.status}`)
    return (await response.json()) as MapConversion
  })
  if (!packConversion?.lightmap) return null
  const [gltf, lightmap] = await Promise.all([
    loadPackItem(files.world, loadPackGltf),
    loadPackItem(files.lightmap, async url => {
      const texture = await loadLightmap(url, packConversion.lightmap?.uvChannel ?? 0)
      if (!texture) throw new Error('lightmap failed to load')
      return texture
    }),
  ])
  if (!gltf?.scene || !lightmap) {
    lightmap?.dispose()
    if (gltf?.scene) disposeLoadedMap({ root: gltf.scene, pipeline: 'bsp-to-glb', folder, conversion, lightmap: null })
    return null
  }
  const keys = new Set<string>()
  gltf.scene.traverse(node => {
    const material = (node as THREE.Mesh).material as THREE.Material | undefined
    const record = (material && !Array.isArray(material) ? material.userData?.dribble?.texture : null) as
      | { key?: string; blend?: { key?: string }; detail?: { key?: string } }
      | null
    if (record?.key) keys.add(record.key)
    if (record?.blend?.key) keys.add(record.blend.key)
    if (record?.detail?.key) keys.add(record.detail.key)
  })
  const textureKeys = [...keys].sort()
  const loaded = await Promise.all(textureKeys.map(key => acquirePackTexture(key, ctx.gl)))
  const textures = new Map(textureKeys.map((key, i) => [key, loaded[i]]))
  const materials = applyBspMaterials(gltf.scene, {
    mode: 'textured',
    lightmap,
    lightmapRange: packConversion.lightmap.range ?? 1,
    brightness: ctx.brightness,
    textures,
  })
  // as/perf: one draw per material for the static brush entities (func_illusionary, unnamed func_brush)
  batchStaticBrushes(gltf.scene)
  // Overlays (as/mapfx) lie 0.5 units over their faces: they must not catch the world raycasts (RTS centre,
  // stickers, floor probes), which would then report a surface that is not there.
  gltf.scene.traverse(node => {
    if (node.userData?.dribble?.kind === 'overlays') node.traverse(child => (child.raycast = () => {}))
  })
  await warmUpObject(ctx.gl, gltf.scene, ctx.camera, ctx.scene)
  const bound = loaded.filter(Boolean).length
  setPackWorldInfo(folder, 'pack', { textures: textureKeys.length, bound, failed: textureKeys.length - bound })
  return {
    root: gltf.scene,
    pipeline: 'bsp-to-glb',
    folder,
    conversion,
    lightmap,
    mapTextures: true,
    pack: { materials, textureKeys, released: false },
  }
}

// The atlas has no padding between faces, so no mipmaps (they would bleed) and linear filtering.
async function loadLightmap(url: string, uvChannel: number): Promise<THREE.Texture | null> {
  try {
    const texture = await new THREE.TextureLoader().setCrossOrigin('anonymous').loadAsync(url)
    texture.flipY = false
    texture.colorSpace = THREE.SRGBColorSpace
    texture.channel = uvChannel
    texture.generateMipmaps = false
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.needsUpdate = true
    return texture
  } catch (error) {
    // The geometry still renders with its flat albedo colours.
    console.warn(`Map lightmap unavailable: ${url}`, error)
    return null
  }
}

function traverseMaterials(
  object: THREE.Object3D,
  callback: (material: THREE.Material, node: THREE.Object3D) => void
) {
  object.traverse((node: THREE.Object3D) => {
    if (node.type === 'Mesh') {
      const m = node as THREE.Mesh
      const materials = Array.isArray(m.material) ? m.material : [m.material]

      materials.forEach((material: THREE.Material) => callback(material, node))
    }
  })
}
