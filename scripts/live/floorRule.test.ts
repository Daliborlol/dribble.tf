// How well the floor rule follows the ways people walk, on real maps:
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/live/floorRule.test.ts
//
// The walkable floor of a map is filled in from its spawns, and shortest ways over it of which 20 to 80 % are under a
// roof are traced from an RTS camera 1800 units away, 40 to 75 degrees down, by a hand that shakes by 1.5 px. A way
// counts when at least 95 % of its ink lies within 32 units of it. ROUTES sets how many ways a map gets (100).
//
// Three numbers for each shape: of all ways as they are; of all ways when the storey under the pointer is opened first
// (one press of J) where the start is hidden; and of the ways whose start is in view without that. The first is low
// because most of these ways begin under a roof or behind a wall, where a press lands on the roof.
import assert from 'node:assert/strict'
import { it } from 'node:test'

import * as THREE from 'three'

import { StrokeBuilder, type DragShape } from '../../src/board/stroke/builder.ts'
import { MapIndex } from '../../src/board/stroke/mapIndex.ts'
import { GeometryQuery, type Cut } from '../../src/board/stroke/query.ts'
import { loadMapFile, rtsView, toScreen } from './mapFile.ts'
import { distanceToWay, routes, seeded, walkableFloor } from './walkable.ts'

const ROUTES = Number(process.env.ROUTES ?? 100)
const JITTER_PX = 1.5

type Way = { x: number; y: number; z: number }[]

const gauss = (random: () => number) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())

/** Traces a way with a shape. Null when the stroke cannot begin; else whether it began on the way and how much of its ink is near it. */
const trace = (index: MapIndex, way: Way, shape: DragShape, random: () => number, opensRoof: boolean) => {
  const centre = way.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(way.length)
  const view = rtsView(centre, 1800, 40 + random() * 35, random() * 360)
  let cut: Cut | null = null
  const query = new GeometryQuery({ index: () => index, view: () => view, cut: () => cut })
  const screen = way.map(point => toScreen(point, view))

  if (opensRoof) {
    const ray = new THREE.Ray()
    query.ray(screen[0].x, screen[0].y, ray)
    const seen = query.hit(ray)
    if (seen && seen.point.distanceTo(way[0]) > 32) {
      const storey = index.storeyBelow({
        x: seen.point.x + seen.normal.x * 2,
        y: seen.point.y + seen.normal.y * 2,
        z: seen.point.z,
      })
      if (storey)
        cut = { x: seen.point.x, y: seen.point.y, z: Math.min(storey.point.z + 100, seen.point.z - 8), r: 700 }
    }
  }

  const builder = new StrokeBuilder(query, shape, 'floor')
  if (!builder.begin(screen[0].x, screen[0].y, 0)) return null
  const [x, y, z] = builder.preview().points
  const beginsOnWay = Math.hypot(x - way[0].x, y - way[0].y, z - way[0].z) <= 32

  let time = 0
  for (let i = 1; i < screen.length; i++) {
    const steps = Math.max(1, Math.ceil(Math.hypot(screen[i].x - screen[i - 1].x, screen[i].y - screen[i - 1].y) / 5))
    for (let step = 1; step <= steps; step++) {
      time += 8
      builder.move(
        screen[i - 1].x + ((screen[i].x - screen[i - 1].x) * step) / steps + gauss(random) * JITTER_PX,
        screen[i - 1].y + ((screen[i].y - screen[i - 1].y) * step) / steps + gauss(random) * JITTER_PX,
        time
      )
    }
  }
  const last = screen[screen.length - 1]
  const stroke = builder.finish(last.x, last.y)
  if (!stroke) return null

  // By length: every 8 units of ink count once
  const starts = new Set(stroke.breaks ?? [])
  let near = 0
  let total = 0
  for (let i = 1; i < stroke.points.length / 3; i++) {
    if (starts.has(i)) continue
    const a = new THREE.Vector3().fromArray(stroke.points, (i - 1) * 3)
    const b = new THREE.Vector3().fromArray(stroke.points, i * 3)
    const pieces = Math.max(1, Math.ceil(a.distanceTo(b) / 8))
    for (let piece = 0; piece < pieces; piece++) {
      total++
      if (distanceToWay(a.clone().lerp(b, (piece + 0.5) / pieces), way) <= 32) near++
    }
  }
  return { beginsOnWay, isGood: total > 0 && near / total >= 0.95 }
}

for (const folder of ['koth_product_final', 'pl_upward_f12']) {
  it(`follows the ways people walk on ${folder}`, async () => {
    const map = await loadMapFile(folder)
    const index = new MapIndex(map.world)
    const spots = walkableFloor(
      index,
      map.meta.spawns.map(({ origin: [x, y, z] }: { origin: number[] }) => ({ x, y, z }))
    )
    const ways = routes(spots, ROUTES, seeded(7))
    assert.equal(ways.length, ROUTES)

    for (const shape of ['pen', 'arrow'] as const) {
      const count = (opensRoof: boolean) => {
        const random = seeded(99)
        const results = ways.map(way => trace(index, way, shape, random, opensRoof))
        const inView = results.filter(result => result?.beginsOnWay)
        return {
          good: results.filter(result => result?.isGood).length,
          inView: inView.length,
          goodInView: inView.filter(result => result!.isGood).length,
        }
      }
      const closed = count(false)
      const opened = count(true)
      const share = (part: number, of: number) => `${part} of ${of} (${Math.round((part / of) * 100)} %)`
      console.log(
        `${folder}, ${shape}: ${share(closed.good, ROUTES)} as they are, ${share(opened.good, ROUTES)} with the roof over the start opened, ` +
          `${share(closed.goodInView, closed.inView)} of those whose start is in view`
      )
      assert.ok(closed.goodInView / closed.inView >= 0.6, 'ways that begin in view are followed')
      assert.ok(opened.good / ROUTES >= 0.5, 'and most of all ways once the roof over the start is open')
    }
  })
}
