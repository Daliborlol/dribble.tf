import type { BoardElement, Moment } from '@live/shared/board'
import { getDurationFromTicks } from '@utils/parser'
import { useInstance } from '@zus/store'

import { canChange, changeBoard } from '../edit'
import { currentMoment, toPlaybackTick } from '../scene'
import { useBoard } from '../store'
import { tell } from './notes'

//
// ─── PINNING ────────────────────────────────────────────────────────────────────
//
// A drawing belongs to the tick that was on screen when it was begun, also when it is pinned later.
//

/** For so long after drawing the key pins that drawing and does not change what comes next. */
const RECENT_MS = 5000
const MAX_REMEMBERED = 500

/** When one's own drawings of this page were begun. */
const begunAt = new Map<string, Moment>()
/** What was drawn last; a trace is several drawings. */
let last: { ids: string[]; at: number; isPinnedByKey: boolean } | null = null

export const rememberDrawing = (ids: string[], moment: Moment | null) => {
  last = { ids, at: performance.now(), isPinnedByKey: false }
  if (!moment) return
  for (const id of ids) begunAt.set(id, moment)
  for (const id of begunAt.keys()) {
    if (begunAt.size <= MAX_REMEMBERED) break
    begunAt.delete(id)
  }
}

const pin = (elements: BoardElement[]) => {
  const now = currentMoment()
  const pinned = elements.flatMap(element => {
    const moment = begunAt.get(element.id) ?? now
    return moment ? [{ ...element, moment }] : []
  })
  if (pinned.length === 0) return tell('There is no demo to pin it to')
  if (!changeBoard({ do: 'put', elements: pinned })) return
  const demo = useInstance.getState().parsedDemo
  const [{ moment }] = pinned
  tell(demo ? `Shown around ${getDurationFromTicks(toPlaybackTick(demo, moment.tick)).formatted}` : 'Pinned')
}

const unpin = (elements: BoardElement[]) => {
  const loose = elements.map(({ moment: _, ...element }) => element as BoardElement)
  if (changeBoard({ do: 'put', elements: loose })) tell('Shown all the time')
}

export const togglePin = () => {
  const { elements, selectedId, isPinning } = useBoard.getState()
  const selected = selectedId ? elements.get(selectedId) : undefined
  if (selected) {
    if (canChange(selected)) selected.moment ? unpin([selected]) : pin([selected])
    return
  }

  if (last && performance.now() - last.at < RECENT_MS) {
    const drawn = last.ids.flatMap(id => elements.get(id) ?? [])
    const isPinned = drawn.some(({ moment }) => moment)
    // One that was pinned from the start says that pinning is on, and that is what the key turns off then
    if (drawn.length > 0 && (!isPinned || last.isPinnedByKey)) {
      isPinned ? unpin(drawn) : pin(drawn)
      last = { ...last, isPinnedByKey: !isPinned }
      return
    }
  }

  if (!isPinning && !currentMoment()) return tell('There is no demo to pin to')
  useBoard.setState({ isPinning: !isPinning })
  tell(isPinning ? 'Drawings stay' : 'Drawings show only around their moment')
}
