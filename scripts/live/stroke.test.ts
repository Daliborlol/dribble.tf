// The drawing rules of src/board/stroke against the real geometry of pl_upward_f12:
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/live/stroke.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import * as THREE from 'three'
// Not the main entry, see mapFile.ts
import { MeshBVH } from 'three-mesh-bvh/src/index.js'

import { packNormal, parseElement, unpackNormal, BOARD_LIMITS, type StrokeShape } from '../../src/live/shared/board.ts'
import { arcTop, buildArc } from '../../src/board/stroke/arc.ts'
import {
  floorPointAt,
  inkStart,
  StrokeBuilder,
  type DepthRule,
  type DragShape,
} from '../../src/board/stroke/builder.ts'
import { MapIndex } from '../../src/board/stroke/mapIndex.ts'
import { INK_LIFT, type StrokeGeometry } from '../../src/board/stroke/path.ts'
import { GeometryQuery, type Cut, type MapQuery } from '../../src/board/stroke/query.ts'
import { refloor } from '../../src/board/stroke/refloor.ts'
import { buildCircle } from '../../src/board/stroke/shapes.ts'
import { buildSightline, EYE_HEIGHT, sightEnd } from '../../src/board/stroke/sightline.ts'
import { buildTrace, type TraceSource } from '../../src/board/stroke/trace.ts'
import { loadMapFile, rtsView, toScreen } from './mapFile.ts'
import { walkableFloor, type Spot } from './walkable.ts'

const map = await loadMapFile('pl_upward_f12')
const index = new MapIndex(map.world)
const spots = walkableFloor(
  index,
  map.meta.spawns.map(({ origin: [x, y, z] }: { origin: number[] }) => ({ x, y, z }))
)

const UP = new THREE.Vector3(0, 0, 1)
const DOWN = new THREE.Vector3(0, 0, -1)
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

const bySquare = new Map<string, Spot[]>()
for (const spot of spots) {
  const key = `${Math.round(spot.x / 32)},${Math.round(spot.y / 32)}`
  bySquare.set(key, [...(bySquare.get(key) ?? []), spot])
}
const spotsAround = (spot: Spot, reach: number) => {
  const found: Spot[] = []
  for (let dx = -reach; dx <= reach; dx += 32) {
    for (let dy = -reach; dy <= reach; dy += 32) {
      found.push(...(bySquare.get(`${Math.round((spot.x + dx) / 32)},${Math.round((spot.y + dy) / 32)}`) ?? []))
    }
  }
  return found
}

/** Level ground under the open sky, with nothing but more of it for 192 units around. */
const open = spots.find(spot => {
  const around = spotsAround(spot, 192)
  return around.length === 13 * 13 && around.every(other => !other.isRoofed && Math.abs(other.z - spot.z) < 2)
})!

/** The edge of a floor with a drop of 96 units or more east of it, level ground before it, and the sky above both. */
const ledge = spots.find(spot => {
  if (spot.isRoofed) return false
  const before =
    spotsAround(spot, 0).length === 1 &&
    [32, 64, 96, 128].every(back => index.floorNear(spot.x - back, spot.y, spot.z, 4))
  if (!before || index.floorNear(spot.x + 48, spot.y, spot.z, 48)) return false
  return [48, 96, 160, 224].every(out => {
    const below = index.floorBelow(spot.x + out, spot.y, spot.z)
    const isOpen = !index.first(v(spot.x + out, spot.y, spot.z + 8), UP, 0, 4000)
    return below !== null && isOpen && spot.z - below.point.z >= 96 && spot.z - below.point.z < 600
  })
})!

/** A spot with a roof over it that has the sky above. */
const roofed = spots.find(spot => {
  if (!spot.isRoofed) return false
  const roof = index.first(v(spot.x, spot.y, spot.z + 3000), DOWN, 0, 3000)
  return roof !== null && roof.isFloor && roof.point.z - spot.z > 120 && roof.point.z - spot.z < 400
})!

const queryOf = (
  view: ReturnType<typeof rtsView>,
  more: { cut?: () => Cut | null; origin?: () => THREE.Vector3 } = {}
) => new GeometryQuery({ index: () => index, view: () => view, ...more })

/** An RTS view of a place from a side from which nothing stands before these points of it. */
const viewOf = (target: THREE.Vector3Like, pitch = 60, seen: THREE.Vector3Like[] = [target]) => {
  const ray = new THREE.Ray()
  for (let heading = 0; heading < 360; heading += 15) {
    const view = rtsView(target, 1800, pitch, heading)
    const query = queryOf(view)
    const isClear = seen.every(point => {
      const { x, y } = toScreen(point, view)
      query.ray(x, y, ray)
      const hit = query.hit(ray)
      return hit !== null && hit.point.distanceTo(v(point.x, point.y, point.z)) < 4
    })
    if (isClear) return view
  }
  throw new Error('no view of this place')
}

/** Draws along points of the scene as a hand would: in small moves, and returns every preview on the way. */
const draw = (
  query: MapQuery,
  view: ReturnType<typeof rtsView>,
  shape: DragShape,
  depth: DepthRule,
  way: THREE.Vector3Like[],
  during?: (builder: StrokeBuilder, at: number) => void
) => {
  const builder = new StrokeBuilder(query, shape, depth)
  const screen = way.map(point => toScreen(point, view))
  assert.ok(builder.begin(screen[0].x, screen[0].y, 0), 'the stroke begins')
  const previews = [builder.preview()]
  let time = 0
  for (let i = 1; i < screen.length; i++) {
    const steps = Math.max(1, Math.ceil(Math.hypot(screen[i].x - screen[i - 1].x, screen[i].y - screen[i - 1].y) / 5))
    for (let step = 1; step <= steps; step++) {
      time += 8
      builder.move(
        screen[i - 1].x + ((screen[i].x - screen[i - 1].x) * step) / steps,
        screen[i - 1].y + ((screen[i].y - screen[i - 1].y) * step) / steps,
        time
      )
      builder.tick(time)
      previews.push(builder.preview())
    }
    during?.(builder, i)
  }
  const last = screen[screen.length - 1]
  return { builder, previews, stroke: builder.finish(last.x, last.y), time }
}

const pointsOf = ({ points }: Pick<StrokeGeometry, 'points'>) =>
  Array.from({ length: points.length / 3 }, (_, i) => v(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]))

const asElement = (geometry: StrokeGeometry, shape: StrokeShape) =>
  parseElement({
    id: 'a',
    by: 'me',
    map: 'pl_upward_f12',
    color: '#f8a300',
    kind: 'stroke',
    shape,
    width: 1,
    ...geometry,
  })

describe('the map', () => {
  it('has the places the tests draw on', () => {
    assert.ok(spots.length > 20_000, `${spots.length} walkable spots`)
    assert.ok(open && ledge && roofed)
  })

  it('finds floors, and tells them from what is no floor', () => {
    const hit = index.first(v(open.x, open.y, open.z + 500), DOWN)!
    assert.ok(hit.isFloor)
    assert.ok(Math.abs(hit.point.z - open.z) < 0.01)
    assert.ok(hit.normal.z > 0.99)
    assert.ok(Math.abs(index.floorNear(open.x, open.y, open.z + 30, 48)!.point.z - open.z) < 0.01)
    assert.equal(index.floorNear(open.x, open.y, open.z + 60, 48), null)
    assert.ok(Math.abs(index.floorBelow(open.x, open.y, open.z + 300)!.point.z - open.z) < 0.01)
  })

  it('says what is between two points', () => {
    assert.equal(index.blocked(v(open.x - 180, open.y, open.z + 40), v(open.x + 180, open.y, open.z + 40)), null)
    const ground = index.blocked(v(open.x, open.y, open.z + 50), v(open.x + 10, open.y, open.z - 50))!
    assert.ok(Math.abs(ground.point.z - open.z) < 0.01)
    assert.ok(ground.normal.z > 0.99, 'the normal looks at where the ray came from')
  })

  it('finds the storey under a roof, with room to stand', () => {
    const roof = index.first(v(roofed.x, roofed.y, roofed.z + 3000), DOWN)!
    const storey = index.storeyBelow(roof.point)!
    assert.ok(roof.point.z - storey.point.z >= 72)
    assert.equal(index.first(storey.point.clone().setZ(storey.point.z + 2), UP, 0, 81), null)
    assert.equal(index.storeyBelow(v(open.x, open.y, open.z + 20)), null, 'nothing is under the ground')
  })

  it('looks through what is cut away, and not through the rest', () => {
    const view = rtsView(roofed, 1800, 89.9, 0)
    const { x, y } = toScreen(roofed, view)
    const ray = new THREE.Ray()
    const closed = queryOf(view)
    closed.ray(x, y, ray)
    const roof = closed.hit(ray)!
    assert.ok(roof.point.z > roofed.z + 100)

    const cut = { x: roofed.x, y: roofed.y, z: roofed.z + 100, r: 700 }
    const inside = queryOf(view, { cut: () => cut }).hit(ray)!
    assert.ok(inside.point.z <= cut.z, `sees ${inside.point.z} under the cut at ${cut.z}`)
    const elsewhere = queryOf(view, { cut: () => ({ ...cut, x: cut.x + 5000 }) }).hit(ray)!
    assert.ok(elsewhere.point.distanceTo(roof.point) < 0.01)
  })

  it('answers in Source units when it is given the corner of the map', () => {
    const view = openView
    const origin = v(-3000, 1200, -800)
    const scene = queryOf(view)
    const source = queryOf(view, { origin: () => origin })
    const { x, y } = toScreen(open, view)
    const a = new THREE.Ray()
    const b = new THREE.Ray()
    scene.ray(x, y, a)
    source.ray(x, y, b)
    assert.ok(b.origin.clone().sub(origin).distanceTo(a.origin) < 1e-6)
    assert.ok(source.hit(b)!.point.sub(origin).distanceTo(scene.hit(a)!.point) < 1e-6)
    assert.ok(
      Math.abs(
        source.floorNear(open.x + origin.x, open.y + origin.y, open.z + origin.z, 48)!.point.z - open.z - origin.z
      ) < 1e-6
    )
    assert.ok(Math.abs(source.unitsPerPixel(v(open.x, open.y, open.z).add(origin)) - scene.unitsPerPixel(open)) < 1e-9)
    assert.ok(scene.unitsPerPixel(open) > 4.9 && scene.unitsPerPixel(open) < 5.1, 'at 1800 units a pixel covers 5')
  })
})

const openView = viewOf(
  open,
  60,
  [-180, 0, 180].flatMap(dx => [-180, 0, 180].map(dy => v(open.x + dx, open.y + dy, open.z)))
)
const ledgeWay = [v(ledge.x - 128, ledge.y, ledge.z), v(ledge.x, ledge.y, ledge.z), v(ledge.x + 224, ledge.y, ledge.z)]
const lowGround = index.floorBelow(ledge.x + 224, ledge.y, ledge.z)!.point
const ledgeView = viewOf(ledge, 70, [ledgeWay[0], ledgeWay[1], lowGround])
/** Ink that lies on a floor far under the ledge. */
const isOnLowGround = (point: THREE.Vector3) =>
  point.z < ledge.z - 96 && index.floorNear(point.x, point.y, point.z - INK_LIFT, 3) !== null

describe('the floor rule', () => {
  const view = openView
  const query = queryOf(view)

  it('puts the ink on the floor under the pointer', () => {
    const way = [
      v(open.x - 180, open.y - 100, open.z),
      v(open.x + 80, open.y + 150, open.z),
      v(open.x + 180, open.y - 50, open.z),
    ]
    const { stroke, previews } = draw(query, view, 'pen', 'floor', way)
    const points = pointsOf(stroke!)
    assert.ok(points.length >= 3 && points.length < 40, `${points.length} points after thinning out`)
    for (const point of points) assert.ok(Math.abs(point.z - open.z - INK_LIFT) < 2)
    assert.ok(points[0].distanceTo(way[0]) < 4 && points[points.length - 1].distanceTo(way[2]) < 4)
    assert.equal(stroke!.breaks, undefined)
    assert.deepEqual(unpackNormal(stroke!.normals![0]), [0, 0, 1])
    assert.ok(asElement(stroke!, 'pen'))

    // Thinned out and evened out by at most 2 px, it is the same line
    const allowed = 2.3 * query.unitsPerPixel(open)
    const last = pointsOf(previews[previews.length - 1])
    const line = new THREE.Line3()
    for (const point of last) {
      const off = Math.min(
        ...points.slice(1).map((end, i) =>
          line
            .set(points[i], end)
            .closestPointToPoint(point, true, v(0, 0, 0))
            .distanceTo(point)
        )
      )
      assert.ok(off < allowed, `a drawn point is ${off} from the kept line`)
    }
  })

  it('never changes what is more than 24 px behind the pointer', () => {
    for (const shape of ['pen', 'arrow'] as const) {
      const { previews } = draw(queryOf(ledgeView), ledgeView, shape, 'floor', ledgeWay)
      for (let i = 1; i < previews.length; i++) {
        if (previews[i].isStraight || previews[i - 1].isStraight) continue
        const before = previews[i - 1].points
        const after = previews[i].points
        let changed = 0
        for (let at = 0; at < before.length / 3; at++) {
          if (at * 3 >= after.length) break
          if (
            before[at * 3] !== after[at * 3] ||
            before[at * 3 + 1] !== after[at * 3 + 1] ||
            before[at * 3 + 2] !== after[at * 3 + 2]
          ) {
            changed++
          }
        }
        assert.ok(after.length >= before.length - 7 * 3, 'only the ink held in the air is taken back')
        assert.ok(changed <= 7, `${changed} points moved at once`)
      }
    }
  })

  it('drops over a ledge: a pen in two pieces, an arrow in one', () => {
    const view = ledgeView
    const way = ledgeWay

    const pen = draw(queryOf(view), view, 'pen', 'floor', way).stroke!
    const points = pointsOf(pen)
    assert.equal(pen.breaks?.length, 1)
    const at = pen.breaks![0]
    assert.ok(Math.abs(points[at - 1].z - ledge.z - INK_LIFT) < 1, 'the first piece ends on the upper floor')
    assert.ok(points[at - 1].x < ledge.x + 110, 'and not far beyond its edge')
    assert.ok(isOnLowGround(points[points.length - 1]), 'the second is on the floor below')
    for (let i = 1; i < points.length; i++) {
      if (i !== at) assert.ok(Math.abs(points[i].z - points[i - 1].z) < 48, 'no piece goes down the wall')
    }
    assert.ok(asElement(pen, 'pen'))

    const arrow = draw(queryOf(view), view, 'arrow', 'floor', way).stroke!
    assert.equal(arrow.breaks, undefined)
    assert.ok(isOnLowGround(pointsOf(arrow).at(-1)!))
  })

  it('goes on under a roof, on the floor', () => {
    // From the open into the roofed spot's building along the walkable floor is what the measurement does. Here: the
    // pointer is over the roof, the ink is not on it
    const view = rtsView(roofed, 1800, 89.9, 0)
    const builder = new StrokeBuilder(
      queryOf(view, { cut: () => ({ x: roofed.x, y: roofed.y, z: roofed.z + 100, r: 700 }) }),
      'pen',
      'floor'
    )
    const from = toScreen(roofed, view)
    assert.ok(builder.begin(from.x, from.y, 0))
    // The cut is gone again: the roof is back under the pointer, the ink stays below
    const closed = new StrokeBuilder(queryOf(view), 'pen', 'floor')
    assert.ok(closed.begin(from.x, from.y, 0))
    assert.ok(closed.preview().points[2] > roofed.z + 100, 'a press on the roof draws on the roof')
    assert.ok(Math.abs(builder.preview().points[2] - roofed.z) < 48, 'a press through the cut draws on the floor')
    for (let i = 1; i <= 10; i++) builder.move(from.x + i * 4, from.y, i * 8)
    const stroke = builder.finish(from.x + 40, from.y)!
    for (const point of pointsOf(stroke)) assert.ok(Math.abs(point.z - roofed.z) < 48)
  })

  it('takes the floor at the foot of a wall, and lets the pen draw on the wall', () => {
    // Looking level at the wall under the ledge from the lower ground
    const below = index.floorBelow(ledge.x + 160, ledge.y, ledge.z)!.point
    const camera = new THREE.PerspectiveCamera(90, 16 / 9, 10, 15000)
    camera.up.set(0, 0, 1)
    camera.position.set(ledge.x + 200, ledge.y, below.z + 60)
    camera.lookAt(ledge.x, ledge.y, (ledge.z + below.z) / 2)
    camera.updateMatrixWorld(true)
    const view = { camera, width: 1280, height: 720 }
    const query = queryOf(view)
    const ray = new THREE.Ray()
    query.ray(640, 360, ray)
    const wall = query.hit(ray)
    if (!wall || wall.isFloor) return

    const arrow = inkStart(query, 640, 360, 'arrow', 'floor')!
    assert.equal(arrow.depth, 'floor')
    assert.ok(arrow.normal.z >= 0.7 && arrow.point.z < wall.point.z)
    const pen = inkStart(query, 640, 360, 'pen', 'floor')!
    assert.equal(pen.depth, 'surface')
    assert.ok(pen.point.distanceTo(wall.point) < 0.01)
  })

  it('finds a point for the radius of a circle', () => {
    const { x, y } = toScreen(v(open.x + 150, open.y, open.z), view)
    assert.ok(floorPointAt(query, x, y, open.z)!.distanceTo(v(open.x + 150, open.y, open.z)) < 1)
  })
})

describe('a view that moves', () => {
  const copyOf = (view: ReturnType<typeof rtsView>) => ({ ...view, camera: view.camera.clone() })
  const moveBy = ({ camera }: ReturnType<typeof rtsView>, step: THREE.Vector3Like) => {
    camera.position.add(step)
    camera.updateMatrixWorld(true)
  }

  /** The pointer rests over a place while the camera goes on by a step in every frame. */
  const slide = (
    view: ReturnType<typeof rtsView>,
    shape: DragShape,
    depth: DepthRule,
    from: THREE.Vector3Like,
    step: THREE.Vector3Like,
    frames: number
  ) => {
    const builder = new StrokeBuilder(queryOf(view), shape, depth)
    const { x, y } = toScreen(from, view)
    assert.ok(builder.begin(x, y, 0), 'the stroke begins')
    const previews = [builder.preview()]
    let time = 0
    for (let i = 0; i < frames; i++) {
      moveBy(view, step)
      time += 16
      builder.move(x, y, time)
      builder.tick(time)
      previews.push(builder.preview())
    }
    return { builder, previews, x, y, time }
  }

  const underPointer = (view: ReturnType<typeof rtsView>, x: number, y: number, z: number) => {
    const ray = new THREE.Ray()
    queryOf(view).ray(x, y, ray)
    return ray.at((z - ray.origin.z) / ray.direction.z, v(0, 0, 0))
  }

  it('draws on under a pointer that rests, as the map goes by', () => {
    const view = copyOf(openView)
    const from = v(open.x + 150, open.y, open.z)
    const { builder, previews, x, y, time } = slide(view, 'pen', 'floor', from, v(-5, 0, 0), 60)
    const last = previews[previews.length - 1]
    const points = pointsOf(last)
    assert.ok(points.length >= 12, `${points.length} points over 300 units`)
    assert.ok(points[0].distanceTo(from) < 4, 'begins where it was pressed')
    for (const point of points) assert.ok(Math.abs(point.z - open.z - INK_LIFT) < 2, 'on the floor')
    for (let i = 1; i < points.length; i++) {
      assert.ok(points[i].distanceTo(points[i - 1]) < 30, `a step of ${points[i].distanceTo(points[i - 1])} units`)
      assert.ok(points[i].x < points[i - 1].x, 'one way')
    }
    const end = underPointer(view, x, y, open.z + INK_LIFT)
    assert.ok(Math.abs(end.x - (open.x - 150)) < 1)
    assert.ok(points[points.length - 1].distanceTo(end) < 25, 'up to the pointer')

    // What is laid down stays as it is
    for (let i = 1; i < previews.length; i++) {
      const before = previews[i - 1].points
      assert.deepEqual(previews[i].points.slice(0, before.length), before)
    }
    assert.ok(!last.isStraight, 'the pointer rests on the screen, but not on the map')
    // A pixel covers about 5 units there
    assert.ok(builder.pixels > 48 && builder.pixels < 72, `${builder.pixels} px passed`)

    // The pointer goes on from there, with no jump
    for (let i = 1; i <= 6; i++) builder.move(x, y - i * 5, time + i * 8)
    const more = pointsOf(builder.preview())
    assert.ok(more.length > points.length)
    for (let i = points.length; i < more.length; i++) assert.ok(more[i].distanceTo(more[i - 1]) < 30)
    assert.deepEqual(more.slice(0, points.length), points)

    // And only now it rests
    builder.tick(time + 48 + 300)
    assert.ok(!builder.preview().isStraight)
    builder.tick(time + 48 + 500)
    assert.ok(builder.preview().isStraight)
  })

  it('is the stroke of a pointer that goes the same way over a map at rest', () => {
    const from = v(open.x + 150, open.y - 60, open.z)
    const { builder, x, y } = slide(copyOf(openView), 'arrow', 'floor', from, v(-4, 2, 0), 60)
    const slid = pointsOf(builder.finish(x, y)!)
    const to = v(from.x - 240, from.y + 120, from.z)
    const drawn = pointsOf(draw(queryOf(openView), openView, 'arrow', 'floor', [from, to]).stroke!)
    assert.equal(slid.length, drawn.length)
    assert.ok(slid.at(-1)!.distanceTo(drawn.at(-1)!) < 4, `ends ${slid.at(-1)!.distanceTo(drawn.at(-1)!)} apart`)
    const line = new THREE.Line3(v(from.x, from.y, from.z + INK_LIFT), v(to.x, to.y, to.z + INK_LIFT))
    for (const point of slid) {
      assert.ok(line.closestPointToPoint(point, true, v(0, 0, 0)).distanceTo(point) < 1, 'on the way of the camera')
    }
  })

  it('draws a bow while the view turns, and keeps it', () => {
    const view = copyOf(openView)
    const turning = new StrokeBuilder(queryOf(view), 'pen', 'floor')
    const { x, y } = toScreen(v(open.x + 170, open.y, open.z), view)
    assert.ok(turning.begin(x, y, 0))
    // Around the middle of the open ground, half a degree in every frame
    const away = view.camera.position.clone().sub(open)
    let time = 0
    for (let i = 1; i <= 120; i++) {
      away.applyAxisAngle(UP, THREE.MathUtils.degToRad(0.5))
      view.camera.position.copy(open).add(away)
      view.camera.lookAt(open.x, open.y, open.z)
      view.camera.updateMatrixWorld(true)
      time += 16
      turning.move(x, y, time)
      turning.tick(time)
    }
    const preview = turning.preview()
    const points = pointsOf(preview)
    assert.ok(!preview.isStraight && points.length >= 8, `${points.length} points, in a bow`)
    for (const point of points) {
      assert.ok(Math.abs(Math.hypot(point.x - open.x, point.y - open.y) - 170) < 2, 'around the middle')
      assert.ok(Math.abs(point.z - open.z - INK_LIFT) < 2, 'on the floor')
    }
    const end = underPointer(view, x, y, open.z + INK_LIFT)
    assert.ok(points.at(-1)!.distanceTo(end) < 25, `ends ${points.at(-1)!.distanceTo(end)} from the pointer`)
    const turned = THREE.MathUtils.radToDeg(Math.atan2(end.y - open.y, end.x - open.x))
    assert.ok(Math.abs(Math.abs(turned) - 60) < 0.5, `${turned} degrees`)
  })

  it('adds nothing while the place under the pointer stays the same', () => {
    const view = copyOf(openView)
    const from = v(open.x + 100, open.y + 60, open.z)
    // Toward the place, as the wheel zooms
    const toward = from.clone().sub(view.camera.position).normalize().multiplyScalar(12)
    const { builder, previews } = slide(view, 'pen', 'floor', from, toward, 40)
    assert.equal(pointsOf(previews.at(-1)!).length, 1)
    assert.ok(builder.pixels < 1, `${builder.pixels} px passed`)
  })

  it('keeps the rules of a drop and of an edge', () => {
    // The camera goes east until the pointer is where the test of the floor rule ends, from a side from which the
    // pointer is on the upper floor before that
    const step = 4
    const from = v(ledge.x - 48, ledge.y, ledge.z)
    const frames = (ledgeWay[2].x - from.x) / step
    const back = v(from.x - ledgeWay[2].x, 0, 0)
    const ray = new THREE.Ray()
    const heading = Array.from({ length: 24 }, (_, i) => i * 15).find(heading => {
      const end = rtsView(ledge, 1800, 70, heading)
      const start = copyOf(end)
      moveBy(start, back)
      const seenAt = (view: ReturnType<typeof rtsView>, through: THREE.Vector3) => {
        const { x, y } = toScreen(through, view)
        const query = queryOf(view)
        query.ray(x, y, ray)
        const hit = query.hit(ray)
        return hit?.isFloor ? hit.point.z - ledge.z : NaN
      }
      return (
        Math.abs(seenAt(start, from)) < 4 && Math.abs(seenAt(end, ledgeWay[1])) < 4 && seenAt(end, ledgeWay[2]) < -96
      )
    })
    assert.ok(heading !== undefined, 'a side to look from')
    for (const depth of ['floor', 'surface'] as const) {
      const view = rtsView(ledge, 1800, 70, heading)
      moveBy(view, back)
      const { builder, previews, x, y } = slide(view, 'pen', depth, from, v(step, 0, 0), frames)
      for (let i = 1; i < previews.length; i++) {
        const before = previews[i - 1].points
        const after = previews[i].points
        let changed = 0
        for (let at = 0; at < Math.min(before.length, after.length) / 3; at++) {
          if ([0, 1, 2].some(k => before[at * 3 + k] !== after[at * 3 + k])) changed++
        }
        assert.ok(after.length >= before.length - 7 * 3, 'only the ink held in the air is taken back')
        assert.ok(changed <= 7, `${changed} points moved at once`)
      }
      const stroke = builder.finish(x, y)!
      const points = pointsOf(stroke)

      assert.ok(stroke.breaks && stroke.breaks.length >= 1, `${depth}: a piece of its own below`)
      const at = stroke.breaks[0]
      assert.ok(
        Math.abs(points[at - 1].z - ledge.z - INK_LIFT) < 1,
        `${depth}: the first piece ends on the upper floor`
      )
      assert.ok(points[at - 1].x < ledge.x + 110, `${depth}: and not far beyond its edge`)
      assert.ok(isOnLowGround(points[points.length - 1]), `${depth}: the last is on the floor below`)
    }
  })

  it('goes on from the ink when the pointer was carried along with the map', () => {
    const view = copyOf(openView)
    const way = [v(open.x - 150, open.y - 80, open.z), v(open.x - 60, open.y - 80, open.z)]
    const { builder } = draw(queryOf(view), view, 'pen', 'floor', way)
    const before = pointsOf(builder.preview())
    // A drag of the map: the camera goes one way, and the pointer stays on the same ground
    moveBy(view, v(-120, -90, 0))
    const held = toScreen(way[1], view)
    builder.carry(held.x, held.y, 1000)
    const after = pointsOf(builder.preview())
    assert.ok(after.length - before.length <= 2, `${after.length - before.length} points for a way of nothing`)
    assert.deepEqual(after.slice(0, before.length), before)
    assert.ok(after.at(-1)!.distanceTo(v(way[1].x, way[1].y, way[1].z + INK_LIFT)) < 12)
  })
})

describe('a trembling hand', () => {
  /** How much a line on the ground turns at its sharpest point, in radians. */
  const sharpestTurn = (points: THREE.Vector3[]) => {
    let sharpest = 0
    for (let i = 1; i + 1 < points.length; i++) {
      const before = points[i]
        .clone()
        .sub(points[i - 1])
        .setZ(0)
      const after = points[i + 1].clone().sub(points[i]).setZ(0)
      if (before.length() > 1 && after.length() > 1) sharpest = Math.max(sharpest, before.angleTo(after))
    }
    return sharpest
  }

  it('leaves no corners in a bend that was drawn from far away', () => {
    // 8 units a pixel, and a hand that is off by up to a pixel and a half
    const view = rtsView(open, 3000, 75, 0)
    const query = queryOf(view)
    const builder = new StrokeBuilder(query, 'pen', 'floor')
    const { x, y } = toScreen(open, view)
    const radius = 20
    const place = (at: number, tremble: number) => ({
      x: Math.round(x + Math.cos(at) * (radius + tremble)),
      y: Math.round(y + Math.sin(at) * (radius + tremble)),
    })
    const from = place(0, 0)
    assert.ok(builder.begin(from.x, from.y, 0))
    const STEPS = 48
    for (let i = 1; i <= STEPS; i++) {
      const to = place((i / STEPS) * 4, 1.5 * Math.sin(i * 2.4))
      builder.move(to.x, to.y, i * 8)
    }
    const drawn = pointsOf(builder.preview())
    const end = place(4, 0)
    const points = pointsOf(builder.finish(end.x, end.y)!)

    assert.ok(sharpestTurn(points) < 0.7 * sharpestTurn(drawn), `${sharpestTurn(points)} of ${sharpestTurn(drawn)}`)
    for (const point of points) {
      const floor = index.floorNear(point.x, point.y, point.z - INK_LIFT, 4)
      assert.ok(floor, 'the ink is still on the ground')
    }
    assert.ok(points[0].distanceTo(drawn[0]) < 0.1, 'it begins where it began')
    const shift = Math.max(...points.map(point => Math.min(...drawn.map(other => other.distanceTo(point)))))
    assert.ok(shift < 4 * query.unitsPerPixel(open), `nothing has moved far, at most ${shift}`)
  })
})

describe('straight strokes', () => {
  const view = openView
  const query = queryOf(view)
  const wobbly = [0, 1, 2, 3, 4, 5, 6].map(i => v(open.x - 180 + i * 60, open.y - 100 + i * 20 + (i % 2) * 40, open.z))

  it('is straight in steps of 15 degrees while Shift is down', () => {
    const { builder } = draw(query, view, 'pen', 'floor', wobbly)
    assert.ok(!builder.preview().isStraight)
    builder.setShift(true)
    const preview = builder.preview()
    assert.ok(preview.isStraight)
    const points = pointsOf(preview)
    const along = points[points.length - 1].clone().sub(points[0])
    const degrees = THREE.MathUtils.radToDeg(Math.atan2(along.y, along.x))
    assert.ok(Math.abs(degrees - Math.round(degrees / 15) * 15) < 0.1, `${degrees} degrees`)
    for (const point of points) {
      const off = point.clone().sub(points[0])
      assert.ok(Math.abs(off.x * along.y - off.y * along.x) / along.length() < 0.2)
      assert.ok(Math.abs(point.z - open.z - INK_LIFT) < 2)
    }
    builder.setShift(false)
    assert.ok(!builder.preview().isStraight, 'and as drawn again when it is let go')
  })

  it('becomes straight when the pointer rests for 400 ms', () => {
    const { builder, time } = draw(query, view, 'pen', 'floor', wobbly)
    builder.tick(time + 300)
    assert.ok(!builder.preview().isStraight)
    builder.tick(time + 500)
    assert.ok(builder.preview().isStraight)
    const last = toScreen(wobbly[6], view)
    assert.equal(builder.finish(last.x, last.y)!.points.length, 6)
  })

  it('draws a nearly straight arrow straight, and leaves a bent one alone', () => {
    const nearly = [0, 1, 2, 3, 4].map(i => v(open.x - 180 + i * 90, open.y + (i % 2) * 6, open.z))
    assert.equal(draw(query, view, 'arrow', 'floor', nearly).stroke!.points.length, 6)
    const bent = [v(open.x - 180, open.y, open.z), v(open.x, open.y, open.z), v(open.x, open.y + 180, open.z)]
    assert.ok(draw(query, view, 'arrow', 'floor', bent).stroke!.points.length > 6)
  })

  it('follows the floor when it is straight', () => {
    const view = ledgeView
    const { builder } = draw(queryOf(view), view, 'arrow', 'floor', [ledgeWay[0], ledgeWay[2]])
    builder.setShift(true)
    const preview = builder.preview()
    assert.ok(preview.isStraight)
    const points = pointsOf(preview)
    const last = points[points.length - 1]
    assert.ok(Math.abs(points[0].z - ledge.z - INK_LIFT) < 1)
    assert.ok(isOnLowGround(last))
    const along = v(last.x - points[0].x, last.y - points[0].y, 0).normalize()
    for (const point of points) {
      const off = point.clone().sub(points[0])
      assert.ok(Math.abs(off.x * along.y - off.y * along.x) < 0.5, 'straight, seen from above')
    }
    assert.ok(
      points.some(point => Math.abs(point.z - ledge.z - INK_LIFT) < 1 && point.distanceTo(points[0]) > 100),
      'on the upper floor to its edge'
    )
  })
})

describe('the surface rule', () => {
  it('draws on what is seen, a roof too', () => {
    const view = rtsView(roofed, 1800, 89.9, 0)
    const way = [v(roofed.x - 8, roofed.y, roofed.z), v(roofed.x + 8, roofed.y, roofed.z)]
    const { stroke } = draw(queryOf(view), view, 'pen', 'surface', way)
    for (const point of pointsOf(stroke!)) assert.ok(point.z > roofed.z + 100)
  })

  it('bridges an edge on level and then goes over to the new surface, in a piece of its own', () => {
    const view = ledgeView
    const { stroke, previews } = draw(queryOf(view), view, 'pen', 'surface', ledgeWay)
    const points = pointsOf(stroke!)
    assert.ok(stroke!.breaks && stroke!.breaks.length >= 1)
    assert.ok(isOnLowGround(points[points.length - 1]))
    const at = stroke!.breaks![0]
    for (let i = 0; i < at; i++)
      assert.ok(Math.abs(points[i].z - ledge.z - INK_LIFT) < 1, 'level up to the edge and over it')
    assert.ok(points[at].z < ledge.z - 96, 'the next piece is on what is seen below')
    for (let i = 1; i < previews.length; i++) {
      const before = previews[i - 1].points
      const after = previews[i].points
      let changed = 0
      for (let at = 0; at < before.length; at++) if (before[at] !== after[at]) changed++
      assert.ok(changed <= 7 * 3, `${changed / 3} points moved at once`)
    }
  })

  it('changes rule in the middle of a stroke', () => {
    const view = rtsView(roofed, 1800, 89.9, 0)
    const cut = { x: roofed.x, y: roofed.y, z: roofed.z + 100, r: 700 }
    let isCut = true
    const query = queryOf(view, { cut: () => (isCut ? cut : null) })
    const way = [0, 1, 2, 3, 4].map(i => v(roofed.x + i * 8, roofed.y, roofed.z))
    const { stroke } = draw(query, view, 'pen', 'floor', way, (builder, at) => {
      if (at !== 2) return
      isCut = false
      builder.setDepth('surface')
    })
    const points = pointsOf(stroke!)
    assert.ok(Math.abs(points[0].z - roofed.z) < 48, 'begins on the floor')
    assert.ok(points[points.length - 1].z > roofed.z + 100, 'ends on the roof')
    assert.equal(stroke!.breaks?.length, 1)
  })
})

describe('circles and areas', () => {
  const query = queryOf(openView)

  it('lays a circle on the floor, closed, with ground inside', () => {
    const circle = buildCircle(query, open, 150)
    const rim = pointsOf(circle)
    assert.ok(rim[0].distanceTo(rim[rim.length - 1]) < 1e-9, 'closed')
    for (const point of rim) {
      assert.ok(Math.abs(Math.hypot(point.x - open.x, point.y - open.y) - 150) < 0.2)
      assert.ok(Math.abs(point.z - open.z - INK_LIFT) < 2)
    }
    const { vertices, triangles } = circle.fill!
    assert.ok(vertices.length / 3 <= BOARD_LIMITS.fillVertices && triangles.length <= BOARD_LIMITS.fillVertices * 6)
    let area = 0
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(corner =>
        v(vertices[triangles[i + corner] * 3], vertices[triangles[i + corner] * 3 + 1], 0)
      )
      area += b.sub(a).cross(c.sub(a)).z / 2
    }
    assert.ok(Math.abs(area / (Math.PI * 150 * 150) - 1) < 0.03, `the ground covers ${area} square units`)
    assert.ok(asElement(circle, 'circle'))

    const preview = buildCircle(query, open, 150, true)
    assert.ok(preview.fill!.vertices.length < vertices.length)
  })

  it('leaves out the ground that would hang over a ledge', () => {
    const whole = buildCircle(query, open, 150).fill!
    const circle = buildCircle(query, ledge, 150)
    const { vertices, triangles } = circle.fill!
    assert.ok(triangles.length < whole.triangles.length, 'there is a hole where the floor ends')
    for (let i = 0; i < triangles.length; i += 3) {
      const heights = [0, 1, 2].map(corner => vertices[triangles[i + corner] * 3 + 2])
      assert.ok(Math.max(...heights) - Math.min(...heights) <= 64 + 1e-9)
    }
    assert.ok(asElement(circle, 'circle'))
  })

  it('stays within the limits at any size', () => {
    for (const radius of [1, 30, 700, 3000]) {
      const circle = buildCircle(query, open, radius)
      assert.ok(circle.points.length / 3 <= 97)
      assert.ok(!circle.fill || circle.fill.vertices.length / 3 <= BOARD_LIMITS.fillVertices)
      assert.ok(asElement(circle, 'circle'), `radius ${radius}`)
    }
  })

  it('closes an area and tints its ground', () => {
    const view = openView
    const corners = [
      v(open.x - 160, open.y - 120, open.z),
      v(open.x + 160, open.y - 120, open.z),
      v(open.x + 160, open.y + 120, open.z),
      v(open.x - 160, open.y + 120, open.z),
    ]
    const { stroke, previews } = draw(queryOf(view), view, 'area', 'floor', [
      ...corners,
      v(open.x - 160, open.y - 90, open.z),
    ])
    const outline = pointsOf(stroke!)
    assert.ok(outline[0].distanceTo(outline[outline.length - 1]) < 1e-9, 'closed')
    const { vertices, triangles } = stroke!.fill!
    let area = 0
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(corner =>
        v(vertices[triangles[i + corner] * 3], vertices[triangles[i + corner] * 3 + 1], 0)
      )
      area += Math.abs(b.sub(a).cross(c.sub(a)).z) / 2
    }
    assert.ok(Math.abs(area / (320 * 240) - 1) < 0.08, `the ground covers ${area} square units of 76800`)
    for (let i = 2; i < vertices.length; i += 3) assert.ok(Math.abs(vertices[i] - open.z - INK_LIFT) < 2)
    assert.ok(asElement(stroke!, 'area'))
    assert.ok(previews[previews.length - 1].fill, 'the preview is tinted too')
  })
})

describe('arcs', () => {
  it('goes over a top above the higher end', () => {
    const from = v(0, 0, 0)
    const to = v(300, 400, 400)
    const arc = buildArc(from, to)
    const points = pointsOf(arc)
    assert.equal(arc.normals, undefined)
    assert.ok(points[0].distanceTo(from) < 0.06 && points[points.length - 1].distanceTo(to) < 0.06)
    assert.equal(arcTop(from, to), 400 + 100)
    assert.ok(Math.abs(Math.max(...points.map(point => point.z)) - 500) < 2)
    // Before the landing it is above the roof it lands on, not inside its edge
    const late = points[Math.round(points.length * 0.9)]
    assert.ok(late.z > 400)
    assert.ok(points.length >= 16 && points.length <= 65)
    assert.ok(asElement(arc, 'arc'))
  })

  it('rises 96 units at least, also between two points next to each other', () => {
    assert.equal(arcTop(v(0, 0, 10), v(20, 0, 0)), 106)
    assert.ok(asElement(buildArc(v(0, 0, 10), v(0, 0, 10)), 'arc'))
  })
})

describe('sightlines', () => {
  const query = queryOf(openView)

  it('is one line when the two see each other', () => {
    const floor = index.floorNear(open.x - 180, open.y, open.z, 8)!
    const from = sightEnd(floor)
    const to = sightEnd(index.floorNear(open.x + 180, open.y, open.z, 8)!)
    assert.equal(from.z, floor.point.z + EYE_HEIGHT)
    const line = buildSightline(query, from, to)
    assert.equal(line.blockedAt, null)
    assert.equal(line.points.length, 6)
    assert.equal(line.normals, undefined)
    assert.equal(line.breaks, undefined)
    assert.ok(asElement(line, 'line'))
  })

  it('says where it is blocked', () => {
    // From the upper floor to the foot of the wall under its edge
    const below = index.floorBelow(ledge.x + 64, ledge.y, ledge.z, 4096)!
    const from = { x: ledge.x - 200, y: ledge.y, z: ledge.z + EYE_HEIGHT }
    const to = sightEnd(below)
    const line = buildSightline(query, from, to)
    assert.ok(line.blockedAt)
    assert.deepEqual(line.breaks, [2, 4, 6], 'what is seen, what is hidden, and the two strokes of the cross')
    const points = pointsOf(line)
    assert.ok(points[1].distanceTo(points[2]) < 1e-9)
    assert.ok(points[1].distanceTo(v(line.blockedAt!.x, line.blockedAt!.y, line.blockedAt!.z)) < 0.1)
    const along = v(to.x - from.x, to.y - from.y, to.z - from.z).normalize()
    assert.ok(
      Math.abs(points[5].clone().sub(points[4]).normalize().dot(along)) < 1e-3,
      'the cross stands across the line'
    )
    assert.ok(asElement(line, 'line'))
  })
})

describe('traces', () => {
  const query = queryOf(openView)
  // A walk east, a jump, a walk on, a teleport to the south and a walk on from there, a death, and a walk north
  const steps: (THREE.Vector3 | null)[] = []
  for (let tick = 0; tick < 300; tick++) {
    if (tick < 100) steps.push(v(open.x - 180 + tick * 1.2, open.y, open.z))
    else if (tick < 140)
      steps.push(v(open.x - 60 + (tick - 100) * 1.5, open.y, open.z + 45 * Math.sin(((tick - 100) / 40) * Math.PI)))
    else if (tick < 150) steps.push(v(open.x + (tick - 140) * 1.5, open.y, open.z))
    else if (tick < 200) steps.push(v(open.x - 100 + (tick - 150) * 2, open.y - 150, open.z))
    else if (tick < 210) steps.push(null)
    else steps.push(v(open.x, open.y + 60 + (tick - 210), open.z))
  }
  const source: TraceSource = {
    positionAt(tick, into) {
      const step = steps[tick]
      if (!step) return false
      Object.assign(into, { x: step.x, y: step.y, z: step.z })
      return true
    },
    jumpsAfter: tick => tick === 149,
  }

  it('lies on the ground where he walked and hangs in the air where he jumped', () => {
    const pieces = buildTrace(query, source, 0, 299)
    assert.deepEqual(
      pieces.map(piece => piece.inAir),
      [false, true, false]
    )
    assert.deepEqual(
      pieces.map(piece => piece.shape),
      ['pen', 'pen', 'arrow']
    )
    const [walk, jump, on] = pieces
    assert.ok(walk.normals && !jump.normals)
    assert.ok(walk.points.length <= 5 * 3, 'a straight walk needs few points')
    const flight = pointsOf(jump)
    assert.ok(Math.abs(Math.max(...flight.map(point => point.z)) - open.z - 45) < 3)
    // The first and the last steps of a jump are still near the ground
    assert.ok(Math.abs(flight[0].x - (open.x - 60)) < 16 && Math.abs(flight[flight.length - 1].x - open.x) < 16)
    assert.ok(pointsOf(walk).at(-1)!.distanceTo(flight[0]) < 3, 'the flight begins where the walk ends')
    assert.equal(on.breaks?.length, 2, 'a teleport and a death leave gaps')
    for (const piece of pieces) assert.ok(asElement(piece, piece.shape))
  })

  it('shows only the ticks asked for, and nothing of someone who is not there', () => {
    const late = buildTrace(query, source, 215, 299)
    assert.equal(late.length, 1)
    assert.equal(late[0].shape, 'arrow')
    assert.deepEqual(buildTrace(query, source, 200, 209), [])
  })
})

describe('a drawing on another floor', () => {
  it('drops from a roof to the floor under it and goes up again', () => {
    const view = rtsView(roofed, 1800, 89.9, 0)
    const query = queryOf(view)
    const way = [v(roofed.x - 8, roofed.y, roofed.z), v(roofed.x + 8, roofed.y, roofed.z)]
    const onRoof = draw(query, view, 'pen', 'floor', way).stroke!
    const roof = pointsOf(onRoof)[0].z
    assert.ok(roof > roofed.z + 100)

    const dropped = refloor(query, onRoof, 'drop')!
    for (const point of pointsOf(dropped))
      assert.ok(point.z < roof - 48 && index.floorNear(point.x, point.y, point.z - INK_LIFT, 1))
    assert.equal(dropped.points.length, onRoof.points.length)
    assert.ok(asElement(dropped, 'pen'))

    const raised = refloor(query, dropped, 'raise')!
    assert.ok(pointsOf(raised).every(point => point.z > pointsOf(dropped)[0].z + 48))
  })

  it('moves along the ground', () => {
    const query = queryOf(openView)
    const circle = buildCircle(query, open, 80)
    const moved = refloor(query, circle, { dx: 60, dy: -40 })!
    const before = pointsOf(circle)
    pointsOf(moved).forEach((point, i) => {
      assert.ok(Math.abs(point.x - before[i].x - 60) < 0.11 && Math.abs(point.y - before[i].y + 40) < 0.11)
      assert.ok(index.floorNear(point.x, point.y, point.z - INK_LIFT, 1))
    })
    assert.equal(moved.fill!.triangles.length, circle.fill!.triangles.length)
    assert.ok(asElement(moved, 'circle'))
    assert.equal(refloor(query, buildArc(v(0, 0, 0), v(100, 0, 0)), 'drop'), null, 'an arc has no floor to drop to')
    assert.equal(refloor(query, buildArc(v(0, 0, 0), v(100, 0, 0)), { dx: 5, dy: 0 })!.points[0], 5)
  })
})

describe('a small map', () => {
  const slab = (at: THREE.Vector3, size: THREE.Vector3, material = new THREE.MeshBasicMaterial()) => {
    const geometry = new THREE.BoxGeometry(size.x, size.y, size.z).translate(at.x, at.y, at.z)
    geometry.boundsTree = new MeshBVH(geometry)
    return new THREE.Mesh(geometry, material)
  }
  const glass = () => new THREE.MeshBasicMaterial({ transparent: true })
  const world = new THREE.Group()
  world.add(slab(v(0, 0, -5), v(1000, 1000, 10)))
  const small = new MapIndex(world)
  const put = (mesh: THREE.Mesh) => {
    world.add(mesh)
    world.updateMatrixWorld(true)
    small.refresh()
  }

  it('sees through a fence, and not through a grate one walks on', () => {
    put(slab(v(100, 0, 50), v(2, 200, 100), glass()))
    const level = v(1, 0, 0)
    assert.equal(small.first(v(0, 0, 50), level, 0, 200)?.point.x, 99, 'a player does not get through')
    assert.equal(small.first(v(0, 0, 50), level, 0, 200, { isSight: true }), null)
    put(slab(v(-200, 0, 101), v(100, 100, 2), glass()))
    assert.equal(small.first(v(-200, 0, 300), DOWN, 0, 400, { isSight: true })?.point.z, 102)
  })

  it('goes under a rail that lies on the floor, and up on a wide platform', () => {
    put(slab(v(0, 200, 4), v(400, 4, 8)))
    assert.equal(small.floorNear(0, 200, 0, 48)?.point.z, 0)
    put(slab(v(0, 400, 4), v(400, 100, 8)))
    assert.equal(small.floorNear(0, 400, 0, 48)?.point.z, 8)
  })

  it('finds a mesh that was listed before three had placed it', () => {
    const late = slab(v(0, 0, 0), v(50, 50, 10))
    late.position.set(300, 300, 200)
    world.add(late)
    small.refresh()
    world.updateMatrixWorld(true)
    small.refresh()
    assert.equal(small.floorNear(300, 300, 200, 48)?.point.z, 205)
  })

  it('raises a drawing in one piece where only a higher roof is over a part of it', () => {
    put(slab(v(-200, -300, 195), v(400, 100, 10)))
    put(slab(v(200, -300, 595), v(400, 100, 10)))
    const query = new GeometryQuery({ index: () => small, view: () => openView })
    const points = [-90, -30, 30, 90].flatMap(x => [x, -300, INK_LIFT])
    const stroke = { points, normals: points.slice(0, 4).map(() => packNormal(0, 0, 1)) }
    assert.deepEqual(
      pointsOf(refloor(query, stroke, 'raise')!).map(({ z }) => z - INK_LIFT),
      [200, 200, 200, 200]
    )
  })
})
