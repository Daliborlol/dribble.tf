import type { BoardElement, Moment, StrokeElement, StrokeShape } from '@live/shared/board'
import { getState } from '@zus/store'

import { raiseCutOver } from '../cut'
import { drafts, outbox, type Draft } from '../drafts'
import { createElementId, ownAuthor, putElement } from '../edit'
import { currentBoardMap, currentMoment } from '../scene'
import { getCut, useBoard } from '../store'
import { INK_LIFT, type StrokeGeometry } from '../stroke/path'
import { tell } from './notes'
import { rememberDrawing } from './recent'

//
// ─── FROM A DRAFT TO A DRAWING ──────────────────────────────────────────────────
//

/** What every new drawing has from the press on: later changes of colour or time are for the next one. */
export type Begun = {
  id: string
  map: string
  color: string
  /** The moment at the press. Null without a demo. */
  moment: Moment | null
  isPinned: boolean
}

export const begin = (): Begun => {
  const { color, isPinning } = useBoard.getState()
  return { id: createElementId(), map: currentBoardMap(), color, moment: currentMoment(), isPinned: isPinning }
}

const keep = ({ id, map, color, moment, isPinned }: Begun, content: Partial<BoardElement>) => {
  const element = {
    id,
    by: ownAuthor(),
    map,
    color,
    ...(isPinned && moment ? { moment } : {}),
    ...content,
  } as BoardElement
  if (putElement(element)) rememberDrawing([id], moment)
  else tell(useBoard.getState().blocked ?? 'There is no room for more drawings')
}

export const keepText = (begun: Begun, content: { position: [number, number, number]; text: string }) =>
  keep(begun, { kind: 'text', ...content })

/** A stroke in progress, which the drawing layer shows and the others of a session see growing. */
export class DraftStroke {
  private readonly begun = begin()
  private readonly draft: Draft
  private readonly isShared: boolean

  /** With `changed` it shows another form of a drawing that is there, only on this screen. */
  constructor(shape: StrokeShape, changed?: StrokeElement) {
    const { id, map } = this.begun
    const { width, color } = changed ?? useBoard.getState()
    this.isShared = !changed
    this.draft = { id, shape, color, width, map, points: [], normals: [], breaks: [], version: 0, at: 0 }
  }

  show({ points, normals = [], breaks = [] }: StrokeGeometry) {
    const { draft } = this
    // The same object all the time: the session sends what is in it when its turn comes
    Object.assign(draft, { points, normals, breaks, version: draft.version + 1, at: performance.now() })
    drafts.set(draft.id, draft)
    if (this.isShared) outbox.draft?.(draft)
  }

  drop() {
    if (drafts.delete(this.draft.id)) outbox.draftEnd?.(this.draft.id)
  }

  /** Puts it on the board, in the place of the draft. */
  keep({ points, normals, breaks, fill }: StrokeGeometry) {
    const { shape, width } = this.draft
    const stroke: Pick<StrokeElement, 'kind' | 'shape' | 'width' | 'points' | 'normals' | 'breaks' | 'fill'> = {
      kind: 'stroke',
      shape,
      width,
      points,
      ...(normals ? { normals } : {}),
      ...(breaks?.length ? { breaks } : {}),
      ...(fill ? { fill } : {}),
    }
    keep(this.begun, stroke)
    this.drop()
  }
}

/** While the pen is inside the hole in the map, the ink must not end up behind what is left of it. */
export const keepCutOver = ({ points }: Pick<StrokeGeometry, 'points'>) => {
  const cut = getCut()
  // The hole of someone who is followed is theirs
  if (!cut || useBoard.getState().followedCut !== undefined || points.length < 3) return
  const { min } = getState().scene.bounds
  const [x, y, z] = points.slice(-3)
  // On the level of the roof that is gone, as when it was opened in the middle of the stroke: that must not bring it back
  if (z > cut.z) return
  // The ink lies a little over the floor, which must not lift a cut that was just made for this floor
  raiseCutOver({ x: x - min.x, y: y - min.y, z: z - min.z - 2 * INK_LIFT })
}
