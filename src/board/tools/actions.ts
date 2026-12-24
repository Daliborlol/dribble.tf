import { removeElements } from '../edit'
import { useBoard, type BoardTool } from '../store'
import './pointer'
import { awaitTools, getToolbox, laserKey, withTools } from './toolbox'

//
// ─── WHAT THE DRAWING TOOLS CAN BE TOLD ─────────────────────────────────────────
//
// For the keys, the drawing bar and the tests. specs/live-sessions.md has the rules.
//

/** Drawing mode on, with the tool used last or the one given. */
export const openDrawing = (tool?: BoardTool) => {
  const { tool: before } = useBoard.getState()
  awaitTools()
  useBoard.setState({
    isOpen: true,
    hasTools: true,
    // Nothing can be grabbed while a tool is on
    selectedId: undefined,
    ...(tool && tool !== before ? { tool, depth: 'floor', traceSeconds: undefined } : {}),
  })
}

export const closeDrawing = () => {
  useBoard.setState({ isOpen: false, traceSeconds: undefined })
}

export const toggleDrawing = () => (useBoard.getState().isOpen ? closeDrawing() : openDrawing())

export const selectTool = (tool: BoardTool) => openDrawing(tool)

/** Follow the floor, or stick to what is seen. Works in the middle of a stroke. */
export const toggleDepth = () => {
  useBoard.setState(({ depth }) => ({ depth: depth === 'floor' ? 'surface' : 'floor' }))
  getToolbox()?.setDepthOfStroke()
}

/** Pins the selected or just finished drawing to its moment, or switches pinning for the ones to come. */
export const togglePin = () => withTools(tools => tools.togglePin())

/** Drops the stroke in progress. False when there is none. */
export const cancelStroke = (): boolean => getToolbox()?.cancelStroke() ?? false

/** Opens the storey under the pointer, or the next one below it. */
export const deepenCut = () => withTools(tools => tools.deepenCut())
/** Takes back the last step of the cut. */
export const undoCutStep = () => getToolbox()?.undoCutStep()
export const clearCut = () => withTools(tools => tools.clearCut())
/** Moves the height of the cut by this many units. */
export const moveCut = (by: number) => withTools(tools => tools.moveCut(by))

export const deleteSelected = () => {
  const { selectedId } = useBoard.getState()
  if (selectedId) removeElements([selectedId])
}
export const dropSelectedToFloor = () => withTools(tools => tools.dropSelectedToFloor())
/** Lifts the selected drawing to the storey above it. */
export const raiseSelected = () => withTools(tools => tools.raiseSelected())

/** How many seconds of a player's way a trace shows; also changes the trace that was made last. */
export const setTraceSeconds = (seconds: 5 | 10 | 20) => withTools(tools => tools.setTraceSeconds(seconds))

/** A ping where the pointer is on the map. */
export const pingAtPointer = () => withTools(tools => tools.pingAtPointer())
/** The laser while a key is held, with any tool or none. */
export const holdLaser = (on: boolean) => {
  laserKey.isHeld = on
  if (!on) return
  awaitTools()
  useBoard.setState({ hasTools: true })
}
