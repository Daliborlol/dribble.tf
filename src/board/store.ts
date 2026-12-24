import { create } from 'zustand'

import type { BoardElement, StrokeWidth } from '@live/shared/board'
import type { Cut } from '@live/shared/protocol'

//
// ─── BOARD STATE ────────────────────────────────────────────────────────────────
//
// What is drawn on the map and which tool draws. A store of its own: every change to the two
// stores in src/zustand runs hundreds of selectors, and strokes must not cost the demo frames.
// Nothing here changes while a stroke is being drawn or a camera moves, see drafts.ts.
//
// Change the elements only through edit.ts, which knows about undo and sessions.
//

export const BOARD_TOOLS = [
  'arrow',
  'arc',
  'pen',
  'sightline',
  'circle',
  'area',
  'text',
  'eraser',
  'laser',
  'screen',
] as const
/** `screen` is the flat brush on the glass (DemoDrawing): not on the map and never shared. */
export type BoardTool = (typeof BOARD_TOOLS)[number]

/**
 * How a stroke finds its depth. `floor` follows the ground people walk on, through doors and under roofs; `surface`
 * sticks to whatever is seen under the pointer, walls and roofs too.
 */
export type DepthMode = 'floor' | 'surface'

export type BoardState = {
  /** Everything on the board by id, other maps' drawings too. A new map on every change. */
  elements: ReadonlyMap<string, BoardElement>
  /** Drawing mode is on: the left button or one finger belongs to the tool. */
  isOpen: boolean
  /** The tool in use, or the one that comes back with drawing mode. */
  tool: BoardTool
  depth: DepthMode
  color: string
  width: StrokeWidth
  /** New drawings belong to the moment they were drawn at. */
  isPinning: boolean
  selectedId?: string
  /** The hole cut into the map to see and draw inside a building, in Source units. Null shows all of the map. */
  cut: Cut | null
  /** The cut of the person whose view is being followed; it wins over the own one. Undefined when following nobody. */
  followedCut?: Cut | null
  canUndo: boolean
  canRedo: boolean
  /** Why this person cannot draw right now, or null. */
  blocked: string | null
  /** The tools have been used on this page: pings, the laser and selecting work without drawing mode from then on. */
  hasTools: boolean
  /** Right after a click on a player: how much of his way the trace shows, for the buttons of the drawing bar. */
  traceSeconds?: 5 | 10 | 20
}

export const useBoard = create<BoardState>()(() => ({
  elements: new Map(),
  isOpen: false,
  tool: 'arrow',
  depth: 'floor',
  color: '#f8a300',
  width: 1,
  isPinning: false,
  selectedId: undefined,
  cut: null,
  followedCut: undefined,
  canUndo: false,
  canRedo: false,
  blocked: null,
  hasTools: false,
  traceSeconds: undefined,
}))

/** The tool that has the left mouse button now, or null when the camera has it. */
export const selectActiveTool = (state: BoardState): BoardTool | null => (state.isOpen ? state.tool : null)
export const getActiveTool = () => selectActiveTool(useBoard.getState())

/** The hole in the map on this screen. */
export const selectCut = ({ cut, followedCut }: BoardState) => (followedCut !== undefined ? followedCut : cut)
export const getCut = () => selectCut(useBoard.getState())

/** Something is drawn that the drawing layer shows. Stickers have their own (Scene/Stickers). */
export const selectHasDrawings = ({ elements }: BoardState) => {
  for (const { kind } of elements.values()) if (kind !== 'sticker') return true
  return false
}
