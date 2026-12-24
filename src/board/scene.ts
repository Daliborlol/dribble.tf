import * as THREE from 'three'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import type { Moment, Point } from '@live/shared/board'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { getMapFolder } from '@utils/mapAssets'
import { getState, useInstance } from '@zus/store'

//
// ─── BOARD AND SCENE ────────────────────────────────────────────────────────────
//
// The board is in Source map units. The scene starts at the lower corner of the map's bounds
// instead, and that corner differs between a demo and the empty map: source = scene + bounds.min.
//

/** The name a map's drawings are kept under: versions that share their geometry share their board. */
export const boardMapOf = (map: string): string => getMapFolder(map) ?? map.toLowerCase()

export const currentBoardMap = () => boardMapOf(getState().scene.map)

export const sceneToSource = ({ x, y, z }: THREE.Vector3Like): Point => {
  const { min } = getState().scene.bounds
  return [x + min.x, y + min.y, z + min.z]
}

export const sourceToScene = ([x, y, z]: Point, into = new THREE.Vector3()): THREE.Vector3 => {
  const { min } = getState().scene.bounds
  return into.set(x - min.x, y - min.y, z - min.z)
}

/**
 * Whether positions on this map mean anything, by now or as soon as it has loaded: a map without converted geometry
 * opens on the bounds of the default map, and there is nothing to draw on.
 */
export const canDrawOnMap = () => {
  const { state } = useInstance.getState().mapStatus
  return state !== 'missing' && state !== 'error'
}

/** The moment on screen, for a drawing that belongs to it. Null without a demo. */
export const currentMoment = (): Moment | null => {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return null
  return { demo: getDemoBookmarksKey(demo), tick: Math.max(0, toDemoTick(demo, getState().playback.tick)) }
}

/** Playback ticks start where the parser did, demo ticks are the same for everyone. */
export const toDemoTick = (demo: AsyncParser, playbackTick: number) => playbackTick + demo.startDemoTick
export const toPlaybackTick = (demo: AsyncParser, demoTick: number) => demoTick - demo.startDemoTick
