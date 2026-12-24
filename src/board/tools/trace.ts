import type { Moment, StrokeElement, StrokeWidth } from '@live/shared/board'
import { useInstance } from '@zus/store'

import { changeBoard, createElementId, ownAuthor, replaceElements } from '../edit'
import { boardMap, traceOf } from '../pick'
import { currentBoardMap, currentMoment } from '../scene'
import { useBoard } from '../store'
import { buildTrace } from '../stroke/trace'
import { tell } from './notes'
import { rememberDrawing } from './recent'

//
// ─── TRACING A PLAYER ───────────────────────────────────────────────────────────
//

type Seconds = 5 | 10 | 20

let seconds: Seconds = 10

/** The trace on screen that the buttons of the drawing bar change. */
let last: {
  ids: string[]
  entityId: number
  toTick: number
  /** When it was drawn. */
  moment: Moment
  look: { map: string; color: string; width: StrokeWidth; moment?: Moment }
} | null = null

const strokesOf = (
  entityId: number,
  look: NonNullable<typeof last>['look'],
  endTick?: number
): { elements: StrokeElement[]; toTick: number } | null => {
  const demo = useInstance.getState().parsedDemo
  const trace = traceOf(entityId, seconds)
  if (!demo || !trace) return null
  const toTick = endTick ?? trace.toTick
  const fromTick = Math.max(0, toTick - Math.round(seconds / demo.intervalPerTick))
  const elements = buildTrace(boardMap, trace.source, fromTick, toTick).map(
    ({ shape, points, normals, breaks }): StrokeElement => ({
      kind: 'stroke',
      id: createElementId(),
      by: ownAuthor(),
      ...look,
      shape,
      points,
      ...(normals ? { normals } : {}),
      ...(breaks ? { breaks } : {}),
    })
  )
  return { elements, toTick }
}

/** Draws the way a player took up to the moment on screen. */
export const tracePlayer = (entityId: number) => {
  const { color, width, isPinning } = useBoard.getState()
  const moment = currentMoment()
  if (!moment) return
  const look = { map: currentBoardMap(), color, width, ...(isPinning ? { moment } : {}) }
  const trace = strokesOf(entityId, look)
  if (!trace?.elements.length) return tell(`This player has not moved in the last ${seconds} s`)
  if (!changeBoard({ do: 'put', elements: trace.elements })) return tell('There is no room for more drawings')
  const ids = trace.elements.map(({ id }) => id)
  last = { ids, entityId, toTick: trace.toTick, moment, look }
  rememberDrawing(ids, moment)
  useBoard.setState({ traceSeconds: seconds })
}

export const setTraceSeconds = (next: Seconds) => {
  seconds = next
  const drawn = last
  if (!drawn || drawn.moment.demo !== currentMoment()?.demo) return
  const { elements } = useBoard.getState()
  const old = drawn.ids.flatMap(id => elements.get(id) ?? []).filter(({ kind }) => kind === 'stroke')
  if (old.length === 0) return
  // As it is now: it may have been recoloured or pinned since
  const { color, width, moment } = old[0] as StrokeElement
  const look = { map: drawn.look.map, color, width, ...(moment ? { moment } : {}) }
  const trace = strokesOf(drawn.entityId, look, drawn.toTick)
  if (!trace?.elements.length) return
  replaceElements(
    old.map(({ id }) => id),
    trace.elements
  )
  const ids = trace.elements.map(({ id }) => id)
  last = { ...drawn, ids, look }
  rememberDrawing(ids, drawn.moment)
  useBoard.setState({ traceSeconds: seconds })
}

/** Call it when the board has changed: the buttons go when the trace does. */
export const checkTrace = () => {
  const { elements } = useBoard.getState()
  if (last && !last.ids.some(id => elements.has(id))) endTrace()
}

/** Something else is drawn now: the buttons are no longer about the trace. */
export const endTrace = () => {
  last = null
  if (useBoard.getState().traceSeconds !== undefined) useBoard.setState({ traceSeconds: undefined })
}
