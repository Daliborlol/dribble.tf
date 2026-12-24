import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  BOARD_LIMITS,
  packNormal,
  parseElement,
  STROKE_SHAPES,
  type StrokeElement,
  type TextElement,
} from '../../src/live/shared/board.ts'
import { decodeDrawings, encodeDrawings } from '../../src/utils/drawingCodec.ts'

const floor = packNormal(0, 0, 1)
const wall = packNormal(1, 0, 0)

const arrow: StrokeElement = {
  id: 'a',
  by: 'me',
  map: 'pl_vigil_rc10',
  kind: 'stroke',
  shape: 'arrow',
  width: 2,
  color: '#f8a300',
  points: [100.4, -200.2, 64, 110.6, -190, 64, 121, -180, 70, 130, -170, 71],
  normals: [floor, floor, wall, floor],
  breaks: [2],
}
const circle: StrokeElement = {
  id: 'c',
  by: 'me',
  map: 'pl_vigil_rc10',
  kind: 'stroke',
  shape: 'circle',
  width: 0,
  color: '#ff2020',
  points: [0, 0, 0, 10, 0, 0, 10, 10, 0],
  fill: { vertices: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0], triangles: [0, 1, 2, 0, 2, 3] },
}
const text: TextElement = {
  id: 't',
  by: 'me',
  map: 'pl_vigil_rc10',
  kind: 'text',
  color: '#ffffff',
  position: [-5, 6, 7],
  text: 'hold "here", #1',
}

const throughLink = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown

describe('drawings in a link', () => {
  test('come back the same, in whole units', () => {
    const [first, second, third] = decodeDrawings(throughLink(encodeDrawings([arrow, circle, text]))).map(parseElement)
    const base = { id: 'shared', by: 'me', map: 'shared' }
    assert.deepEqual(first, {
      ...arrow,
      ...base,
      points: [100, -200, 64, 111, -190, 64, 121, -180, 70, 130, -170, 71],
    })
    assert.deepEqual(second, { ...circle, ...base })
    assert.deepEqual(third, { ...text, ...base })
  })

  test('rounding does not add up along a stroke', () => {
    const points = Array.from({ length: 900 }, (_, i) => i * 0.4)
    const [element] = decodeDrawings(encodeDrawings([{ ...arrow, points, normals: undefined, breaks: undefined }]))
    const read = parseElement(element) as StrokeElement
    read.points.forEach((value, i) => assert.ok(Math.abs(value - points[i]) <= 0.5))
  })

  test('every shape keeps its name', () => {
    for (const shape of STROKE_SHAPES) {
      const [element] = decodeDrawings(encodeDrawings([{ ...arrow, shape }]))
      assert.equal((parseElement(element) as StrokeElement).shape, shape)
    }
  })

  test('nonsense gives nothing, and never a huge array', () => {
    const [good] = encodeDrawings([arrow])
    const broken = [
      null,
      'x',
      { ...good, p: 'x' },
      { ...good, p: [1, 2] },
      { ...good, p: [1, 2, 3, null, 0, 0] },
      { ...good, p: [Infinity, 0, 0] },
      { ...good, p: [60000, 0, 0, 60000, 0, 0] },
      { ...good, s: 'constructor' },
      { ...good, s: 99 },
      { ...good, c: 'red' },
      { ...good, n: [1e9, floor] },
      { ...good, n: [-1, floor] },
      { ...good, n: [4, 1e9] },
      { ...good, n: [2, floor] },
      { ...good, f: [] },
      { ...good, f: 5 },
      { t: 5, c: 'ffffff', p: [0, 0, 0] },
      { t: 'a', c: 'ffffff', p: [0, 0] },
    ]
    assert.deepEqual(
      decodeDrawings(broken).map(parseElement),
      broken.map(() => null)
    )
    assert.deepEqual(decodeDrawings(undefined), [])
    assert.deepEqual(decodeDrawings({ length: 5 }), [])
    assert.equal(decodeDrawings(new Array(BOARD_LIMITS.elements + 50).fill(good)).length, BOARD_LIMITS.elements)
  })
})
