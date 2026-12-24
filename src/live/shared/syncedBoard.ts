import { Board, type BoardActor, type BoardElement, type BoardOp } from './board.ts'

//
// ─── THE BOARD IN THE BROWSER ───────────────────────────────────────────────────
//
// What this browser draws shows at once and counts once the server has said so. `base` is what
// the server has confirmed; the view is that plus one's own changes that are still on the way.
// Whatever the server refuses is simply missing from its answer and so leaves the view again.
//
// Without a session there is no server to wait for, and every change goes straight into the base.
//

type Pending = { n: number; op: BoardOp }

export class SyncedBoard {
  private base = new Board()
  private view = this.base
  private pending: Pending[] = []
  private actor: BoardActor

  constructor(actor: BoardActor) {
    this.actor = actor
  }

  /** What to show: the same map as long as nothing changes. */
  get elements(): ReadonlyMap<string, BoardElement> {
    return this.view.elements
  }

  get unconfirmed(): readonly Pending[] {
    return this.pending
  }

  setActor(actor: BoardActor) {
    this.actor = actor
    this.rebuild()
  }

  /** A change without a session. False when it changed nothing. */
  change(op: BoardOp): boolean {
    return this.base.apply(op, this.actor) !== null
  }

  /** A change in a session, sent as number `n`. False when it would change nothing, as far as this browser knows. */
  propose(n: number, op: BoardOp): boolean {
    if (this.view === this.base) this.view = this.base.clone()
    this.pending.push({ n, op })
    return this.view.apply(op, this.actor) !== null
  }

  /** A change the server tells of. `n` when it is the answer to one's own; `op` is null when nothing of it was allowed. */
  confirm(op: BoardOp | null, by: string, n?: number) {
    if (n !== undefined) this.pending = this.pending.filter(change => change.n > n)
    if (op) this.base.applyAccepted(op, by)
    this.rebuild()
  }

  /**
   * The whole board from the server, after joining or coming back. The changes it has not seen yet stay and are returned:
   * they have to be sent again.
   */
  reset(elements: Iterable<BoardElement>, seen: number): readonly Pending[] {
    this.base = new Board(elements)
    this.pending = this.pending.filter(({ n }) => n > seen)
    this.rebuild()
    return this.pending
  }

  private rebuild() {
    this.view = this.base
    if (this.pending.length === 0) return
    this.view = this.base.clone()
    this.pending.forEach(({ op }) => this.view.apply(op, this.actor))
  }
}

//
// ─── UNDO ───────────────────────────────────────────────────────────────────────
//

/** One step of one's own: elements as they were before and after it, by id. Null where there was none. */
export type BoardStep = { before: Map<string, BoardElement | null>; after: Map<string, BoardElement | null> }

/** The step that `op` is on this board, to undo it later. Null when it would change nothing. */
export const stepOf = (
  op: BoardOp,
  elements: ReadonlyMap<string, BoardElement>,
  actor: BoardActor
): BoardStep | null => {
  const step: BoardStep = { before: new Map(), after: new Map() }
  if (op.do === 'put') {
    for (const element of op.elements) {
      const current = elements.get(element.id) ?? null
      if (current && !actor.isHost && current.by !== actor.id) continue
      step.before.set(element.id, current)
      step.after.set(element.id, { ...element, by: current?.by ?? actor.id })
    }
  }
  if (op.do === 'remove') {
    for (const id of op.ids) {
      const current = elements.get(id)
      if (!current || (!actor.isHost && current.by !== actor.id)) continue
      step.before.set(id, current)
      step.after.set(id, null)
    }
  }
  return step.before.size > 0 ? step : null
}

/**
 * The changes that take the board from `from` to `to`, the two sides of a step. What has changed since, by someone else
 * or by a later step that is gone, is left alone: an element the host erased does not come back with the undo of its
 * colour.
 */
export const opsBetween = (
  from: BoardStep['before'],
  to: BoardStep['before'],
  elements: ReadonlyMap<string, BoardElement>,
  actor: BoardActor
): BoardOp[] => {
  const put: BoardElement[] = []
  const restore: string[] = []
  const remove: string[] = []
  for (const [id, target] of to) {
    const isThere = elements.has(id)
    const wasThere = !!from.get(id)
    if (isThere !== wasThere) continue
    if (!target) remove.push(id)
    // Someone else's element comes back through the server, which knows whose it is
    else if (!isThere && target.by !== actor.id) restore.push(id)
    else put.push(target)
  }
  return [
    ...(remove.length > 0 ? [{ do: 'remove' as const, ids: remove }] : []),
    ...(restore.length > 0 ? [{ do: 'restore' as const, ids: restore }] : []),
    ...(put.length > 0 ? [{ do: 'put' as const, elements: put }] : []),
  ]
}
