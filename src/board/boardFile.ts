import { BOARD_LIMITS, isRecord, parseElement, SOLO_AUTHOR, type BoardElement } from '@live/shared/board'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { demoSourceOf } from '@utils/demoSource'
import { reportError } from '@utils/notice'
import { addEventHistoryAction } from '@zus/actions'
import { useInstance } from '@zus/store'

import { createElementId, ownAuthor, replaceElements } from './edit'
import { boardMapOf, currentBoardMap } from './scene'
import { useBoard } from './store'

//
// ─── BOARDS AS FILES ────────────────────────────────────────────────────────────
//
// JSON with the drawings of one map, in Source units as everywhere on the board. A file comes from
// anywhere, so every element goes through parseElement, as it does from the network.
//

const FORMAT = 'dribble-board'
const VERSION = 1
/** A full board is about 6 MB. */
const MAX_BYTES = 16 * 1024 * 1024
/** How much of a file is looked at to tell whether it is a board. */
const HEAD_BYTES = 2048

type BoardFile = {
  format: typeof FORMAT
  version: typeof VERSION
  map: string
  /** The demo that was on screen: drawings pinned to a moment belong to it. */
  demo?: { key: string; name?: string; link?: string }
  elements: BoardElement[]
}

const drawingsOn = (map: string) => [...useBoard.getState().elements.values()].filter(element => element.map === map)

const demoOnScreen = (): BoardFile['demo'] => {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return undefined
  const { name, demoId, demoUrl } = demoSourceOf(demo) ?? {}
  const link = demoId ? `https://demos.tf/${demoId}` : demoUrl && new URL(demoUrl, window.location.href).href
  return { key: getDemoBookmarksKey(demo), ...(name ? { name } : {}), ...(link ? { link } : {}) }
}

/** Saves the drawings of this map as a file. */
export const saveBoardFile = () => {
  const map = currentBoardMap()
  const elements = drawingsOn(map)
  if (elements.length === 0) {
    reportError('Nothing to save', `There are no drawings on ${map} yet.`)
    return
  }

  const board: BoardFile = {
    format: FORMAT,
    version: VERSION,
    map,
    demo: demoOnScreen(),
    // Who drew what means nothing outside the session
    elements: elements.map(element => ({ ...element, by: SOLO_AUTHOR })),
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(board)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${map.replace(/[^\w.-]+/g, '_')}-board.json`
  link.click()
  // The download reads it after the click has returned
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const readBoard = (text: string): { board: BoardFile; lost: number } | { error: string } => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { error: 'This file is no saved board.' }
  }
  if (!isRecord(raw) || raw.format !== FORMAT || typeof raw.map !== 'string' || !Array.isArray(raw.elements)) {
    return { error: 'This file is no saved board.' }
  }
  if (raw.version !== VERSION) {
    return { error: 'A newer version of this site saved this board. Reload the page and try again.' }
  }
  const map = boardMapOf(raw.map)
  const elements = raw.elements
    .slice(0, BOARD_LIMITS.elements)
    .map(parseElement)
    .filter((element): element is BoardElement => element !== null && element.map === raw.map)
    .map(element => ({ ...element, map }))
  return {
    board: { format: FORMAT, version: VERSION, map, elements },
    lost: raw.elements.length - elements.length,
  }
}

const count = (drawings: number) => (drawings === 1 ? '1 drawing' : `${drawings} drawings`)

/** Adds the drawings of a saved board. Says what went wrong itself. */
export const openBoardFile = async (file: File): Promise<void> => {
  const fail = (message: string) => reportError("Couldn't open this board", message)
  if (file.size > MAX_BYTES) return fail(`${file.name} is too large to be a saved board.`)

  let text: string
  try {
    text = await file.text()
  } catch (error) {
    console.error(error)
    return fail(`${file.name} could not be read. It may have been moved.`)
  }

  const result = readBoard(text)
  if ('error' in result) return fail(result.error)
  const { board, lost } = result
  if (board.map !== currentBoardMap()) return fail(`It was drawn on ${board.map}. Open that map or a demo on it first.`)
  if (board.elements.length === 0) return fail('There are no drawings in it that this page can read.')

  // Ids of their own: opening a file twice, or one whose drawings are still there, must not overwrite anything
  const elements = board.elements.map(element => ({ ...element, id: createElementId(), by: ownAuthor() }))
  replaceElements([], elements)

  const { elements: onBoard } = useBoard.getState()
  const added = elements.filter(({ id }) => onBoard.has(id))
  if (added.length === 0) {
    const { blocked } = useBoard.getState()
    return fail(blocked ?? 'The board is full, or you may not draw on it right now.')
  }
  const missing = lost + elements.length - added.length
  if (missing > 0) {
    reportError(
      'A part of this board is missing',
      `${count(missing)} could not be added, ${count(added.length)} could.`
    )
    return
  }

  const demo = useInstance.getState().parsedDemo
  const key = demo && getDemoBookmarksKey(demo)
  const elsewhere = added.filter(({ moment }) => moment && moment.demo !== key).length
  if (elsewhere > 0) {
    reportError(
      `${count(added.length)} loaded`,
      `${elsewhere === added.length ? 'All' : elsewhere} of them are pinned to moments of another demo and show only there.`
    )
    return
  }
  addEventHistoryAction('loadBoard', `${count(added.length)} loaded`)
}

/** Whether a dropped or picked file is a saved board, by its name or by how it starts. */
export const isBoardFile = async (file: File): Promise<boolean> => {
  if (/\.dem$/i.test(file.name)) return false
  if (/\.json$/i.test(file.name)) return true
  const head = await file
    .slice(0, HEAD_BYTES)
    .text()
    .catch(() => '')
  return head.trimStart().startsWith('{') && head.includes(`"${FORMAT}"`)
}
