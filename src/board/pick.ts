import { useEffect } from 'react'

import { useThree } from '@react-three/fiber'
import * as THREE from 'three'

import { buildingsAt } from '@highlander/buildings/model'
import { registerHlProbe } from '@highlander/debug'
import { BUILDING_TYPE } from '@highlander/extras/enums'
import type { HighlanderExtras } from '@highlander/extras/types'
import { getLoadedMapMeta } from '@highlander/map/mapMeta'
import { buildKitEntries, type KitEntry } from '@highlander/mapdyn/pickups'
import { allActors } from '@highlander/scene/actorRegistry'
import { jumpStart } from '@highlander/scene/playerJumps'
import { playersAt, renderTickOf } from '@utils/tickData'
import { getCanvasState } from '@utils/canvasState'
import { getState, useInstance } from '@zus/store'

import { sceneCut } from './cutState'
import { StrokeBuilder, type DepthRule, type DragShape } from './stroke/builder'
import { MapIndex, type MapHit } from './stroke/mapIndex'
import { GeometryQuery, type MapQuery, type Vec3, type View } from './stroke/query'
import type { TraceSource } from './stroke/trace'
import { areMapTreesReady, getMapWorld, retainMapTrees, watchMapWorld } from './trees'

//
// ─── WHAT IS UNDER THE POINTER ──────────────────────────────────────────────────
//
// Rays against the map for the drawing tools: what is seen under a pixel, where the floors are,
// what stands between two points, and which player, building or kit is near the pointer.
//
// Positions on the screen are CSS pixels from the top left corner of the canvas (canvasPoint).
// Points are in scene coordinates, except what `boardMap` answers and the trace of a player,
// which are in Source units as the board is.
//
// Nothing is found before the map's bounds trees are built (isPickReady). They are built while
// the RTS camera or `useMapPicking` holds them.
//

export type { MapHit } from './stroke/mapIndex'

let index: MapIndex | null = null

// The meshes of a map come and go with its props, its render mode and the map itself
watchMapWorld(world => {
  if (!world) index = null
  else if (index?.root === world) index.refresh()
})

const mapIndex = (): MapIndex | null => {
  const world = getMapWorld()
  if (!world || !areMapTreesReady()) return null
  if (index?.root !== world) index = new MapIndex(world)
  return index
}

const _view: View = { camera: new THREE.PerspectiveCamera(), width: 0, height: 0 }

/** The camera that draws the picture now: the free one, a player's eyes, the chase or the death camera. */
const currentView = (): View | null => {
  const root = getCanvasState(useInstance.getState().threeScene)
  const camera = root?.camera as THREE.PerspectiveCamera | undefined
  if (!root || !camera?.isPerspectiveCamera) return null
  _view.camera = camera
  _view.width = root.size.width
  _view.height = root.size.height
  return _view
}

/** The map in scene coordinates, as the tools see it. */
export const sceneMap: MapQuery = new GeometryQuery({
  index: mapIndex,
  view: currentView,
  cut: () => sceneCut.current,
})

/**
 * The map in Source units, for the rules in ./stroke: what they make of it goes on the board as it is. Its rays start
 * in Source units too, so it is not to be mixed with the functions below.
 */
export const boardMap: MapQuery = new GeometryQuery({
  index: mapIndex,
  view: currentView,
  cut: () => sceneCut.current,
  origin: () => getState().scene.bounds.min,
})

/** Rays find the map: its bounds trees are built. Until then nothing is under the pointer. */
export const isPickReady = () => mapIndex() !== null

/** Keeps the map ready for picking in every camera mode, while the component is mounted inside the canvas. */
export const useMapPicking = () => {
  const scene = useThree(state => state.scene)
  useEffect(() => retainMapTrees(scene), [scene])
}

/** A pointer event's place on the canvas. */
export const canvasPoint = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
  const size = getCanvasState(useInstance.getState().threeScene)?.size
  return { x: clientX - (size?.left ?? 0), y: clientY - (size?.top ?? 0) }
}

const _ray = new THREE.Ray()
const _point = new THREE.Vector3()
const _top = new THREE.Vector3()
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()

/** The ray under a position on the screen. Null before there is a picture. */
export const rayAt = (x: number, y: number, into = new THREE.Ray()): THREE.Ray | null =>
  sceneMap.ray(x, y, into) ? into : null

/**
 * The first surface that is seen under a position on the screen, with its normal turned toward the viewer. Hidden parts
 * of the map, overlays, the 3D skybox, fences and windows, what is nearer than the camera's near plane and what the cut
 * has taken away are looked through.
 */
export const pickAt = (x: number, y: number): MapHit | null => (sceneMap.ray(x, y, _ray) ? sceneMap.hit(_ray) : null)

/** The floor at x, y whose height is nearest to z, at most `tolerance` above or below. The cut hides no floor. */
export const floorNear = (x: number, y: number, z: number, tolerance = 48): MapHit | null =>
  sceneMap.floorNear(x, y, z, tolerance)

/** The next floor at or below z. */
export const floorBelow = (x: number, y: number, z: number): MapHit | null => sceneMap.floorBelow(x, y, z)

/** The next storey under a point: a floor at least 72 units lower on which a player has room to stand. */
export const storeyBelow = (point: Vec3): MapHit | null => mapIndex()?.storeyBelow(point) ?? null

//
// ─── PLAYERS, BUILDINGS AND KITS ────────────────────────────────────────────────
//

/** A standing player, and what the tools ring him with. */
const PLAYER_HEIGHT = 83
const PLAYER_HALF_WIDTH = 24

/** Where a point is on the screen, in the pixels of canvasPoint. False behind the camera. */
const toScreen = (point: THREE.Vector3, { camera, width, height }: View, into: THREE.Vector2) => {
  _point.copy(point).project(camera)
  if (_point.z < -1 || _point.z > 1) return false
  into.set(((_point.x + 1) / 2) * width, ((1 - _point.y) / 2) * height)
  return true
}

const _screenA = new THREE.Vector2()
const _screenB = new THREE.Vector2()
const _pointer = new THREE.Vector2()

/** How far the pointer is from the line between two points of the scene, in pixels. Infinity when they are not in view. */
const pixelsFromLine = (x: number, y: number, from: THREE.Vector3, to: THREE.Vector3, view: View) => {
  if (!toScreen(from, view, _screenA) || !toScreen(to, view, _screenB)) return Infinity
  _pointer.set(x, y)
  const along = _screenB.clone().sub(_screenA)
  const lengthSq = along.lengthSq()
  const t = lengthSq > 0 ? THREE.MathUtils.clamp(_pointer.clone().sub(_screenA).dot(along) / lengthSq, 0, 1) : 0
  return _pointer.distanceTo(_screenA.addScaledVector(along, t))
}

export type PickedPlayer = {
  entityId: number
  /** His feet and his eyes as they are drawn now, in scene coordinates. */
  feet: THREE.Vector3
  eyes: THREE.Vector3
  /** How far outside his body the pointer is, in pixels. 0 on him. */
  pixels: number
}

/**
 * The living player under the pointer, or the nearest one no further than `within` pixels from it. Of two under the
 * pointer the one in front wins.
 */
export const playerAt = (x: number, y: number, within: number): PickedPlayer | null => {
  const view = currentView()
  const demo = useInstance.getState().parsedDemo
  if (!view || !demo) return null
  view.camera.updateWorldMatrix(true, false)
  const eye = _a.setFromMatrixPosition(view.camera.matrixWorld)
  const players = playersAt(demo, renderTickOf(getState().playback.tick)).byEntity

  let best: PickedPlayer | null = null
  let bestDepth = Infinity
  for (const { entityId, group, aim } of allActors()) {
    const player = players.get(entityId)
    if (!player || player.health <= 0) continue
    const feet = group.getWorldPosition(_b)
    _top.copy(feet)
    _top.z += PLAYER_HEIGHT
    const depth = feet.distanceTo(eye)
    const halfWidth = PLAYER_HALF_WIDTH / sceneMap.unitsPerPixel(feet)
    const pixels = Math.max(0, pixelsFromLine(x, y, feet, _top, view) - halfWidth)
    if (pixels > within) continue
    if (best && (pixels > best.pixels || (pixels === best.pixels && depth >= bestDepth))) continue
    bestDepth = depth
    best = { entityId, feet: feet.clone(), eyes: feet.clone().setZ(feet.z + aim.position.z), pixels }
  }
  return best
}

export type PickedThing = {
  kind: 'building' | 'kit'
  /** Where it stands, in scene coordinates. */
  position: THREE.Vector3
  /** The radius of a ring around it, in units. */
  radius: number
  pixels: number
}

const BUILDING_RADIUS: Record<number, number> = {
  [BUILDING_TYPE.DISPENSER]: 48,
  [BUILDING_TYPE.TELEPORTER]: 40,
  [BUILDING_TYPE.SENTRY]: 56,
}
const BUILDING_HEIGHT: Record<number, number> = {
  [BUILDING_TYPE.DISPENSER]: 64,
  [BUILDING_TYPE.TELEPORTER]: 16,
  [BUILDING_TYPE.SENTRY]: 56,
}
const KIT_RADIUS = [28, 34, 40]

const kitsOf = new WeakMap<HighlanderExtras, KitEntry[]>()

const kitSpots = (extras: HighlanderExtras): KitEntry[] => {
  let kits = kitsOf.get(extras)
  if (!kits) {
    kits = buildKitEntries(extras, getLoadedMapMeta(getState().scene.map) ?? null, true).entries
    kitsOf.set(extras, kits)
  }
  return kits
}

/**
 * The building or the health or ammo kit nearest to the pointer, no further than `within` pixels from it. Needs the
 * Highlander data of the demo; without it there is nothing to find.
 */
export const thingAt = (x: number, y: number, within: number): PickedThing | null => {
  const view = currentView()
  const { extras, extrasStatus } = useInstance.getState()
  if (!view || !extras || extrasStatus !== 'ready') return null
  view.camera.updateWorldMatrix(true, false)

  let best: PickedThing | null = null
  const offer = (kind: PickedThing['kind'], position: Vec3, height: number, radius: number) => {
    _b.set(position.x, position.y, position.z)
    _top.copy(_b)
    _top.z += height
    const pixels = Math.max(0, pixelsFromLine(x, y, _b, _top, view) - radius / sceneMap.unitsPerPixel(_b))
    if (pixels > within || (best && pixels >= best.pixels)) return
    best = { kind, position: _b.clone(), radius, pixels }
  }

  const tick = renderTickOf(getState().playback.tick)
  if (extras.meta.available.buildings) {
    for (const { type, pos, carried } of buildingsAt(extras, tick)) {
      if (carried || type === BUILDING_TYPE.SAPPER || Number.isNaN(pos.x)) continue
      offer('building', pos, BUILDING_HEIGHT[type], BUILDING_RADIUS[type])
    }
  }
  for (const kit of kitSpots(extras)) offer('kit', kit, 24, KIT_RADIUS[kit.size] ?? KIT_RADIUS[1])
  return best
}

/** What a click with the circle tool rings: a player, a building or a kit near the pointer, with the ring's radius. */
export const ringTargetAt = (x: number, y: number, within = 24): { position: THREE.Vector3; radius: number } | null => {
  const player = playerAt(x, y, within)
  const thing = thingAt(x, y, within)
  if (player && (!thing || player.pixels <= thing.pixels)) return { position: player.feet, radius: 40 }
  return thing && { position: thing.position, radius: thing.radius }
}

//
// ─── THE WAY A PLAYER TOOK ──────────────────────────────────────────────────────
//

/**
 * A player's way through the demo for buildTrace, in Source units, and the ticks of its last `seconds` up to the
 * moment on screen. Null without a demo or for someone who is not in it.
 */
export const traceOf = (
  entityId: number,
  seconds: number
): { source: TraceSource; fromTick: number; toTick: number } | null => {
  const demo = useInstance.getState().parsedDemo
  const p = demo ? demo.playerIndexOfEntity(entityId) : -1
  if (!demo || p < 0) return null
  const { positionCache, healthCache } = demo.playerCache
  const { min } = getState().scene.bounds

  const toTick = Math.min(renderTickOf(getState().playback.tick), demo.ticks - 1)
  return {
    fromTick: Math.max(0, toTick - Math.round(seconds / demo.intervalPerTick)),
    toTick,
    source: {
      positionAt(tick, into) {
        const { x, y, z } = positionCache.getPosition(p, tick)
        // 0, 0, 0 stands for no data
        if ((x === 0 && y === 0 && z === 0) || !(healthCache.get(p, tick) > 0)) return false
        into.x = x + min.x
        into.y = y + min.y
        into.z = z + min.z
        return true
      },
      jumpsAfter: tick => jumpStart(demo, p, tick) >= 0,
    },
  }
}

//
// ─── PROBES ─────────────────────────────────────────────────────────────────────
//

const rounded = ({ x, y, z }: Vec3) => [x, y, z].map(value => Math.round(value * 10) / 10)

// What is under a position on the screen, or without one whether the map can be picked at all
registerHlProbe('board.pick', (x?: number, y?: number, within = 24) => {
  if (x === undefined || y === undefined) return { ready: isPickReady(), meshes: index?.meshCount ?? 0 }
  const hit = pickAt(x, y)
  const storey = hit && storeyBelow(hit.point)
  return {
    ready: isPickReady(),
    hit: hit && {
      point: rounded(hit.point),
      normal: rounded(hit.normal),
      distance: Math.round(hit.distance),
      isFloor: hit.isFloor,
    },
    storeyBelow: storey && rounded(storey.point),
    player: playerAt(x, y, within)?.entityId ?? null,
    thing: thingAt(x, y, within)?.kind ?? null,
  }
})

// How long the questions to the map take, in microseconds each, over a grid of positions on the screen
registerHlProbe('board.pickTime', (rounds = 400) => {
  const view = currentView()
  if (!view || !isPickReady()) return { ready: false }
  const spots: MapHit[] = []
  const time = (ask: (i: number) => unknown) => {
    const start = performance.now()
    for (let i = 0; i < rounds; i++) ask(i)
    return Math.round(((performance.now() - start) / rounds) * 1000)
  }
  const pick = time(i => {
    const hit = pickAt(((i % 20) + 0.5) * (view.width / 20), ((Math.floor(i / 20) % 20) + 0.5) * (view.height / 20))
    if (hit) spots.push(hit)
  })
  if (spots.length === 0) return { ready: true, pick, hits: 0 }
  const at = (i: number) => spots[i % spots.length].point
  return {
    ready: true,
    meshes: index?.meshCount ?? 0,
    hits: spots.length,
    pick,
    floorNear: time(i => floorNear(at(i).x, at(i).y, at(i).z, 48)),
    floorBelow: time(i => floorBelow(at(i).x, at(i).y, at(i).z + 200)),
    storeyBelow: time(i => storeyBelow(at(i))),
    playerAt: time(i => playerAt((i % 20) * 60, (i % 11) * 60, 24)),
    thingAt: time(i => thingAt((i % 20) * 60, (i % 11) * 60, 24)),
  }
})

// A stroke along positions on the screen as a drag would draw it, without the pointer: what would go on the board
registerHlProbe(
  'board.stroke',
  (shape: DragShape = 'pen', depth: DepthRule = 'floor', way: [number, number][] = []) => {
    if (way.length < 2) return { error: 'board.stroke(shape, depth, [[x, y], ...])' }
    const builder = new StrokeBuilder(boardMap, shape, depth)
    if (!builder.begin(way[0][0], way[0][1], 0)) return { began: false }
    let time = 0
    for (let i = 1; i < way.length; i++) {
      const steps = Math.max(1, Math.ceil(Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1]) / 5))
      for (let step = 1; step <= steps; step++) {
        time += 8
        builder.move(
          way[i - 1][0] + ((way[i][0] - way[i - 1][0]) * step) / steps,
          way[i - 1][1] + ((way[i][1] - way[i - 1][1]) * step) / steps,
          time
        )
      }
    }
    const [x, y] = way[way.length - 1]
    return { began: true, depth: builder.depth, pixels: Math.round(builder.pixels), stroke: builder.finish(x, y) }
  }
)
