//
// ─── THE BOARD ──────────────────────────────────────────────────────────────────
//
// What people draw on the map, and the rules for changing it. The session server runs this file
// too (server/), straight from TypeScript: no imports from the app, no DOM, no three.js, and
// only syntax Node can strip (no enums, no parameter properties).
//
// Every position is in Source map units, whatever scene it was drawn in: the scene's own origin
// differs between a demo and the empty map. Anything that comes from the network, a file or the
// browser's storage goes through parseElement / parseOp, which build a new object field by field.
//

export type Point = [number, number, number]

/** A moment of one demo. `demo` is the demo's key (getDemoBookmarksKey), `tick` a demo tick. */
export type Moment = {
  demo: string
  tick: number
}

/** `line` is a sightline: straight through the air. `arc` is a jump. */
export const STROKE_SHAPES = ['pen', 'arrow', 'line', 'arc', 'circle', 'area'] as const
export type StrokeShape = (typeof STROKE_SHAPES)[number]

/** Index into the widths of the drawing tools: thin, medium, thick. */
export type StrokeWidth = 0 | 1 | 2

export type ElementBase = {
  id: string
  /** Who drew it: a person's id in a session, SOLO_AUTHOR without one. The server sets it. */
  by: string
  /** The map it belongs to, see boardMapOf: other maps' drawings are kept but not shown. */
  map: string
  color: string
  /** Shown only around this moment. Without it the element stays. */
  moment?: Moment
}

/** Everything made of lines. The shape only says which tool made it, its points are final. */
export type StrokeElement = ElementBase & {
  kind: 'stroke'
  shape: StrokeShape
  width: StrokeWidth
  /** x, y, z of every point, one after another. */
  points: number[]
  /**
   * The surface each point lies on, one packed normal per point (packNormal). Without them the
   * stroke hangs in the air and faces whoever looks at it.
   */
  normals?: number[]
  /** Indexes of the points where a further piece starts: a stroke that jumped down a ledge is not joined across it. */
  breaks?: number[]
  /** The tinted ground of a circle or an area: vertices (x, y, z) and the triangles between them. */
  fill?: { vertices: number[]; triangles: number[] }
}

export type TextElement = ElementBase & {
  kind: 'text'
  position: Point
  text: string
}

/** The definitions of @constants/types: a class of a team, or a symbol. */
export type StickerContent =
  | { kind: 'class'; classId: number; team: 'red' | 'blue' }
  | { kind: 'symbol'; symbol: string }

export type StickerElement = ElementBase & {
  kind: 'sticker'
  position: Point
  sticker: StickerContent
}

export type BoardElement = StrokeElement | TextElement | StickerElement

export const SOLO_AUTHOR = 'me'

export const BOARD_LIMITS = {
  /** Elements on one board, and the numbers all of them hold together. */
  elements: 3000,
  numbers: 900_000,
  /** Points of one stroke, and vertices of one fill. */
  points: 1500,
  fillVertices: 600,
  textLength: 140,
  /** Elements in one change, and ids in one removal. */
  opElements: 3000,
  mapLength: 100,
  demoLength: 400,
  coordinate: 65_536,
  tick: 100_000_000,
} as const

const SYMBOLS = new Set(['a', 'b', 'c', 'green-tick', 'red-x'])
const ID = /^[A-Za-z0-9_-]{1,40}$/
const COLOR = /^#[0-9a-f]{6}$/

//
// ─── READING UNTRUSTED VALUES ───────────────────────────────────────────────────
//

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)

export const isColor = (value: unknown): value is string => typeof value === 'string' && COLOR.test(value)

/** Finite, unlike JSON.parse('1e999'), and near a map. */
export const isCoordinate = (value: unknown): value is number =>
  typeof value === 'number' && Math.abs(value) <= BOARD_LIMITS.coordinate

/** One decimal: a twentieth of a unit off at most, and a third of the bytes. */
const round1 = (value: number) => Math.round(value * 10) / 10

export const parsePoint = (value: unknown): Point | null =>
  Array.isArray(value) && value.length === 3 && value.every(isCoordinate)
    ? [round1(value[0]), round1(value[1]), round1(value[2])]
    : null

/**
 * One line of text without the characters that hide, reorder or break it (controls, bidi overrides, line separators).
 * Null when nothing is left.
 */
export const parseText = (value: unknown, maxLength: number): string | null => {
  if (typeof value !== 'string' || value.length > maxLength * 8 + 100) return null
  const clean = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // By code points, so that no emoji is cut in half
  const text = [...clean].slice(0, maxLength).join('').trim()
  return text || null
}

const parseNumbers = (
  value: unknown,
  { min, max, isValid }: { min: number; max: number; isValid: (item: unknown) => boolean }
): number[] | null =>
  Array.isArray(value) && value.length >= min && value.length <= max && value.every(isValid)
    ? (value as number[])
    : null

const isInteger = (from: number, to: number) => (value: unknown) =>
  Number.isInteger(value) && (value as number) >= from && (value as number) <= to

export const parseMoment = (value: unknown): Moment | null => {
  if (!isRecord(value)) return null
  const { demo, tick } = value
  if (typeof demo !== 'string' || !demo || demo.length > BOARD_LIMITS.demoLength) return null
  if (!isInteger(0, BOARD_LIMITS.tick)(tick)) return null
  return { demo, tick: tick as number }
}

const parseStroke = (raw: Record<string, unknown>): Omit<StrokeElement, keyof ElementBase> | null => {
  const shape = STROKE_SHAPES.find(name => name === raw.shape)
  if (!shape || !isInteger(0, 2)(raw.width)) return null

  const points = parseNumbers(raw.points, {
    min: 3,
    max: BOARD_LIMITS.points * 3,
    isValid: isCoordinate,
  })
  if (!points || points.length % 3 !== 0) return null
  const count = points.length / 3

  const stroke: Omit<StrokeElement, keyof ElementBase> = {
    kind: 'stroke',
    shape,
    width: raw.width as StrokeWidth,
    points: points.map(round1),
  }

  if (raw.normals !== undefined) {
    const normals = parseNumbers(raw.normals, {
      min: count,
      max: count,
      isValid: isInteger(0, PACKED_NORMALS - 1),
    })
    if (!normals) return null
    stroke.normals = [...normals]
  }

  if (raw.breaks !== undefined) {
    const breaks = parseNumbers(raw.breaks, { min: 0, max: count, isValid: isInteger(1, count - 1) })
    if (!breaks || breaks.some((at, i) => i > 0 && at <= breaks[i - 1])) return null
    if (breaks.length > 0) stroke.breaks = [...breaks]
  }

  if (raw.fill !== undefined) {
    if (!isRecord(raw.fill)) return null
    const vertices = parseNumbers(raw.fill.vertices, {
      min: 9,
      max: BOARD_LIMITS.fillVertices * 3,
      isValid: isCoordinate,
    })
    if (!vertices || vertices.length % 3 !== 0) return null
    const triangles = parseNumbers(raw.fill.triangles, {
      min: 3,
      max: BOARD_LIMITS.fillVertices * 6,
      isValid: isInteger(0, vertices.length / 3 - 1),
    })
    if (!triangles || triangles.length % 3 !== 0) return null
    stroke.fill = { vertices: vertices.map(round1), triangles: [...triangles] }
  }

  return stroke
}

const parseSticker = (value: unknown): StickerContent | null => {
  if (!isRecord(value)) return null
  if (value.kind === 'class') {
    const { classId, team } = value
    if (!isInteger(1, 9)(classId) || (team !== 'red' && team !== 'blue')) return null
    return { kind: 'class', classId: classId as number, team }
  }
  if (value.kind === 'symbol' && typeof value.symbol === 'string' && SYMBOLS.has(value.symbol)) {
    return { kind: 'symbol', symbol: value.symbol }
  }
  return null
}

/** An element from outside as a new, valid one, or null. Unknown fields are left behind. */
export const parseElement = (value: unknown): BoardElement | null => {
  if (!isRecord(value)) return null
  const { id, by, map, color } = value
  if (!isId(id) || !isId(by) || !isColor(color)) return null
  if (typeof map !== 'string' || !map || map.length > BOARD_LIMITS.mapLength) return null

  const base: ElementBase = { id, by, map, color }
  if (value.moment !== undefined) {
    const moment = parseMoment(value.moment)
    if (!moment) return null
    base.moment = moment
  }

  if (value.kind === 'stroke') {
    const stroke = parseStroke(value)
    return stroke && { ...base, ...stroke }
  }

  const position = parsePoint(value.position)
  if (!position) return null

  if (value.kind === 'text') {
    const text = parseText(value.text, BOARD_LIMITS.textLength)
    return text ? { ...base, kind: 'text', position, text } : null
  }
  if (value.kind === 'sticker') {
    const sticker = parseSticker(value.sticker)
    return sticker && { ...base, kind: 'sticker', position, sticker }
  }
  return null
}

//
// ─── SURFACE NORMALS ────────────────────────────────────────────────────────────
//

// A unit vector as one whole number: octahedral mapping, 101 x 101 steps, about two degrees off at worst. The number of
// steps is odd, so straight up, down and along each axis come out exact.
const STEPS = 101
const PACKED_NORMALS = STEPS * STEPS

const signOf = (value: number) => (value < 0 ? -1 : 1)

export const packNormal = (x: number, y: number, z: number): number => {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z)
  if (!(sum > 0)) return packNormal(0, 0, 1)
  let u = x / sum
  let v = y / sum
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * signOf(u), (1 - Math.abs(u)) * signOf(v)]
  const step = (value: number) => Math.round(((value + 1) / 2) * (STEPS - 1))
  return step(u) * STEPS + step(v)
}

export const unpackNormal = (packed: number): Point => {
  let u = (Math.floor(packed / STEPS) / (STEPS - 1)) * 2 - 1
  let v = ((packed % STEPS) / (STEPS - 1)) * 2 - 1
  const z = 1 - Math.abs(u) - Math.abs(v)
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * signOf(u), (1 - Math.abs(u)) * signOf(v)]
  const length = Math.hypot(u, v, z) || 1
  return [u / length, v / length, z / length]
}

//
// ─── CHANGES ────────────────────────────────────────────────────────────────────
//

export type BoardOp =
  /** New elements, or newer versions of ones that are there. */
  | { do: 'put'; elements: BoardElement[] }
  | { do: 'remove'; ids: string[] }
  /** Brings removed elements back as they were: undoing an erase, or redoing what was undone. */
  | { do: 'restore'; ids: string[] }

/** Who asks for a change, and what they may do. */
export type BoardActor = {
  id: string
  /** The host may change anything, others only their own. */
  isHost: boolean
  canDraw: boolean
}

export const parseOp = (value: unknown): BoardOp | null => {
  if (!isRecord(value)) return null

  if (value.do === 'put') {
    if (!Array.isArray(value.elements) || value.elements.length > BOARD_LIMITS.opElements) return null
    const elements = value.elements.map(parseElement)
    if (elements.length === 0 || elements.includes(null)) return null
    return { do: 'put', elements: elements as BoardElement[] }
  }

  if (value.do === 'remove' || value.do === 'restore') {
    const { ids } = value
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > BOARD_LIMITS.opElements) return null
    if (!ids.every(isId)) return null
    return { do: value.do, ids: [...new Set(ids)] }
  }

  return null
}

/** Numbers an element holds: what it costs to keep and to draw. */
export const weightOf = (element: BoardElement): number => {
  if (element.kind !== 'stroke') return 16
  const { points, normals, fill } = element
  return 16 + points.length + (normals?.length ?? 0) + (fill ? fill.vertices.length + fill.triangles.length : 0)
}

export class Board {
  elements = new Map<string, BoardElement>()
  /** Removed elements, oldest first, and who removed each. */
  private trash = new Map<string, { element: BoardElement; removedBy: string }>()
  private trashWeight = 0
  private weight = 0

  constructor(elements: Iterable<BoardElement> = []) {
    for (const element of elements) this.set(element)
  }

  /**
   * Applies what `actor` may do of `op` and returns that part, or null when nothing changed. The answer is what
   * everyone else has to apply, with `applyAccepted`.
   */
  apply(op: BoardOp, actor: BoardActor): BoardOp | null {
    if (!actor.canDraw && !actor.isHost) return null
    const mayChange = (element: BoardElement) => actor.isHost || element.by === actor.id

    if (op.do === 'put') {
      const elements: BoardElement[] = []
      for (const element of op.elements) {
        const current = this.elements.get(element.id)
        if (current && !mayChange(current)) continue
        // Nobody draws in someone else's name, and a change keeps the author. The same object where nothing changes:
        // whoever shows the board goes by that.
        const by = current?.by ?? actor.id
        const next = element.by === by ? element : { ...element, by }
        if (!this.hasRoomFor(next, current)) continue
        this.takeFromTrash(next.id)
        this.set(next)
        elements.push(next)
      }
      return elements.length > 0 ? { do: 'put', elements } : null
    }

    if (op.do === 'remove') {
      const ids = op.ids.filter(id => {
        const element = this.elements.get(id)
        return element && mayChange(element)
      })
      ids.forEach(id => this.remove(id, actor.id))
      return ids.length > 0 ? { do: 'remove', ids } : null
    }

    // The others may never have had it, so they get the element itself
    const elements: BoardElement[] = []
    for (const id of op.ids) {
      const removed = this.trash.get(id)
      if (!removed || (!actor.isHost && removed.removedBy !== actor.id)) continue
      if (!this.hasRoomFor(removed.element)) continue
      this.takeFromTrash(id)
      this.set(removed.element)
      elements.push(removed.element)
    }
    return elements.length > 0 ? { do: 'put', elements } : null
  }

  /** Applies a change by `by` that the server has already checked. */
  applyAccepted(op: BoardOp, by: string) {
    if (op.do === 'put') {
      for (const element of op.elements) {
        this.takeFromTrash(element.id)
        this.set(element)
      }
    }
    if (op.do === 'remove') op.ids.forEach(id => this.remove(id, by))
  }

  /** What it holds, in the numbers of weightOf. */
  get size() {
    return this.weight
  }

  /** A copy that can be changed on its own. The elements are shared: nothing ever changes one in place. */
  clone(): Board {
    const copy = new Board()
    copy.elements = new Map(this.elements)
    copy.trash = new Map(this.trash)
    copy.weight = this.weight
    copy.trashWeight = this.trashWeight
    return copy
  }

  private hasRoomFor(element: BoardElement, current?: BoardElement) {
    const weight = this.weight + weightOf(element) - (current ? weightOf(current) : 0)
    const count = this.elements.size + (current ? 0 : 1)
    return count <= BOARD_LIMITS.elements && weight <= BOARD_LIMITS.numbers
  }

  private set(element: BoardElement) {
    const current = this.elements.get(element.id)
    this.weight += weightOf(element) - (current ? weightOf(current) : 0)
    this.elements.set(element.id, element)
  }

  private remove(id: string, removedBy: string) {
    const element = this.elements.get(id)
    if (!element) return
    this.elements.delete(id)
    this.weight -= weightOf(element)
    this.trash.set(id, { element, removedBy })
    this.trashWeight += weightOf(element)
    // As much as a whole board, so that clearing a full one can be undone. The oldest go first.
    for (const oldest of this.trash.keys()) {
      if (this.trash.size <= BOARD_LIMITS.elements && this.trashWeight <= BOARD_LIMITS.numbers) break
      this.takeFromTrash(oldest)
    }
  }

  private takeFromTrash(id: string) {
    const removed = this.trash.get(id)
    if (!removed) return
    this.trash.delete(id)
    this.trashWeight -= weightOf(removed.element)
  }
}
