import * as THREE from 'three'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { useInstance, useStore } from '@zus/store'
import { playersAt, renderTickOf } from '@utils/tickData'

const spots = new WeakMap<AsyncParser, Float32Array>()

/** Where the players of a demo were, twice a second while alive: x, y and z in scene coordinates, one after the other. */
function playerSpots(demo: AsyncParser): Float32Array {
  const known = spots.get(demo)
  if (known) return known

  const { positionCache, healthCache, metaCache } = demo.playerCache
  const found: number[] = []
  const step = Math.max(1, Math.round(0.5 / demo.intervalPerTick))
  for (let p = 0; p < demo.nextMappedPlayer; p++) {
    for (let tick = 1; tick < demo.ticks; tick += step) {
      // Team 1 is the spectators, who fly
      if (!(healthCache.get(p, tick) > 0) || metaCache.getMeta(p, tick).teamId === 1) continue
      const { x, y, z } = positionCache.getPosition(p, tick)
      if (x !== 0 || y !== 0 || z !== 0) found.push(x, y, z)
    }
  }

  const result = new Float32Array(found)
  spots.set(demo, result)
  return result
}

/**
 * Whether the RTS camera may zoom through `surface` to the one behind it. Not through the ground under a living player,
 * and only to where the players of this demo were more than on the surface itself: that is a room under its roof, while
 * below most floors there is nothing but the underside of the map.
 */
export function canZoomThrough(surface: THREE.Vector3, behind: THREE.Vector3): boolean {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return true

  const near = (point: THREE.Vector3, x: number, y: number, reach: number) =>
    (point.x - x) ** 2 + (point.y - y) ** 2 < reach ** 2

  const { list } = playersAt(demo, renderTickOf(useStore.getState().playback.tick))
  const standing = list.some(
    ({ health, position: { x, y, z } }) =>
      health > 0 && near(surface, x, y, 150) && Math.abs(z - surface.z) < 90
  )
  if (standing) return false

  const at = playerSpots(demo)
  let onIt = 0
  let inside = 0
  for (let i = 0; i < at.length; i += 3) {
    const z = at[i + 2]
    if (z > surface.z - 40) {
      if (z < surface.z + 60 && near(surface, at[i], at[i + 1], 200)) onIt++
    } else if (z > behind.z - 200 && z < behind.z + 60 && near(behind, at[i], at[i + 1], 200)) {
      // `behind` is on the floor of the room or on one of its walls
      inside++
    }
  }
  return inside > onIt
}
