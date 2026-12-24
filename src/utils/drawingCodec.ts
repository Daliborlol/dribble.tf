import {
  BOARD_LIMITS,
  isRecord,
  SOLO_AUTHOR,
  STROKE_SHAPES,
  type StrokeElement,
  type TextElement,
} from '../live/shared/board.ts'

//
// ─── DRAWINGS IN A LINK ─────────────────────────────────────────────────────────
//
// Short enough for a link: points in whole units as the step from the one before, and normals as
// runs, because a stroke mostly lies on one floor. What is read back is still untrusted and has to
// go through parseElement; decoding only makes sure that a few bytes cannot turn into a huge array.
//

type Drawing = StrokeElement | TextElement

export type DrawingWire =
  | {
      /** Index into STROKE_SHAPES. */
      s: number
      w: number
      /** Without the #. */
      c: string
      p: number[]
      /** Normals: how many points, then their normal, and so on. */
      n?: number[]
      b?: number[]
      /** Vertices and triangles of the fill. */
      f?: [number[], number[]]
    }
  | { t: string; c: string; p: number[] }

const COORDINATES = 3

/** Whole numbers, each as the difference to the one `stride` before it. */
const toSteps = (values: number[], stride: number): number[] => {
  const whole = values.map(Math.round)
  return whole.map((value, i) => (i < stride ? value : value - whole[i - stride]))
}

const fromSteps = (steps: unknown, stride: number): unknown => {
  if (!Array.isArray(steps)) return undefined
  const values: number[] = []
  for (const [i, step] of steps.entries()) {
    if (typeof step !== 'number') return undefined
    values.push(i < stride ? step : step + values[i - stride])
  }
  return values
}

const toRuns = (values: number[]): number[] => {
  const runs: number[] = []
  for (const value of values) {
    if (runs.length > 0 && runs[runs.length - 1] === value) runs[runs.length - 2]++
    else runs.push(1, value)
  }
  return runs
}

const fromRuns = (runs: unknown): unknown => {
  if (!Array.isArray(runs)) return undefined
  const values: unknown[] = []
  for (let i = 0; i < runs.length; i += 2) {
    const count = runs[i]
    if (!Number.isInteger(count) || count < 1 || values.length + count > BOARD_LIMITS.points) return undefined
    for (let n = 0; n < count; n++) values.push(runs[i + 1])
  }
  return values
}

export const encodeDrawings = (drawings: Drawing[]): DrawingWire[] =>
  drawings.map(drawing => {
    const c = drawing.color.slice(1)
    if (drawing.kind === 'text') return { t: drawing.text, c, p: drawing.position.map(Math.round) }

    const { shape, width, points, normals, breaks, fill } = drawing
    return {
      s: STROKE_SHAPES.indexOf(shape),
      w: width,
      c,
      p: toSteps(points, COORDINATES),
      ...(normals ? { n: toRuns(normals) } : {}),
      ...(breaks ? { b: breaks } : {}),
      ...(fill ? { f: [toSteps(fill.vertices, COORDINATES), toSteps(fill.triangles, COORDINATES)] } : {}),
    }
  })

/** For parseElement. The id, author and map are placeholders: loading the setup sets them. */
export const decodeDrawings = (wire: unknown): unknown[] => {
  if (!Array.isArray(wire)) return []
  return wire.slice(0, BOARD_LIMITS.elements).map(item => {
    if (!isRecord(item)) return null
    const base = { id: 'shared', by: SOLO_AUTHOR, map: 'shared', color: `#${item.c}` }
    if (item.t !== undefined) return { ...base, kind: 'text', text: item.t, position: item.p }
    return {
      ...base,
      kind: 'stroke',
      shape: STROKE_SHAPES[item.s as number],
      width: item.w,
      points: fromSteps(item.p, COORDINATES),
      ...(item.n !== undefined ? { normals: fromRuns(item.n) ?? null } : {}),
      ...(item.b !== undefined ? { breaks: item.b } : {}),
      ...(item.f !== undefined ? { fill: decodeFill(item.f) } : {}),
    }
  })
}

const decodeFill = (fill: unknown) =>
  Array.isArray(fill) && {
    vertices: fromSteps(fill[0], COORDINATES),
    triangles: fromSteps(fill[1], COORDINATES),
  }
