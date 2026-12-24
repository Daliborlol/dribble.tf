import { drafts, outbox, type Draft } from '@board/drafts'

import type { Point } from './shared/board'
import { LIVE_LIMITS, type Draft as DraftPart } from './shared/protocol'

//
// ─── STROKES IN PROGRESS ────────────────────────────────────────────────────────
//
// The others see a stroke grow. Only what has changed since the last message goes out, which is
// mostly the end of it. What gets lost does not matter: the finished drawing comes on its own.
//

const SEND_MS = 50
/** Strokes one person can have in progress. More is no drawing. */
const MAX_PER_PERSON = 4

type Sent = { points: number[]; at: number; timer?: ReturnType<typeof setTimeout> }

const sent = new Map<string, Sent>()

/** The first point that differs from what the others have. */
const firstChange = (before: number[], after: number[]) => {
  const length = Math.min(before.length, after.length)
  let i = 0
  while (i < length && before[i] === after[i]) i++
  return Math.floor(i / 3)
}

export const startDraftSync = (send: {
  draft: (part: DraftPart) => void
  draftEnd: (id: string) => void
  ping: (position: Point, map: string) => void
}) => {
  const flush = (draft: Draft) => {
    const state = sent.get(draft.id)
    if (!state) return
    state.timer = undefined
    state.at = performance.now()
    const { id, shape, color, width, map, points, normals, breaks } = draft
    const count = points.length / 3
    // One point more than changed, so that a shorter stroke is cut off as well
    let start = Math.min(firstChange(state.points, points), Math.max(0, count - 1))
    while (start < count) {
      const end = Math.min(count, start + LIVE_LIMITS.draftPoints)
      send.draft({
        id,
        shape,
        color,
        width,
        map,
        from: start,
        points: points.slice(start * 3, end * 3).map(value => Math.round(value * 10) / 10),
        ...(normals.length === count ? { normals: normals.slice(start, end) } : {}),
        ...(breaks.length > 0 ? { breaks: [...breaks] } : {}),
      })
      start = end
    }
    state.points = points.slice()
  }

  outbox.draft = draft => {
    let state = sent.get(draft.id)
    if (!state) sent.set(draft.id, (state = { points: [], at: -Infinity }))
    if (state.timer) return
    const wait = SEND_MS - (performance.now() - state.at)
    if (wait <= 0) flush(draft)
    else state.timer = setTimeout(() => flush(draft), wait)
  }
  outbox.draftEnd = id => {
    clearTimeout(sent.get(id)?.timer)
    if (sent.delete(id)) send.draftEnd(id)
  }
  outbox.ping = send.ping
}

export const stopDraftSync = () => {
  outbox.draft = undefined
  outbox.draftEnd = undefined
  outbox.ping = undefined
  sent.forEach(({ timer }) => clearTimeout(timer))
  sent.clear()
  for (const [id, { by }] of drafts) if (by !== undefined) drafts.delete(id)
}

/** A part of someone else's stroke. */
export const receiveDraft = (by: string, part: DraftPart) => {
  const known = drafts.get(part.id)
  if (known && known.by !== by) return
  if (!known) {
    // Joined in the middle of it: the rest makes no sense without its beginning
    if (part.from > 0) return
    const others = [...drafts.values()].filter(draft => draft.by === by)
    if (others.length >= MAX_PER_PERSON) drafts.delete(others[0].id)
  }
  const { id, shape, color, width, map, from, points, normals, breaks } = part
  const before = known ?? { points: [], normals: [], version: 0 }
  if (from * 3 > before.points.length) return
  const next: Draft = {
    id,
    by,
    shape,
    color,
    width,
    map,
    points: [...before.points.slice(0, from * 3), ...points],
    // Either all points have one or none has
    normals: normals ? [...before.normals.slice(0, from), ...normals] : [],
    breaks: breaks ?? [],
    version: before.version + 1,
    at: performance.now(),
  }
  if (next.normals.length * 3 !== next.points.length) next.normals = []
  drafts.set(id, next)
}

export const receiveDraftEnd = (by: string, id: string) => {
  if (drafts.get(id)?.by === by) drafts.delete(id)
}

/** Someone has left in the middle of a stroke. */
export const dropDraftsOf = (by: string) => {
  for (const [id, draft] of drafts) if (draft.by === by) drafts.delete(id)
}
