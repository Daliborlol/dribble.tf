import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  Board,
  BOARD_LIMITS,
  packNormal,
  parseElement,
  parseOp,
  parseText,
  unpackNormal,
  type BoardActor,
} from '../../src/live/shared/board.ts'
import { stroke } from './helpers.ts'

const anna: BoardActor = { id: 'anna', isHost: false, canDraw: true }
const ben: BoardActor = { id: 'ben', isHost: false, canDraw: true }
const host: BoardActor = { id: 'host', isHost: true, canDraw: true }

describe('reading elements', () => {
  test('takes what the viewer draws and leaves unknown fields behind', () => {
    const element = {
      ...stroke('a'),
      normals: [1, 2, 3],
      breaks: [2],
      fill: { vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2] },
      moment: { demo: 'x', tick: 5 },
    }
    assert.deepEqual(parseElement({ ...element, __proto__: null, extra: 1, onclick: 'x' }), element)
  })

  const position = [1, 2, 3]
  const base = { id: 'a', by: 'b', map: 'm', color: '#ffffff' }
  const wrong: [string, unknown][] = [
    ['nothing', null],
    ['a list', [stroke('a')]],
    ['no id', { ...stroke('a'), id: '' }],
    ['an id with markup', { ...stroke('a'), id: '<b>' }],
    ['a colour that is css', { ...stroke('a'), color: 'red;background:url(x)' }],
    ['infinite coordinates', JSON.parse(JSON.stringify(stroke('a')).replace('[0,0,0', '[1e999,0,0'))],
    ['NaN', { ...stroke('a'), points: [NaN, 0, 0] }],
    ['coordinates far off the map', { ...stroke('a'), points: [1e6, 0, 0] }],
    ['half a point', { ...stroke('a'), points: [0, 0, 0, 1] }],
    ['no points', { ...stroke('a'), points: [] }],
    ['too many points', { ...stroke('a'), points: Array(BOARD_LIMITS.points * 3 + 3).fill(0) }],
    ['too few normals', { ...stroke('a'), normals: [1] }],
    ['normals out of range', { ...stroke('a'), normals: [1, 2, 99999] }],
    ['breaks out of order', { ...stroke('a'), breaks: [2, 1] }],
    ['a break after the end', { ...stroke('a'), breaks: [3] }],
    ['a triangle of missing vertices', { ...stroke('a'), fill: { vertices: Array(9).fill(0), triangles: [0, 1, 3] } }],
    ['an unknown shape', { ...stroke('a'), shape: 'constructor' }],
    ['a width of 1.5', { ...stroke('a'), width: 1.5 }],
    ['an empty text', { ...base, kind: 'text', position, text: ' ​ ' }],
    [
      'a symbol called constructor',
      { ...base, kind: 'sticker', position, sticker: { kind: 'symbol', symbol: 'constructor' } },
    ],
    ['class 10', { ...base, kind: 'sticker', position, sticker: { kind: 'class', classId: 10, team: 'red' } }],
    ['an unknown kind', { ...base, kind: 'script', position }],
    ['a moment without a demo', { ...stroke('a'), moment: { demo: '', tick: 1 } }],
  ]
  for (const [what, value] of wrong) {
    test(`refuses ${what}`, () => assert.equal(parseElement(value), null))
  }

  test('cleans text and cuts it between characters', () => {
    assert.equal(parseText('  push\n\tnow ‮evil ', 20), 'push now evil')
    assert.equal(parseText('👩‍🚀👩‍🚀', 1), '👩')
    assert.equal(parseText('x'.repeat(5000), 10), null)
  })

  test('refuses a change with one bad element', () => {
    assert.equal(parseOp({ do: 'put', elements: [stroke('a'), { id: 'b' }] }), null)
    assert.equal(parseOp({ do: 'remove', ids: [] }), null)
    assert.equal(parseOp({ do: 'remove', ids: ['a', 5] }), null)
    assert.deepEqual(parseOp({ do: 'remove', ids: ['a', 'a'] }), { do: 'remove', ids: ['a'] })
  })
})

describe('normals', () => {
  test('keeps the axes exact', () => {
    for (const axis of [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
    ] as [number, number, number][]) {
      const [x, y, z] = unpackNormal(packNormal(...axis))
      assert.ok(Math.hypot(x - axis[0], y - axis[1], z - axis[2]) < 1e-9, `${axis} became ${[x, y, z]}`)
    }
  })

  test('is under three degrees off everywhere', () => {
    let worst = 0
    for (let i = 0; i < 5000; i++) {
      const z = 1 - (2 * (i + 0.5)) / 5000
      const angle = i * 2.399963
      const r = Math.sqrt(1 - z * z)
      const n = [r * Math.cos(angle), r * Math.sin(angle), z] as const
      const [x, y, w] = unpackNormal(packNormal(...n))
      worst = Math.max(worst, Math.acos(Math.min(1, x * n[0] + y * n[1] + w * n[2])))
    }
    assert.ok((worst * 180) / Math.PI < 3, `${(worst * 180) / Math.PI} degrees`)
  })

  test('has an answer for no direction at all', () => {
    assert.deepEqual(unpackNormal(packNormal(0, 0, 0)), [0, 0, 1])
  })
})

describe('changing the board', () => {
  test('nobody draws in the name of another', () => {
    const board = new Board()
    board.apply({ do: 'put', elements: [stroke('a', { by: 'ben' })] }, anna)
    assert.equal(board.elements.get('a')?.by, 'anna')
  })

  test('people change only their own, the host everything, and the author stays', () => {
    const board = new Board()
    board.apply({ do: 'put', elements: [stroke('a')] }, anna)
    assert.equal(board.apply({ do: 'put', elements: [stroke('a', { color: '#000000' })] }, ben), null)
    assert.equal(board.apply({ do: 'remove', ids: ['a'] }, ben), null)
    board.apply({ do: 'put', elements: [stroke('a', { color: '#000000' })] }, host)
    assert.equal(board.elements.get('a')?.color, '#000000')
    assert.equal(board.elements.get('a')?.by, 'anna')
    assert.deepEqual(board.apply({ do: 'remove', ids: ['a', 'missing'] }, host), { do: 'remove', ids: ['a'] })
  })

  test('someone who may not draw changes nothing, also not their own', () => {
    const board = new Board()
    board.apply({ do: 'put', elements: [stroke('a')] }, anna)
    const locked = { ...anna, canDraw: false }
    assert.equal(board.apply({ do: 'put', elements: [stroke('b')] }, locked), null)
    assert.equal(board.apply({ do: 'remove', ids: ['a'] }, locked), null)
    assert.equal(board.apply({ do: 'restore', ids: ['a'] }, locked), null)
  })

  test('brings back what was removed, with its author, to the one who removed it', () => {
    const board = new Board()
    board.apply({ do: 'put', elements: [stroke('a')] }, anna)
    board.apply({ do: 'remove', ids: ['a'] }, host)
    assert.equal(board.apply({ do: 'restore', ids: ['a'] }, anna), null, 'the host erased it')
    const op = board.apply({ do: 'restore', ids: ['a'] }, host)
    assert.equal(op?.do === 'put' && op.elements[0].by, 'anna')
    assert.equal(board.apply({ do: 'restore', ids: ['a'] }, host), null, 'it is there already')
  })

  test('a removed id cannot be used to take over an element', () => {
    const board = new Board()
    board.apply({ do: 'put', elements: [stroke('a')] }, anna)
    board.apply({ do: 'remove', ids: ['a'] }, anna)
    board.apply({ do: 'put', elements: [stroke('a')] }, ben)
    assert.equal(board.elements.get('a')?.by, 'ben')
    assert.equal(board.apply({ do: 'restore', ids: ['a'] }, anna), null, "ben's element stays")
  })

  test('stops at its limits and takes more after a removal', () => {
    const board = new Board()
    const many = Array.from({ length: BOARD_LIMITS.elements + 5 }, (_, i) => stroke(`e${i}`))
    const op = board.apply({ do: 'put', elements: many }, anna)
    assert.equal(op?.do === 'put' && op.elements.length, BOARD_LIMITS.elements)
    assert.equal(board.apply({ do: 'put', elements: [stroke('more')] }, anna), null)
    assert.ok(board.apply({ do: 'put', elements: [stroke('e1', { width: 2 })] }, anna), 'a change needs no room')
    board.apply({ do: 'remove', ids: ['e0'] }, anna)
    assert.ok(board.apply({ do: 'put', elements: [stroke('more')] }, anna))
  })

  test('clearing a full board can be undone, and removed elements do not pile up', () => {
    const board = new Board()
    const big = (id: string) => stroke(id, { points: Array(BOARD_LIMITS.points * 3).fill(1) })
    const ids: string[] = []
    for (let i = 0; board.apply({ do: 'put', elements: [big(`b${i}`)] }, anna); i++) ids.push(`b${i}`)
    assert.ok(ids.length > 100)
    for (let round = 0; round < 3; round++) {
      board.apply({ do: 'remove', ids }, anna)
      assert.equal(board.elements.size, 0)
      const op = board.apply({ do: 'restore', ids }, anna)
      assert.equal(op?.do === 'put' && op.elements.length, ids.length)
    }
    const trash = board as unknown as { trash: Map<string, unknown>; trashWeight: number }
    for (let i = 0; i < 1000; i++) {
      board.apply({ do: 'remove', ids: [i === 0 ? ids[0] : `x${i - 1}`] }, anna)
      board.apply({ do: 'put', elements: [big(`x${i}`)] }, anna)
    }
    assert.ok(trash.trashWeight <= BOARD_LIMITS.numbers)
    assert.ok(trash.trash.size <= BOARD_LIMITS.elements)
  })
})
