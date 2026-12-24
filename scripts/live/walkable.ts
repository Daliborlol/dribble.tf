// The floor of a map that players can walk on, as a grid of spots reached from the spawns, and routes over it. For
// measuring how well a drawing rule follows the ways people really take.
import * as THREE from 'three'

import type { MapIndex } from '../../src/board/stroke/mapIndex.ts'

export type Spot = { x: number; y: number; z: number; isRoofed: boolean; next: number[] }

const CELL = 32
/** A player steps up 18 units; a little more for slopes between two spots. */
const STEP_UP = 24
const STEP_DOWN = 64
const HEIGHT = 83

const UP = new THREE.Vector3(0, 0, 1)

/** Every spot that can be walked to from the given places, with its neighbours. */
export function walkableFloor(
  index: MapIndex,
  starts: { x: number; y: number; z: number }[],
  maxSpots = 60_000
): Spot[] {
  const spots: Spot[] = []
  const byKey = new Map<string, number>()
  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x / CELL)},${Math.round(y / CELL)},${Math.round(z / 40)}`
  const from = new THREE.Vector3()
  const to = new THREE.Vector3()

  const add = (x: number, y: number, z: number) => {
    const key = keyOf(x, y, z)
    const known = byKey.get(key)
    if (known !== undefined) return known
    const isRoofed = index.first(from.set(x, y, z + HEIGHT), UP, 0, 4000) !== null
    spots.push({ x, y, z, isRoofed, next: [] })
    byKey.set(key, spots.length - 1)
    return spots.length - 1
  }

  const queue: number[] = []
  for (const start of starts) {
    const floor = index.floorNear(Math.round(start.x / CELL) * CELL, Math.round(start.y / CELL) * CELL, start.z, 64)
    if (floor) queue.push(add(floor.point.x, floor.point.y, floor.point.z))
  }

  for (let head = 0; head < queue.length && spots.length < maxSpots; head++) {
    const at = queue[head]
    const { x, y, z } = spots[at]
    for (const [dx, dy] of [
      [CELL, 0],
      [-CELL, 0],
      [0, CELL],
      [0, -CELL],
    ]) {
      const floors = index.all(
        from.set(x + dx, y + dy, z + STEP_UP),
        new THREE.Vector3(0, 0, -1),
        0,
        STEP_UP + STEP_DOWN
      )
      const floor = floors.find(hit => hit.isFloor)
      if (!floor) continue
      const fz = floor.point.z
      // Room to stand, and nothing between the two spots at the height of the knees and of the chest
      if (index.first(from.set(x + dx, y + dy, fz + 2), UP, 0, HEIGHT - 2)) continue
      const high = Math.max(z, fz)
      if (index.blocked(from.set(x, y, high + 24), to.set(x + dx, y + dy, high + 24))) continue
      if (index.blocked(from.set(x, y, high + 60), to.set(x + dx, y + dy, high + 60))) continue
      const before = spots.length
      const neighbour = add(x + dx, y + dy, fz)
      spots[at].next.push(neighbour)
      if (neighbour >= before) queue.push(neighbour)
    }
  }
  return spots
}

/** A random number generator that gives the same numbers every time (mulberry32). */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Shortest ways between random spots, 800 to 2600 units long, of which a share between `minRoofed` and `maxRoofed` is
 * under a roof. As points on the floor.
 */
export function routes(spots: Spot[], count: number, random: () => number, minRoofed = 0.2, maxRoofed = 0.8) {
  const result: { x: number; y: number; z: number }[][] = []
  for (let tries = 0; tries < count * 60 && result.length < count; tries++) {
    const start = Math.floor(random() * spots.length)
    const length = 25 + Math.floor(random() * 56)
    const parent = new Map<number, number>([[start, -1]])
    let front = [start]
    for (let depth = 0; depth < length && front.length > 0; depth++) {
      const next: number[] = []
      for (const at of front) {
        for (const neighbour of spots[at].next) {
          if (parent.has(neighbour)) continue
          parent.set(neighbour, at)
          next.push(neighbour)
        }
      }
      front = next
    }
    if (front.length === 0) continue
    const route: number[] = []
    for (let at = front[Math.floor(random() * front.length)]; at >= 0; at = parent.get(at)!) route.push(at)
    if (route.length < 25) continue
    const roofed = route.filter(at => spots[at].isRoofed).length / route.length
    if (roofed < minRoofed || roofed > maxRoofed) continue
    result.push(route.reverse().map(at => ({ x: spots[at].x, y: spots[at].y, z: spots[at].z })))
  }
  return result
}

/** How far a point is from a way of straight pieces. */
export function distanceToWay(point: { x: number; y: number; z: number }, way: { x: number; y: number; z: number }[]) {
  let best = Infinity
  const p = new THREE.Vector3(point.x, point.y, point.z)
  const line = new THREE.Line3()
  const closest = new THREE.Vector3()
  for (let i = 0; i + 1 < way.length; i++) {
    line.start.set(way[i].x, way[i].y, way[i].z)
    line.end.set(way[i + 1].x, way[i + 1].y, way[i + 1].z)
    best = Math.min(best, line.closestPointToPoint(p, true, closest).distanceTo(p))
  }
  return best
}
