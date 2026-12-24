import { BOARD_LIMITS, SOLO_AUTHOR, type BoardActor, type BoardElement, type BoardOp } from '@live/shared/board'
import { opsBetween, stepOf, SyncedBoard, type BoardStep } from '@live/shared/syncedBoard'

import { currentBoardMap } from './scene'
import { useBoard } from './store'

//
// ─── CHANGING THE BOARD ─────────────────────────────────────────────────────────
//
// Every change to the drawings goes through here: the tools, the stickers, undo, a loaded board
// and, in a session, what the server says. Undo takes back one's own steps only.
//

/** What a session does with changes. Set by src/live while one is running. */
export type BoardLink = {
  actor: BoardActor
  /** Sends a change and returns its number. */
  send: (op: BoardOp) => number
}

const SOLO: BoardActor = { id: SOLO_AUTHOR, isHost: true, canDraw: true }
const MAX_STEPS = 200
/** A change is one message, and the server takes 512 KB. A loaded board, or an undone clear, goes in parts. */
const BYTES_PER_OP = 200_000

let board = new SyncedBoard(SOLO)
/** One's own drawings from before the session, for afterwards. */
let soloBoard: SyncedBoard | null = null
let link: BoardLink | null = null

let undoSteps: BoardStep[] = []
let redoSteps: BoardStep[] = []

const actor = () => link?.actor ?? SOLO
const mayDraw = () => actor().canDraw || actor().isHost

/** The id of the author in one's own drawings. */
export const ownAuthor = () => actor().id

export const canChange = (element: BoardElement) => {
  const { id, isHost, canDraw } = actor()
  return isHost || (canDraw && element.by === id)
}

const show = () => {
  const { selectedId } = useBoard.getState()
  useBoard.setState({
    // A copy: the board goes on changing its own
    elements: new Map(board.elements),
    canUndo: mayDraw() && undoSteps.length > 0,
    canRedo: mayDraw() && redoSteps.length > 0,
    ...(selectedId && !board.elements.has(selectedId) ? { selectedId: undefined } : {}),
  })
}

const run = (op: BoardOp) => {
  const parts =
    op.do === 'put' ? splitElements(op.elements).map((elements): BoardOp => ({ do: 'put', elements })) : [op]
  for (const part of parts) {
    if (link) board.propose(link.send(part), part)
    else board.change(part)
  }
}

/** Ids are made here and not by the server, so that a drawing keeps its own from the first moment. */
export const createElementId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return [...bytes].map(byte => (byte % 36).toString(36)).join('')
}

/** Makes a change and remembers how to undo it. False when it changes nothing or is not allowed. */
export const changeBoard = (op: BoardOp): boolean => {
  if (!mayDraw()) return false
  const step = stepOf(op, board.elements, actor())
  if (!step) return false
  run(op)
  undoSteps = [...undoSteps.slice(1 - MAX_STEPS), step]
  redoSteps = []
  show()
  return true
}

export const putElement = (element: BoardElement) => changeBoard({ do: 'put', elements: [element] })
export const removeElements = (ids: string[]) => ids.length > 0 && changeBoard({ do: 'remove', ids })

/** A step whose elements have all changed since does nothing: then the one before it is meant. */
const move = (from: BoardStep[], to: BoardStep[], isUndo: boolean) => {
  if (!mayDraw()) return
  while (from.length > 0) {
    const step = from.pop()!
    const ops = isUndo
      ? opsBetween(step.after, step.before, board.elements, actor())
      : opsBetween(step.before, step.after, board.elements, actor())
    if (ops.length === 0) continue
    ops.forEach(run)
    to.push(step)
    break
  }
  show()
}

export const undoBoard = () => move(undoSteps, redoSteps, true)
export const redoBoard = () => move(redoSteps, undoSteps, false)

const idsOnThisMap = (matches: (element: BoardElement) => boolean) => {
  const map = currentBoardMap()
  return [...board.elements.values()].filter(element => element.map === map && matches(element)).map(({ id }) => id)
}

/** Clears one's own drawings on this map. */
export const clearOwn = () => removeElements(idsOnThisMap(({ by }) => by === actor().id))
/** Clears everything on this map that one may change: all of it for the host, and without a session. */
export const clearAll = () => removeElements(idsOnThisMap(canChange))

/** Replaces drawings, as a saved setup does, or adds a loaded board. One step to undo. */
export const replaceElements = (removeIds: string[], elements: BoardElement[]) => {
  const last = undoSteps[undoSteps.length - 1]
  if (removeIds.length > 0) changeBoard({ do: 'remove', ids: removeIds })
  if (elements.length > 0) changeBoard({ do: 'put', elements })

  // By the step before them and not by their number, which stays the same once the oldest ones go
  const steps = undoSteps.splice(undoSteps.lastIndexOf(last) + 1)
  if (steps.length === 0) return
  const merged: BoardStep = { before: new Map(), after: new Map() }
  for (const step of steps) {
    step.before.forEach((element, id) => {
      if (!merged.before.has(id)) merged.before.set(id, element)
    })
    step.after.forEach((element, id) => merged.after.set(id, element))
  }
  undoSteps.push(merged)
  show()
}

const encoder = new TextEncoder()
const splitElements = (elements: BoardElement[]): BoardElement[][] => {
  const parts: BoardElement[][] = []
  let part: BoardElement[] = []
  let bytes = 0
  for (const element of elements) {
    const size = encoder.encode(JSON.stringify(element)).length
    if (part.length === BOARD_LIMITS.opElements || (part.length > 0 && bytes + size > BYTES_PER_OP)) {
      parts.push(part)
      part = []
      bytes = 0
    }
    part.push(element)
    bytes += size
  }
  if (part.length > 0) parts.push(part)
  return parts
}

/** Another map or demo: what was drawn there is still kept, but undo works on what is on screen. */
export const forgetSteps = () => {
  if (undoSteps.length === 0 && redoSteps.length === 0) return
  undoSteps = []
  redoSteps = []
  show()
}

/** Keeps the steps for a map that may come back. The returned function brings them back once they are forgotten. */
export const rememberSteps = () => {
  const [ofBoard, undo, redo] = [board, undoSteps, redoSteps]
  return () => {
    // Joining or leaving a session changes the board, and steps on the same map were never forgotten
    if (board !== ofBoard || undoSteps.length > 0 || redoSteps.length > 0) return
    undoSteps = undo
    redoSteps = redo
    show()
  }
}

//
// ─── IN A SESSION ───────────────────────────────────────────────────────────────
//

/**
 * The board of a session, on joining it and after every reconnect. The changes the server missed are sent again. One's
 * own drawings from before are put aside, or with `bring` come along into the session.
 */
export const enterSession = (
  next: BoardLink,
  elements: BoardElement[],
  seen: number,
  { bring = false }: { bring?: boolean } = {}
) => {
  const isReturning = link !== null
  link = next
  if (!isReturning) {
    const own = bring ? [...board.elements.values()] : []
    soloBoard = board
    board = new SyncedBoard(next.actor)
    undoSteps = []
    redoSteps = []
    board.reset(elements, seen)
    if (own.length > 0)
      replaceElements(
        [],
        own.map(element => ({ ...element, by: next.actor.id }))
      )
    undoSteps = [] // bringing them along is nothing to undo
  } else {
    board.setActor(next.actor)
    const missed = board.reset(elements, seen)
    // The numbers stay the same, so that a change the server did see is not done twice
    missed.forEach(({ op, n }) => resend(op, n))
  }
  show()
}

let resend: (op: BoardOp, n: number) => void = () => {}
/** How to send a change again under the number it had. */
export const setResend = (send: (op: BoardOp, n: number) => void) => (resend = send)

/** The rights changed: the host locked drawing, or handed something over. */
export const updateActor = (next: BoardActor) => {
  if (!link) return
  link = { ...link, actor: next }
  board.setActor(next)
  show()
}

/** A change the server tells of. */
export const confirmChange = (op: BoardOp | null, by: string, n?: number) => {
  if (!link) return
  board.confirm(op, by, n)
  show()
}

/** Back to one's own drawings. */
export const leaveSessionBoard = () => {
  if (!link) return
  link = null
  board = soloBoard ?? new SyncedBoard(SOLO)
  soloBoard = null
  undoSteps = []
  redoSteps = []
  show()
}
