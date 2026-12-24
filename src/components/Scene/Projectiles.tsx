import React, { useRef, useState, useEffect, useMemo, useCallback, Suspense } from 'react'

import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { Trail, useGLTF } from '@react-three/drei'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'

import { CachedProjectile } from '@components/Analyse/Data/ProjectileCache'
import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { ErrorBoundary } from '@components/Misc/ErrorBoundary'
import { useStore, useInstance, getState } from '@zus/store'
import { MAX_FRAME_MS, renderTickOf, useRenderTick } from '@utils/tickData'

import { TEAM_MAP } from '@constants/mappings'
import {
  angleVectorsFromSourceAnglesDeg,
  createStaleFrameGuard,
  degreesToRadians,
  guardedLerpProgress,
  objCoordsToVector3,
} from '@utils/geometry'
import { getAsset } from '@utils/misc'

import { NEUTRAL, TEAM_FX, teamKey } from '@highlander/constants'
import { getHlSetting, useExtras, useHlSetting } from '@highlander/extras/hooks'
import type { HighlanderExtras } from '@highlander/extras/types'
import { packParticlesDrawing } from '@highlander/combat/packParticles'
import { CRIT_GLOW_RADIUS, CRIT_GLOW_SOFTNESS, critGlowOpacity, DEFLECT_RING_RADIUS } from '@highlander/combat/combatData'
import { cylinderX, FxInstances, makeFxMaterial, pixelScaleOf, RibbonBatch } from '@highlander/combat/fx'
import { baseRecord, pointList, recordingEnabled, resetRecord } from '@highlander/combat/frameRecord'
import { landedPoseAt } from '@highlander/combat/landing'
import {
  deflectIndexAt,
  directionAt,
  landedEnd,
  makeEntityMatch,
  matchEntity,
  positionAt,
  projectilesDrawnAt,
  projectilesDrawnIn,
  projectileTeamAt,
  quatForwardX,
  quatLookBack,
} from '@highlander/combat/projectileData'
import { getProjectileSource } from '@highlander/combat/projectileSource'
import { frameTime } from '@highlander/combat/time'
import { playerViewDrawn, povCameraOwner } from '@highlander/combat/view'
import type { ViewResolver } from '@highlander/combat/combatData'
import {
  DESPAWN_EXPLOSION_COLOR,
  despawnExplosionsAt,
  forEachSmokePuff,
  ROCKET_TRAIL_SAMPLES,
  SMOKE_COLOR,
  SMOKE_TICKS,
  TRAIL_HEAD_ALPHA,
  TRAIL_MIN_PIXELS,
  TRAIL_SAMPLES,
  trailPoints,
  trailStyle,
} from '@highlander/combat/trails'
import '@highlander/combat/probes'
// Data source (task X2): once the extras serve the projectiles, the base cache is released and its compact copy
// serves `props.projectiles` (DemoViewer's getProjectilesAtTick) and the source split from then on.
import '@highlander/memory/projectileMemory'

//
// ─── CONSTANTS ──────────────────────────────────────────────────────────────────
//

const TELEPORT_LERP_DISTANCE = 4096
// A step of more ticks than these is a seek: what one frame may advance in playback (forwardStepLimit), and always less
// than the 50 the seek buttons step
const MIN_FORWARD_STEP_LIMIT = 12
const MAX_FORWARD_STEP_LIMIT = 49
const PROJECTILE_POSITION_SMOOTH_SECONDS = 0.05
const PROJECTILE_ROTATION_SMOOTH_SECONDS = 0.08
const EXPLOSION_DURATION_MS = 200
const EXPLOSION_MAX_RADIUS = 40
const EXPLOSION_MAX_OPACITY = 0.4

// Team colors for trails/explosions
const TEAM_COLORS: Record<string, string> = {
  red: '#cf4a2e',
  blue: '#5885a2',
}

const TRAIL_FALLBACK_COLOR = '#999999'
const DEFAULT_EXPLOSION_COLOR = '#cccccc'

// Trail config per projectile type (MeshLine trails — not used for rockets)
const TRAIL_CONFIG: Record<string, { baseWidth: number; length: number; opacity: number }> = {
  pipebomb: { baseWidth: 10, length: 1, opacity: 1 },
  stickybomb: { baseWidth: 10, length: 2, opacity: 1 },
  healingBolt: { baseWidth: 10, length: 2, opacity: 1 },
  default: { baseWidth: 10, length: 2, opacity: 1 },
}

// How long to keep a frozen trail target alive so the trail can decay (ms).
const FROZEN_TRAIL_DURATION_MS = 1500

// All projectile types that should have trails (smoke or MeshLine)
const TRAILABLE_TYPES = new Set(['rocket', ...Object.keys(TRAIL_CONFIG)])

// Rocket smoke trail config
const SMOKE_MAX_PUFFS = 64
const SMOKE_PUFF_LIFETIME_MS = 800
const SMOKE_SPAWN_INTERVAL = 8 // spawn a puff every N units of travel
const SMOKE_PUFF_START_SCALE = 6
const SMOKE_PUFF_END_SCALE = 4
const SMOKE_PUFF_START_OPACITY = 1.0
const SMOKE_PUFF_COLOR_START = new THREE.Color('#c8c8c8')
const SMOKE_PUFF_COLOR_END = new THREE.Color('#707070')

//
// ─── INTERPOLATION HELPERS ──────────────────────────────────────────────────────
//

function smoothingAlpha(smoothSeconds: number, delta: number): number {
  return 1 - Math.exp(-delta / Math.max(smoothSeconds, 0.0001))
}

function interpolatePosition(
  current: THREE.Vector3,
  next: THREE.Vector3,
  progress: number,
  out: THREE.Vector3
): THREE.Vector3 {
  if (current.distanceTo(next) > TELEPORT_LERP_DISTANCE) {
    return out.copy(current)
  }
  return out.copy(current).lerp(next, progress)
}

//
// ─── ORIENTATION OF THE LEGACY PATH ─────────────────────────────────────────────
//

/** A rocket along its flight to the next sample, or along its networked angles when that is the same or no flight. */
function rocketQuaternion({ position, positionNext, rotation }: InterpolatedProjectile): THREE.Quaternion {
  const direction = objCoordsToVector3(positionNext).sub(position)
  const length = direction.length()
  if (length < 0.001 || length > TELEPORT_LERP_DISTANCE) {
    direction.copy(angleVectorsFromSourceAnglesDeg({ pitch: rotation.x, yaw: rotation.y }).forward)
  }
  return quatLookBack(direction.normalize(), new THREE.Quaternion())
}

/** The pipe and sticky GLBs are Y-up exports: their x, y and z are y, z and x of the Source model. */
const GRENADE_MODEL_BASIS = new THREE.Quaternion(0.5, 0.5, 0.5, 0.5)

/** Orientation of a pipe or sticky from its networked QAngle (degrees; x pitch, y yaw, z roll). */
function grenadeQuaternion(angles: { x: number; y: number; z: number }): THREE.Quaternion {
  const euler = new THREE.Euler(degreesToRadians(angles.z), degreesToRadians(angles.x), degreesToRadians(angles.y), 'ZYX')
  return new THREE.Quaternion().setFromEuler(euler).multiply(GRENADE_MODEL_BASIS)
}

//
// ─── PROJECTILE MODEL ───────────────────────────────────────────────────────────
//

const PROJECTILE_MODEL_KEYS: Record<string, string[]> = {
  rocket: ['rocket_shared'],
  pipebomb: ['pipebomb_red', 'pipebomb_blue'],
  stickybomb: ['stickybomb_red', 'stickybomb_blue'],
}

function normalizeProjectileModelKey(type: string, team: string): string {
  const key = `${type}_${team}`
  const validKeys = PROJECTILE_MODEL_KEYS[type]
  if (validKeys && validKeys.includes(key)) return key
  if (validKeys && validKeys.length > 0) return validKeys[0]
  return key
}

export interface ProjectileModelProps {
  type: 'rocket' | 'pipebomb' | 'stickybomb'
  team: string
  backface?: boolean
}

const projectileModelUrl = (type: string, team: string) =>
  getAsset(`/models/projectiles/${normalizeProjectileModelKey(type, team)}.glb`)

export const ProjectileModel = (props: ProjectileModelProps) => {
  const model = projectileModelUrl(props.type, props.team)
  const gltf = useGLTF(model, true)

  // One clone per loaded model. A projectile component stays mounted when its entity id passes to a projectile of
  // the other team (a seek across entity-id reuse), so the clone must follow the model, not the first mount (D12).
  const scene = useMemo(() => SkeletonUtils.clone(gltf.scene), [gltf.scene])
  // The pipebomb and stickybomb models are skinned: each clone gets its own skeleton, whose bone texture three
  // creates on the first draw. Only Skeleton.dispose() frees it, and r3f never disposes a <primitive>.
  useEffect(
    () => () =>
      scene.traverse(node => {
        if ((node as THREE.SkinnedMesh).isSkinnedMesh) (node as THREE.SkinnedMesh).skeleton.dispose()
      }),
    [scene]
  )

  return (
    <group>
      <primitive object={scene} />
    </group>
  )
}

// The legacy path's meshes share module-level geometries and materials, or dispose their own on unmount:
// r3f frees JSX-created objects only from an idle-priority task that never runs here, so each demo load (the
// legacy path mounts while the extras load) and each projectile left them allocated.
const fallbackGeometry = new THREE.SphereGeometry(4)
const fallbackMaterials = new Map<string, THREE.MeshBasicMaterial>()
const explosionGeometry = new THREE.SphereGeometry(1, 12, 8)

function fallbackMaterial(color: string): THREE.MeshBasicMaterial {
  let material = fallbackMaterials.get(color)
  if (!material) fallbackMaterials.set(color, (material = new THREE.MeshBasicMaterial({ color })))
  return material
}

const ProjectileFallback = ({ color = TRAIL_FALLBACK_COLOR }: { color?: string }) => (
  <mesh geometry={fallbackGeometry} material={fallbackMaterial(color)} />
)

// A failed model file leaves its projectiles as plain spheres. The loader's cache keeps the failure for this time,
// or each new rocket would ask for the file again. After it new projectiles ask, and those still there by themselves.
const MODEL_RETRY_MS = 3000
const MODEL_RETRY_DELAYS = [MODEL_RETRY_MS, 10000, 30000, 60000]
const failedModels = new Map<string, ReturnType<typeof setTimeout>>()

function keepFailedModel(url: string) {
  if (failedModels.has(url)) return
  failedModels.set(url, setTimeout(() => dropFailedModel(url), MODEL_RETRY_MS))
}

function dropFailedModel(url: string) {
  // Another projectile may have asked again since: its request or its model stays
  if (!failedModels.has(url)) return
  clearTimeout(failedModels.get(url))
  failedModels.delete(url)
  useGLTF.clear(url)
}

const ProjectileBody = ({ color, ...model }: ProjectileModelProps & { color?: string }) => {
  const url = projectileModelUrl(model.type, model.team)
  return (
    <ErrorBoundary
      key={url}
      name={`${model.type} model`}
      fallback={<ProjectileFallback color={color} />}
      retryDelays={MODEL_RETRY_DELAYS}
      onError={() => keepFailedModel(url)}
      onRetry={() => dropFailedModel(url)}
    >
      <Suspense fallback={<ProjectileFallback color={color} />}>
        <ProjectileModel {...model} />
      </Suspense>
    </ErrorBoundary>
  )
}

//
// ─── INTERPOLATED PROJECTILE ────────────────────────────────────────────────────
//

export interface InterpolatedProjectile extends CachedProjectile {
  positionPrev: CachedProjectile['position']
  positionNext: CachedProjectile['position']
  positionNext2: CachedProjectile['position']
  rotationNext: CachedProjectile['rotation']
}

//
// ─── EXPLOSION EFFECT ───────────────────────────────────────────────────────────
//

interface Explosion {
  id: number
  position: THREE.Vector3
  type: string
  teamNumber: number
  startTime: number
}

const ExplosionEffect = ({
  explosion,
  onComplete,
}: {
  explosion: Explosion
  onComplete: (id: number) => void
}) => {
  const meshRef = useRef<THREE.Mesh>(null)

  // Each explosion fades its own material (the geometry is shared); freed when the explosion ends or is cleared
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: DEFAULT_EXPLOSION_COLOR,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: EXPLOSION_MAX_OPACITY,
      }),
    []
  )
  useEffect(() => () => material.dispose(), [material])

  useFrame(() => {
    if (!meshRef.current) return

    const elapsed = performance.now() - explosion.startTime
    const progress = Math.min(elapsed / EXPLOSION_DURATION_MS, 1)

    const scale = EXPLOSION_MAX_RADIUS * (1 - Math.pow(1 - progress, 3))
    meshRef.current.scale.setScalar(scale)

    material.opacity = EXPLOSION_MAX_OPACITY * (1 - progress)

    if (progress >= 1) {
      onComplete(explosion.id)
    }
  })

  return (
    <mesh ref={meshRef} position={explosion.position} geometry={explosionGeometry} material={material} />
  )
}

// Shared interface for trail target data (used by both smoke trails and MeshLine trails)
interface TrailTargetData {
  entityId: number
  type: string
  teamNumber: number
  position: CachedProjectile['position']
  positionNext: CachedProjectile['position']
  frozen: boolean
  frozenAt: number
}

//
// ─── ROCKET SMOKE TRAIL ─────────────────────────────────────────────────────────
//
// Particle-based smoke trail for rockets. Uses InstancedMesh with a ring buffer
// of smoke puffs. Puffs are spawned at intervals along the rocket's path, expand
// over their lifetime, and fade out. When the rocket detonates, existing puffs
// continue their lifecycle naturally.
//

interface SmokePuff {
  position: THREE.Vector3
  spawnTime: number
  alive: boolean
}

const _smokeMatrix = new THREE.Matrix4()
const _smokeScale = new THREE.Vector3()
const _smokeColor = new THREE.Color()

const smokeVertexShader = /* glsl */ `
  attribute float instanceOpacity;
  varying vec3 vColor;
  varying float vOpacity;

  void main() {
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif
    vOpacity = instanceOpacity;

    vec4 mvPosition = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      mvPosition = instanceMatrix * mvPosition;
    #endif
    mvPosition = modelViewMatrix * mvPosition;
    gl_Position = projectionMatrix * mvPosition;
  }
`

const smokeFragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying float vOpacity;

  void main() {
    gl_FragColor = vec4(vColor, vOpacity);
  }
`

const RocketSmokeTrail = ({ data }: { data: TrailTargetData }) => {
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const puffsRef = useRef<SmokePuff[]>([])
  const lastSpawnPos = useRef<THREE.Vector3 | null>(null)
  const interpolatedPos = useRef(new THREE.Vector3())
  const smoothedPos = useRef(new THREE.Vector3())
  const hasInit = useRef(false)
  const opacityArray = useRef(new Float32Array(SMOKE_MAX_PUFFS))
  const opacityAttr = useRef<THREE.InstancedBufferAttribute | null>(null)
  const staleGuard = useRef(createStaleFrameGuard(data.position))

  // Keep latest position data in refs
  const posRef = useRef(data.position)
  const posNextRef = useRef(data.positionNext)
  const frozenRef = useRef(data.frozen)
  posRef.current = data.position
  posNextRef.current = data.positionNext
  frozenRef.current = data.frozen

  // The mesh, its geometry (which carries this trail's opacity attribute) and its material are this trail's own,
  // created here and disposed on unmount; r3f never disposes a <primitive>
  const mesh = useMemo(() => {
    const geometry = new THREE.SphereGeometry(1, 6, 4)
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: smokeVertexShader,
      fragmentShader: smokeFragmentShader,
    })
    const instanced = new THREE.InstancedMesh(geometry, material, SMOKE_MAX_PUFFS)
    instanced.frustumCulled = false
    return instanced
  }, [])
  useEffect(
    () => () => {
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      mesh.dispose()
    },
    [mesh]
  )

  // Attach per-instance opacity attribute and initialize mesh
  useEffect(() => {
    if (meshRef.current) {
      meshRef.current.count = 0
      const attr = new THREE.InstancedBufferAttribute(opacityArray.current, 1)
      attr.setUsage(THREE.DynamicDrawUsage)
      meshRef.current.geometry.setAttribute('instanceOpacity', attr)
      opacityAttr.current = attr
    }
  }, [])

  useFrame((_, delta) => {
    if (!meshRef.current || !opacityAttr.current) return

    const now = performance.now()
    const frameProgress = useInstance.getState().frameProgress
    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, data.position, playing)
    const alpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)

    // Update current position (same logic as TrailTarget)
    if (!frozenRef.current) {
      const pos = objCoordsToVector3(posRef.current)
      const posNext = objCoordsToVector3(posNextRef.current)
      interpolatePosition(pos, posNext, lerpProgress, interpolatedPos.current)

      if (!hasInit.current) {
        smoothedPos.current.copy(interpolatedPos.current)
        hasInit.current = true
      } else {
        smoothedPos.current.lerp(interpolatedPos.current, alpha)
      }

      // Spawn puffs based on travel distance
      const currentPos = smoothedPos.current
      if (lastSpawnPos.current === null) {
        lastSpawnPos.current = currentPos.clone()
      }

      const distSinceLastSpawn = currentPos.distanceTo(lastSpawnPos.current)
      if (distSinceLastSpawn >= SMOKE_SPAWN_INTERVAL) {
        const numPuffs = Math.floor(distSinceLastSpawn / SMOKE_SPAWN_INTERVAL)
        const dir = currentPos.clone().sub(lastSpawnPos.current).normalize()

        for (let i = 0; i < numPuffs && puffsRef.current.length < SMOKE_MAX_PUFFS; i++) {
          const spawnPos = lastSpawnPos.current
            .clone()
            .add(dir.clone().multiplyScalar(SMOKE_SPAWN_INTERVAL * (i + 1)))

          puffsRef.current.push({
            position: spawnPos,
            spawnTime: now,
            alive: true,
          })
        }

        if (puffsRef.current.length >= SMOKE_MAX_PUFFS) {
          puffsRef.current = puffsRef.current.filter(p => p.alive)
        }

        lastSpawnPos.current.copy(currentPos)
      }
    }

    // Update all puffs
    const mesh = meshRef.current
    let visibleCount = 0

    for (let i = 0; i < puffsRef.current.length; i++) {
      const puff = puffsRef.current[i]
      const age = now - puff.spawnTime
      const lifeProgress = age / SMOKE_PUFF_LIFETIME_MS

      if (lifeProgress >= 1) {
        puff.alive = false
        continue
      }

      // Scale: expand over lifetime
      const scale =
        SMOKE_PUFF_START_SCALE +
        (SMOKE_PUFF_END_SCALE - SMOKE_PUFF_START_SCALE) * lifeProgress

      // Opacity: true alpha fade from 1 → 0
      const opacity = SMOKE_PUFF_START_OPACITY * (1 - lifeProgress)

      _smokeScale.setScalar(scale)
      _smokeMatrix.makeScale(_smokeScale.x, _smokeScale.y, _smokeScale.z)
      _smokeMatrix.setPosition(puff.position)

      mesh.setMatrixAt(visibleCount, _smokeMatrix)

      // Color: lerp from light grey → darker grey
      _smokeColor.copy(SMOKE_PUFF_COLOR_START).lerp(SMOKE_PUFF_COLOR_END, lifeProgress)
      mesh.setColorAt(visibleCount, _smokeColor)

      // Per-instance opacity
      opacityArray.current[visibleCount] = opacity

      visibleCount++
    }

    // Clean up dead puffs periodically
    if (puffsRef.current.length > SMOKE_MAX_PUFFS * 0.75) {
      puffsRef.current = puffsRef.current.filter(p => p.alive)
    }

    mesh.count = visibleCount
    if (mesh.instanceMatrix) mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    opacityAttr.current.needsUpdate = true
  })

  return (
    <primitive ref={meshRef} object={mesh} />
  )
}

//
// ─── TRAIL TARGET ───────────────────────────────────────────────────────────────
//
// Trail targets are decoupled from projectile model components. Each trail target
// is an invisible Object3D whose position is updated to match its projectile.
// The Trail component uses the `target` prop to follow this Object3D.
// When a projectile disappears, its trail target freezes in place (stops moving)
// and the Trail naturally decays. The trail target component is never unmounted
// during this transition, so the Trail's internal point buffer is preserved.
//

function resolveTrailColor(type: string, teamNumber: number): string {
  if (type === 'healingBolt') return '#e8d44d'
  const team = TEAM_MAP[teamNumber]
  return TEAM_COLORS[team] ?? TRAIL_FALLBACK_COLOR
}

function useTrailConfig(baseWidth: number = 10) {
  const controlsMode = useStore(state => state.scene.controls.mode)
  const isPov = controlsMode === 'pov'

  return useMemo(() => {
    const width = isPov ? baseWidth : baseWidth * 0.9
    const attenuation = (t: number) => 0.5 * width * t

    return { width, attenuation, isPov }
  }, [isPov, baseWidth])
}

const TrailTarget = ({ data }: { data: TrailTargetData }) => {
  const targetRef = useRef<THREE.Object3D>(null)
  const trailRef = useRef<any>(null)
  const interpolatedPos = useRef(new THREE.Vector3())
  const smoothedPos = useRef(new THREE.Vector3())
  const hasInit = useRef(false)
  const staleGuard = useRef(createStaleFrameGuard(data.position))

  // Keep latest position data in refs so useFrame always has current values
  const posRef = useRef(data.position)
  const posNextRef = useRef(data.positionNext)
  posRef.current = data.position
  posNextRef.current = data.positionNext

  const config = TRAIL_CONFIG[data.type] ?? TRAIL_CONFIG.default
  const trailConfig = useTrailConfig(config.baseWidth)
  const color = resolveTrailColor(data.type, data.teamNumber)

  // drei's <Trail> creates its MeshLine geometry and material and never disposes them; it also replaces the
  // material when width, colour or canvas size change. Free the replaced ones and, on unmount, the last ones.
  const trailOwned = useRef<{ geometry: THREE.BufferGeometry | null; material: THREE.Material | null }>({
    geometry: null,
    material: null,
  })
  const trackTrailObjects = () => {
    const mesh = trailRef.current as THREE.Mesh | null
    if (!mesh) return
    const owned = trailOwned.current
    owned.geometry = mesh.geometry
    const material = mesh.material as THREE.Material
    if (material !== owned.material) {
      owned.material?.dispose()
      owned.material = material
    }
  }

  // Make trail semi-transparent
  useEffect(() => {
    trackTrailObjects()
    if (!trailRef.current?.material) return
    const mat = trailRef.current.material
    mat.transparent = true
    mat.opacity = config.opacity
    mat.depthWrite = false
  }, [])
  useEffect(
    () => () => {
      trailOwned.current.geometry?.dispose()
      trailOwned.current.material?.dispose()
    },
    []
  )

  useFrame((_, delta) => {
    trackTrailObjects()
    if (!targetRef.current) return

    const frameProgress = useInstance.getState().frameProgress
    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, data.position, playing)
    const alpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)

    const pos = objCoordsToVector3(posRef.current)
    const posNext = objCoordsToVector3(posNextRef.current)

    interpolatePosition(pos, posNext, lerpProgress, interpolatedPos.current)

    if (!hasInit.current) {
      smoothedPos.current.copy(interpolatedPos.current)
      targetRef.current.position.copy(interpolatedPos.current)
      hasInit.current = true
    } else {
      smoothedPos.current.lerp(interpolatedPos.current, alpha)
      targetRef.current.position.copy(smoothedPos.current)
    }
  })

  const initialPos = objCoordsToVector3(data.position)

  return (
    <>
      <group ref={targetRef as any} position={initialPos} />
      <Trail
        ref={trailRef}
        target={targetRef as any}
        width={trailConfig.width}
        length={config.length}
        color={color}
        attenuation={trailConfig.attenuation}
      />
    </>
  )
}

//
// ─── PROJECTILES ────────────────────────────────────────────────────────────────
//

export interface ProjectilesProps {
  projectiles: InterpolatedProjectile[]
  tick: number
  intervalPerTick: number
}

let nextEffectId = 0

/**
 * Draws the base cache projectiles. Once the Highlander extras are ready (and Highlander is on), positions,
 * orientation, trails, smoke, crit glows and deflect rings come from the extras samples, so nothing depends on
 * wall-clock time (contract D12/D13, section 5 F3 edits 1 to 4). Until then, or with Highlander off, the legacy
 * smoothed path below runs.
 */
/** The base projectile rows of a render tick with their next-tick samples (Projectiles.tsx reads only those). */
function interpolatedProjectilesAt(demo: AsyncParser, tick: number): InterpolatedProjectile[] {
  const current = demo.getProjectilesAtTick(tick)
  const nextById = new Map(demo.getProjectilesAtTick(tick + 1).map(p => [p.entityId, p]))
  return current.map(projectile => {
    const next = nextById.get(projectile.entityId)
    const positionNext = next?.position ?? projectile.position
    return {
      ...projectile,
      positionPrev: projectile.position,
      positionNext,
      positionNext2: positionNext,
      rotationNext: next?.rotation ?? projectile.rotation,
    }
  })
}

/** The legacy path (Highlander off, or extras not ready) still renders on every tick. */
const TickLegacyProjectiles = ({ demo, intervalPerTick, explosions }: { demo?: AsyncParser; intervalPerTick: number; explosions: boolean }) => {
  const tick = useRenderTick()
  const projectiles = demo ? interpolatedProjectilesAt(demo, tick) : []
  return <LegacyProjectiles projectiles={projectiles} tick={tick} intervalPerTick={intervalPerTick} explosions={explosions} />
}

export const Projectiles = ({ intervalPerTick }: { intervalPerTick: number }) => {
  const hlEnabled = useHlSetting<boolean>('enabled')
  const explosionsSetting = useHlSetting<boolean>('projectiles.explosions')
  const extras = useExtras()
  const demo = useInstance(state => state.parsedDemo)

  if (hlEnabled && extras && demo && extras.meta.available.projectiles) {
    return <ExtrasProjectiles intervalPerTick={intervalPerTick} x={extras} demo={demo} />
  }
  // Despawn explosions: unchanged with Highlander off; with it on, the projectiles.explosions toggle decides, and
  // CombatFxLayer's TETFExplosion bursts replace them once the extras have explosions.
  const explosions = !hlEnabled || (explosionsSetting !== false && !extras?.meta.available.explosions)
  return <TickLegacyProjectiles demo={demo} intervalPerTick={intervalPerTick} explosions={explosions} />
}

/** The most ticks a step forward may have to count as playback: those of its longest frame at the current speed. */
const forwardStepLimit = (intervalPerTick: number) => {
  const { playing, speed } = getState().playback
  const longestFrame = playing ? Math.ceil((MAX_FRAME_MS * speed) / (1000 * intervalPerTick)) : 0
  return THREE.MathUtils.clamp(longestFrame, MIN_FORWARD_STEP_LIMIT, MAX_FORWARD_STEP_LIMIT)
}

const LegacyProjectiles = (props: ProjectilesProps & { explosions: boolean }) => {
  const { projectiles = [], tick, intervalPerTick, explosions: explosionsEnabled } = props

  const prevTick = useRef<number>(tick)
  const prevProjectileData = useRef<Map<number, InterpolatedProjectile>>(new Map())
  const [trailTargets, setTrailTargets] = useState<Map<number, TrailTargetData>>(new Map())
  const [explosions, setExplosions] = useState<Explosion[]>([])

  useEffect(() => {
    const currentIds = new Set(projectiles.map(p => p.entityId))
    const tickChanged = tick !== prevTick.current
    const tickDelta = tick - prevTick.current
    const isForwardStep = tickChanged && tickDelta >= 1 && tickDelta <= forwardStepLimit(intervalPerTick)
    const isScrubbedOrJumped = tickChanged && !isForwardStep
    const now = performance.now()

    setTrailTargets(prev => {
      const next = new Map(prev)
      let changed = false

      // Update/create trail targets for live projectiles
      // Rockets use smoke trails, others use MeshLine trails — both managed here
      projectiles.forEach(p => {
        if (!TRAILABLE_TYPES.has(p.type)) return // skip types without any trail
        const existing = next.get(p.entityId)
        if (!existing) {
          next.set(p.entityId, {
            entityId: p.entityId,
            type: p.type,
            teamNumber: p.teamNumber,
            position: p.position,
            positionNext: p.positionNext,
            frozen: false,
            frozenAt: 0,
          })
          changed = true
        } else {
          next.set(p.entityId, {
            ...existing,
            type: p.type, // update type in case entityId was reused by a different projectile
            teamNumber: p.teamNumber,
            position: p.position,
            positionNext: p.positionNext,
            // Unfreeze if entityId reappeared
            frozen: false,
            frozenAt: 0,
          })
          changed = true
        }
      })

      // Freeze trail targets for disappeared projectiles (forward step only)
      if (isForwardStep) {
        next.forEach((data, entityId) => {
          if (!currentIds.has(entityId) && !data.frozen) {
            next.set(entityId, {
              ...data,
              positionNext: data.position, // freeze in place
              frozen: true,
              frozenAt: now,
            })
            changed = true
          }
        })
      }

      // Expire old frozen trail targets
      next.forEach((data, entityId) => {
        if (data.frozen && now - data.frozenAt >= FROZEN_TRAIL_DURATION_MS) {
          next.delete(entityId)
          changed = true
        }
      })

      // Clear frozen targets on scrub/jump (tick changed but not a single forward step)
      if (isScrubbedOrJumped) {
        next.forEach((data, entityId) => {
          if (data.frozen) {
            next.delete(entityId)
            changed = true
          }
        })
      }

      return changed ? next : prev
    })

    // Detect explosions
    if (explosionsEnabled && isForwardStep && prevProjectileData.current.size > 0) {
      const newExplosions: Explosion[] = []
      prevProjectileData.current.forEach((lastData, entityId) => {
        if (!currentIds.has(entityId)) {
          if (
            lastData.type === 'rocket' ||
            lastData.type === 'stickybomb' ||
            lastData.type === 'pipebomb'
          ) {
            newExplosions.push({
              id: nextEffectId++,
              position: objCoordsToVector3(lastData.position),
              type: lastData.type,
              teamNumber: lastData.teamNumber,
              startTime: now,
            })
          }
        }
      })
      if (newExplosions.length > 0) {
        setExplosions(prev => [...prev, ...newExplosions])
      }
    }

    // Clear explosions on scrub
    if (isScrubbedOrJumped || !explosionsEnabled) {
      setExplosions(prev => (prev.length ? [] : prev))
    }

    // Update tracking refs only when tick actually changes
    if (tickChanged) {
      const nextMap = new Map<number, InterpolatedProjectile>()
      projectiles.forEach(p => nextMap.set(p.entityId, p))
      prevProjectileData.current = nextMap
      prevTick.current = tick
    }
  }, [tick, projectiles, explosionsEnabled])

  const removeExplosion = useCallback((id: number) => {
    setExplosions(prev => prev.filter(e => e.id !== id))
  }, [])

  // Collect trail targets into an array for rendering
  const trailTargetArray = useMemo(
    () => Array.from(trailTargets.values()),
    [trailTargets]
  )

  return (
    <group name="projectiles">
      {/* Projectile models */}
      {projectiles.map(projectile => {
        let Projectile

        if (projectile.type === 'rocket') Projectile = RocketProjectile
        if (projectile.type === 'pipebomb') Projectile = PipebombProjectile
        if (projectile.type === 'stickybomb') Projectile = StickybombProjectile
        if (projectile.type === 'healingBolt') Projectile = HealingBoltProjectile
        if (!Projectile) return null

        return (
          <Projectile
            key={`projectile-${projectile.entityId}`}
            {...projectile}
            renderTick={tick}
            intervalPerTick={intervalPerTick}
          />
        )
      })}

      {/* Trail targets (decoupled from projectile models) */}
      {trailTargetArray.map(data =>
        data.type === 'rocket' ? (
          <RocketSmokeTrail key={`smoke-${data.entityId}`} data={data} />
        ) : (
          <TrailTarget key={`trail-${data.entityId}`} data={data} />
        )
      )}

      {/* Explosions */}
      {explosions.map(explosion => (
        <ExplosionEffect key={explosion.id} explosion={explosion} onComplete={removeExplosion} />
      ))}
    </group>
  )
}

//
// ─── BASE PROJECTILE ────────────────────────────────────────────────────────────
//

export interface BaseProjectileProps extends InterpolatedProjectile {
  renderTick: number
  intervalPerTick: number
}

//
// ─── ROCKET PROJECTILE ──────────────────────────────────────────────────────────
//

export const RocketProjectile = (props: BaseProjectileProps) => {
  const ref = useRef<THREE.Group>(null)
  const interpolatedPosition = useRef(new THREE.Vector3())
  const smoothedPosition = useRef(new THREE.Vector3())
  const position = objCoordsToVector3(props.position)
  const positionNext = objCoordsToVector3(props.positionNext)
  const hasRenderInit = useRef(false)
  const staleGuard = useRef(createStaleFrameGuard(props.position))

  useFrame((_, delta) => {
    const frameProgress = useInstance.getState().frameProgress
    if (!ref.current) return

    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, props.position, playing)
    const alpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)

    interpolatePosition(position, positionNext, lerpProgress, interpolatedPosition.current)

    if (!hasRenderInit.current) {
      smoothedPosition.current.copy(interpolatedPosition.current)
      ref.current.position.copy(interpolatedPosition.current)
      hasRenderInit.current = true
    } else {
      smoothedPosition.current.lerp(interpolatedPosition.current, alpha)
      ref.current.position.copy(smoothedPosition.current)
    }
  })

  return (
    <group name="rocket" ref={ref} position={position} quaternion={rocketQuaternion(props)} userData={{ hlProjectile: 'legacy', entityId: props.entityId }}>
      <ProjectileBody type="rocket" team="shared" />
    </group>
  )
}

//
// ─── PIPEBOMB PROJECTILE ────────────────────────────────────────────────────────
//

export const PipebombProjectile = (props: BaseProjectileProps) => {
  const team = TEAM_MAP[props.teamNumber]
  const teamColor = TEAM_COLORS[team] ?? TRAIL_FALLBACK_COLOR
  const ref = useRef<THREE.Group>(null)
  const interpolatedPosition = useRef(new THREE.Vector3())
  const smoothedPosition = useRef(new THREE.Vector3())
  const position = objCoordsToVector3(props.position)
  const positionNext = objCoordsToVector3(props.positionNext)
  const quaternion = grenadeQuaternion(props.rotation)
  const quaternionNext = grenadeQuaternion(props.rotationNext)
  const interpolatedQuat = useRef(new THREE.Quaternion())
  const hasRenderInit = useRef(false)
  const staleGuard = useRef(createStaleFrameGuard(props.position))

  useFrame((_, delta) => {
    const frameProgress = useInstance.getState().frameProgress
    if (!ref.current) return

    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, props.position, playing)
    const posAlpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)
    const rotAlpha = smoothingAlpha(PROJECTILE_ROTATION_SMOOTH_SECONDS, delta)

    const didTeleport = position.distanceTo(positionNext) > TELEPORT_LERP_DISTANCE

    if (didTeleport) {
      ref.current.position.copy(position)
      ref.current.quaternion.copy(quaternion)
      smoothedPosition.current.copy(position)
      hasRenderInit.current = true
      return
    }

    interpolatePosition(position, positionNext, lerpProgress, interpolatedPosition.current)
    interpolatedQuat.current.copy(quaternion).slerp(quaternionNext, lerpProgress)

    if (!hasRenderInit.current) {
      smoothedPosition.current.copy(interpolatedPosition.current)
      ref.current.position.copy(interpolatedPosition.current)
      ref.current.quaternion.copy(interpolatedQuat.current)
      hasRenderInit.current = true
    } else {
      smoothedPosition.current.lerp(interpolatedPosition.current, posAlpha)
      ref.current.position.copy(smoothedPosition.current)
      ref.current.quaternion.slerp(interpolatedQuat.current, rotAlpha)
    }
  })

  return (
    <group name="pipebomb" ref={ref} position={position} quaternion={quaternion} userData={{ hlProjectile: 'legacy', entityId: props.entityId }}>
      {team && <ProjectileBody type="pipebomb" team={team} color={teamColor} />}
    </group>
  )
}

//
// ─── STICKYBOMB PROJECTILE ──────────────────────────────────────────────────────
//

export const StickybombProjectile = (props: BaseProjectileProps) => {
  const team = TEAM_MAP[props.teamNumber]
  const teamColor = TEAM_COLORS[team] ?? TRAIL_FALLBACK_COLOR
  const ref = useRef<THREE.Group>(null)
  const interpolatedPosition = useRef(new THREE.Vector3())
  const smoothedPosition = useRef(new THREE.Vector3())
  const position = objCoordsToVector3(props.position)
  const positionNext = objCoordsToVector3(props.positionNext)
  const quaternion = grenadeQuaternion(props.rotation)
  const quaternionNext = grenadeQuaternion(props.rotationNext)
  const interpolatedQuat = useRef(new THREE.Quaternion())
  const hasRenderInit = useRef(false)
  const staleGuard = useRef(createStaleFrameGuard(props.position))

  useFrame((_, delta) => {
    const frameProgress = useInstance.getState().frameProgress
    if (!ref.current) return

    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, props.position, playing)
    const posAlpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)
    const rotAlpha = smoothingAlpha(PROJECTILE_ROTATION_SMOOTH_SECONDS, delta)

    const didTeleport = position.distanceTo(positionNext) > TELEPORT_LERP_DISTANCE

    if (didTeleport) {
      ref.current.position.copy(position)
      ref.current.quaternion.copy(quaternion)
      smoothedPosition.current.copy(position)
      hasRenderInit.current = true
      return
    }

    interpolatePosition(position, positionNext, lerpProgress, interpolatedPosition.current)
    interpolatedQuat.current.copy(quaternion).slerp(quaternionNext, lerpProgress)

    if (!hasRenderInit.current) {
      smoothedPosition.current.copy(interpolatedPosition.current)
      ref.current.position.copy(interpolatedPosition.current)
      ref.current.quaternion.copy(interpolatedQuat.current)
      hasRenderInit.current = true
    } else {
      smoothedPosition.current.lerp(interpolatedPosition.current, posAlpha)
      ref.current.position.copy(smoothedPosition.current)
      ref.current.quaternion.slerp(interpolatedQuat.current, rotAlpha)
    }
  })

  return (
    <group name="stickybomb" ref={ref} position={position} quaternion={quaternion} userData={{ hlProjectile: 'legacy', entityId: props.entityId }}>
      {team && <ProjectileBody type="stickybomb" team={team} color={teamColor} />}
    </group>
  )
}

//
// ─── HEALING BOLT PROJECTILE ────────────────────────────────────────────────────
//

export const HealingBoltProjectile = (props: BaseProjectileProps) => {
  const ref = useRef<THREE.Group>(null)
  const interpolatedPosition = useRef(new THREE.Vector3())
  const smoothedPosition = useRef(new THREE.Vector3())
  const position = objCoordsToVector3(props.position)
  const positionNext = objCoordsToVector3(props.positionNext)
  const hasRenderInit = useRef(false)
  const staleGuard = useRef(createStaleFrameGuard(props.position))

  useFrame((_, delta) => {
    const frameProgress = useInstance.getState().frameProgress
    if (!ref.current) return

    const playing = getState().playback.playing
    const lerpProgress = guardedLerpProgress(staleGuard.current, frameProgress, props.position, playing)
    const alpha = smoothingAlpha(PROJECTILE_POSITION_SMOOTH_SECONDS, delta)

    interpolatePosition(position, positionNext, lerpProgress, interpolatedPosition.current)

    if (!hasRenderInit.current) {
      smoothedPosition.current.copy(interpolatedPosition.current)
      ref.current.position.copy(interpolatedPosition.current)
      hasRenderInit.current = true
    } else {
      smoothedPosition.current.lerp(interpolatedPosition.current, alpha)
      ref.current.position.copy(smoothedPosition.current)
    }
  })

  return (
    <group name="healingBolt" ref={ref} position={position} userData={{ hlProjectile: 'legacy', entityId: props.entityId }}>
      <mesh geometry={healingBoltGeometry} material={healingBoltMaterial} />
    </group>
  )
}

//
// ─── EXTRAS-DRIVEN PROJECTILES (contract 5 F3 edits 1 to 4) ──────────────────────
//
// Once the extras are ready every base projectile takes its position from the samples of its extras instance at
// tickF and its orientation from the sample delta, so mesh, crit glow, deflect ring and trail share one position
// and a seek reproduces the frame exactly. Instances that the source split gives to ProjectilesExtraLayer are not
// drawn here, nor are hidden instances (detonated pipes and stickies) that are not deleted yet, except landed
// healing bolts: they stay where they hit, or on the player they hit, until the server deletes them
// (combat/landing.ts). A base projectile without any extras instance keeps the legacy smoothed component (no trail).
//


const teamGlowColor = (team: number) => {
  const key = teamKey(team)
  return key ? TEAM_FX[key] : NEUTRAL
}

// One material per team colour, shared by every base projectile (opacity is the same for all at a tickF).
const critGlowMaterials = new Map<string, THREE.ShaderMaterial>()
const deflectRingMaterials = new Map<string, THREE.MeshBasicMaterial>()
const critGlowGeometry = new THREE.SphereGeometry(CRIT_GLOW_RADIUS, 16, 12)
const deflectRingGeometry = new THREE.TorusGeometry(DEFLECT_RING_RADIUS, 1, 8, 28)
// The healing bolt (extras-drawn and legacy), shared by every bolt: drei's <Sphere> with a JSX material would leave
// both allocated after each unmount (r3f's idle-priority dispose never runs here).
const healingBoltGeometry = new THREE.SphereGeometry(5)
// Extras path only: along +X like the placeholders, thicker and longer than those so it reads from the RTS camera.
// TF2 flies its syringe model at 3 times its size.
const orientedBoltGeometry = cylinderX(1.8, 20, -10)
const healingBoltMaterial = new THREE.MeshLambertMaterial({ color: 'yellow' })

function critGlowMaterial(color: string): THREE.ShaderMaterial {
  let material = critGlowMaterials.get(color)
  if (!material) critGlowMaterials.set(color, (material = makeFxMaterial({ color, softness: CRIT_GLOW_SOFTNESS, opacity: 0.4 })))
  return material
}

function deflectRingMaterial(color: string): THREE.MeshBasicMaterial {
  let material = deflectRingMaterials.get(color)
  if (!material) {
    material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
    deflectRingMaterials.set(color, material)
  }
  return material
}

const BASE_DRAWN_TYPES = ['rocket', 'pipebomb', 'stickybomb', 'healingBolt']

const ExtrasProjectiles = ({ intervalPerTick, x, demo }: { intervalPerTick: number; x: HighlanderExtras; demo: AsyncParser }) => {
  const source = getProjectileSource(x, demo)
  const match = useMemo(() => makeEntityMatch(), [])

  // The mounted children as one primitive: a projectile with an extras instance draws itself in useFrame, so this list
  // renders when one appears or goes. A row without an instance takes its samples as props: it renders on every tick.
  useStore(state => {
    const at = renderTickOf(state.playback.tick)
    let key = ''
    for (const projectile of demo.getProjectilesAtTick(at)) {
      matchEntity(x, projectile.entityId, at, match)
      const j = match.drawn >= 0 ? match.drawn : match.hiddenInstance >= 0 && at < landedEnd(x, match.hiddenInstance) ? match.hiddenInstance : -1
      if (j >= 0) {
        if (source.servedByBase[j] && BASE_DRAWN_TYPES.includes(projectile.type)) key += `x${projectile.entityId}:${projectile.type}:${projectile.teamNumber};`
      } else if (!match.hidden) key += `l${projectile.entityId}:${at};`
    }
    return key
  })
  const tick = renderTickOf(getState().playback.tick)
  const projectiles = interpolatedProjectilesAt(demo, tick)

  return (
    <group name="projectiles">
      {projectiles.map(projectile => {
        matchEntity(x, projectile.entityId, tick, match)
        // the source split decides: instances without a typed base slot belong to ProjectilesExtraLayer. A landed
        // bolt keeps the same component (and key) as its flight, so nothing remounts at the hide tick.
        const j = match.drawn >= 0 ? match.drawn : match.hiddenInstance >= 0 && tick < landedEnd(x, match.hiddenInstance) ? match.hiddenInstance : -1
        if (j >= 0) {
          if (!source.servedByBase[j] || !BASE_DRAWN_TYPES.includes(projectile.type)) return null
          return (
            <ExtrasBaseProjectile
              key={`x-${projectile.entityId}`}
              x={x}
              demo={demo}
              entityId={projectile.entityId}
              type={projectile.type}
              teamNumber={projectile.teamNumber}
            />
          )
        }
        if (match.hidden) return null

        // no extras instance for this entity at this tick: the legacy smoothed path, without a trail
        let Projectile
        if (projectile.type === 'rocket') Projectile = RocketProjectile
        if (projectile.type === 'pipebomb') Projectile = PipebombProjectile
        if (projectile.type === 'stickybomb') Projectile = StickybombProjectile
        if (projectile.type === 'healingBolt') Projectile = HealingBoltProjectile
        if (!Projectile) return null
        return (
          <Projectile
            key={`projectile-${projectile.entityId}`}
            {...projectile}
            renderTick={tick}
            intervalPerTick={intervalPerTick}
          />
        )
      })}

      <ExtrasProjectileTrails x={x} demo={demo} />
      <DespawnExplosions x={x} demo={demo} />
    </group>
  )
}

interface ExtrasBaseProjectileProps {
  x: HighlanderExtras
  demo: AsyncParser
  entityId: number
  type: string
  teamNumber: number
}

const ExtrasBaseProjectile = React.memo(({ x, demo, entityId, type, teamNumber }: ExtrasBaseProjectileProps) => {
  const ref = useRef<THREE.Group>(null)
  const glowRef = useRef<THREE.Mesh>(null)
  const ringRef = useRef<THREE.Mesh>(null)
  const s = useMemo(
    () => ({ time: { tick: 0, tickF: 0 }, match: makeEntityMatch(), pos: new THREE.Vector3(), dir: new THREE.Vector3(), quat: new THREE.Quaternion() }),
    []
  )
  // a bolt that landed on a player rides on his drawn actor, like the flames
  const resolve: ViewResolver = useMemo(() => (p, tickF, out) => playerViewDrawn(demo, p, tickF, out), [demo])
  const team = TEAM_MAP[teamNumber]
  const teamColor = TEAM_COLORS[team] ?? TRAIL_FALLBACK_COLOR

  useFrame(() => {
    const group = ref.current
    if (!group) return
    const { tick, tickF } = frameTime(s.time)
    // the store tick can run one frame ahead of the mounted list: hide when the instance is not drawn there
    const m = matchEntity(x, entityId, tick, s.match)
    let j = m.drawn
    let landed = false
    if (j >= 0) {
      if (!positionAt(x, j, tickF, s.pos)) j = -1
    } else if (m.hiddenInstance >= 0 && landedPoseAt(x, demo, m.hiddenInstance, tickF, resolve, s.pos, s.dir, povCameraOwner())) {
      j = m.hiddenInstance
      landed = true
    }
    if (j < 0) {
      group.visible = false
      return
    }
    group.visible = true
    group.position.copy(s.pos)
    const direction = landed ? s.dir : directionAt(x, j, tickF, s.dir)
    group.quaternion.copy(type === 'healingBolt' ? quatForwardX(direction, s.quat) : quatLookBack(direction, s.quat))
    group.userData.hlInstance = j
    group.userData.hlLanded = landed

    // glow and deflect ring belong to the flight
    const projectileTeam = projectileTeamAt(x, j, tick)
    const glow = glowRef.current
    if (glow) {
      glow.visible = !landed && x.projectiles.crit[j] !== 0 && getHlSetting<boolean>('projectiles.critGlow') !== false
      if (glow.visible) {
        const material = critGlowMaterial(teamGlowColor(projectileTeam))
        material.uniforms.uOpacity.value = critGlowOpacity(tickF)
        glow.material = material
      }
    }
    const ring = ringRef.current
    if (ring) {
      ring.visible = !landed && deflectIndexAt(x, j, tick) >= 0 && getHlSetting<boolean>('projectiles.airblast') !== false
      if (ring.visible) ring.material = deflectRingMaterial(teamGlowColor(projectileTeam))
    }
  })

  return (
    <group name={type} ref={ref} visible={false} userData={{ hlProjectile: 'base', entityId, hlInstance: -1, hlLanded: false }}>
      {type === 'healingBolt' ? (
        <mesh geometry={orientedBoltGeometry} material={healingBoltMaterial} />
      ) : (
        <>
          {type === 'rocket' && <ProjectileBody type="rocket" team="shared" />}
          {type === 'pipebomb' && team && <ProjectileBody type="pipebomb" team={team} color={teamColor} />}
          {type === 'stickybomb' && team && <ProjectileBody type="stickybomb" team={team} color={teamColor} />}
        </>
      )}
      <mesh name="hl-crit-glow" ref={glowRef} visible={false} geometry={critGlowGeometry} material={critGlowMaterial(teamGlowColor(teamNumber))} />
      <mesh name="hl-deflect-ring" ref={ringRef} visible={false} geometry={deflectRingGeometry} material={deflectRingMaterial(teamGlowColor(teamNumber))} />
    </group>
  )
})

/**
 * Trails of the base-drawn instances (edit 3): a ribbon through the last 6 samples (12 for rockets) and, for
 * rockets, one smoke puff per sample of the last 48 ticks. One ribbon batch and one InstancedMesh for all.
 */
const ExtrasProjectileTrails = React.memo(({ x, demo }: { x: HighlanderExtras; demo: AsyncParser }) => {
  const ribbonMaterial = useMemo(
    () => new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    []
  )
  const ribbons = useMemo(() => new RibbonBatch(ribbonMaterial, 4096, 'hl-base-trails'), [ribbonMaterial])
  const smokeGeometry = useMemo(() => new THREE.SphereGeometry(1, 8, 6), [])
  const smokeMaterial = useMemo(() => makeFxMaterial({ blending: 'normal', color: SMOKE_COLOR, softness: 0.6, instanceOpacity: true }), [])
  const smoke = useMemo(() => new FxInstances(smokeGeometry, smokeMaterial, 2048, { opacity: true, name: 'hl-rocket-smoke' }), [smokeGeometry, smokeMaterial])
  const size = useThree(state => state.size)

  useEffect(
    () => () => {
      ribbons.dispose()
      ribbonMaterial.dispose()
      smoke.dispose()
      smokeGeometry.dispose()
      smokeMaterial.dispose()
    },
    [ribbons, ribbonMaterial, smoke, smokeGeometry, smokeMaterial]
  )

  const s = useMemo(
    () => ({
      time: { tick: 0, tickF: 0 },
      list: [] as number[],
      camera: new THREE.Vector3(),
      color: new THREE.Color(),
      matrix: new THREE.Matrix4(),
      pos: new THREE.Vector3(),
      scale: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      points: new Float32Array((ROCKET_TRAIL_SAMPLES + 2) * 3),
      style: { width: 0, color: '', crit: false, team: 0 },
    }),
    []
  )

  useFrame(({ camera }) => {
    const { tick, tickF } = frameTime(s.time)
    const source = getProjectileSource(x, demo)
    const record = recordingEnabled()
    if (record) resetRecord(baseRecord, tickF)

    camera.getWorldPosition(s.camera)
    ribbons.begin(s.camera, pixelScaleOf(camera, size.height))
    // with the pack's particle systems drawing, base rockets, pipes and stickies get their TF2 trails there
    const pack = packParticlesDrawing()
    for (const j of projectilesDrawnAt(x, tick, s.list)) {
      if (!source.servedByBase[j]) continue
      if (pack && source.baseType[j] >= 1 && source.baseType[j] <= 3) continue
      const samples = source.baseType[j] === 1 ? ROCKET_TRAIL_SAMPLES : TRAIL_SAMPLES
      const count = trailPoints(x, j, tickF, samples, s.points)
      if (count < 2) continue
      const style = trailStyle(x, j, tick, s.style)
      ribbons.strip(s.points, count, s.color.set(style.color), style.width, style.width, TRAIL_HEAD_ALPHA, 0, TRAIL_MIN_PIXELS)
      if (record) baseRecord.trails.push({ key: `base:${j}`, instance: j, source: 'base', width: style.width, color: style.color, points: pointList(s.points, count) })
    }
    ribbons.end()

    smoke.begin()
    for (const j of pack ? [] : projectilesDrawnIn(x, tick - SMOKE_TICKS + 1, tick, s.list)) {
      if (!source.servedByBase[j] || source.baseType[j] !== 1) continue
      forEachSmokePuff(x, j, tickF, (px, py, pz, puffSize, opacity) => {
        s.matrix.compose(s.pos.set(px, py, pz), s.quat, s.scale.setScalar(puffSize))
        smoke.push(s.matrix, undefined, opacity)
      })
    }
    smoke.end()
    if (record) baseRecord.smoke = smoke.count
  })

  return (
    <group name="hl-base-trails">
      <primitive object={ribbons.mesh} />
      <primitive object={smoke.mesh} />
    </group>
  )
})

/**
 * Edit 4 fallback: while the extras carry no TETFExplosion rows (the memory plan dropped tempents), base rockets,
 * pipes and stickies burst where they hid, as the legacy despawn explosions did, but from the hide tick.
 */
const DespawnExplosions = React.memo(({ x, demo }: { x: HighlanderExtras; demo: AsyncParser }) => {
  const explosionsSetting = useHlSetting<boolean>('projectiles.explosions')
  const active = explosionsSetting !== false && !x.meta.available.explosions
  const geometry = useMemo(() => new THREE.SphereGeometry(1, 12, 8), [])
  const material = useMemo(() => makeFxMaterial({ color: DESPAWN_EXPLOSION_COLOR, instanceOpacity: true }), [])
  const bursts = useMemo(() => new FxInstances(geometry, material, 64, { opacity: true, name: 'hl-despawn-explosions' }), [geometry, material])
  const s = useMemo(() => ({ time: { tick: 0, tickF: 0 }, matrix: new THREE.Matrix4(), pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: new THREE.Vector3() }), [])

  useEffect(
    () => () => {
      bursts.dispose()
      geometry.dispose()
      material.dispose()
    },
    [bursts, geometry, material]
  )

  useFrame(() => {
    bursts.begin()
    if (active) {
      const { tickF } = frameTime(s.time)
      for (const e of despawnExplosionsAt(x, getProjectileSource(x, demo), tickF)) {
        if (!(e.radius > 0)) continue
        s.matrix.compose(s.pos.set(e.x, e.y, e.z), s.quat, s.scale.setScalar(e.radius))
        bursts.push(s.matrix, undefined, e.opacity)
      }
    }
    bursts.end()
  })

  return <primitive object={bursts.mesh} />
})

