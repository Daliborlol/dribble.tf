import { selectActiveTool, useBoard, type BoardState } from '../store'
import { givePointer } from './camera'
import { isSceneCanvas } from './pointer'

//
// ─── FROM THE KEYS TO THE TOOLS ─────────────────────────────────────────────────
//
// The keys and buttons are there from the start, the tools are loaded with their first use. What
// is asked for before that waits here, the last wish only, and the first press on the map.
//

/** What the tools can be told, see actions.ts. */
export type Toolbox = {
  setDepthOfStroke: () => void
  togglePin: () => void
  cancelStroke: () => boolean
  deepenCut: () => void
  undoCutStep: () => void
  clearCut: () => void
  moveCut: (by: number) => void
  dropSelectedToFloor: () => void
  raiseSelected: () => void
  setTraceSeconds: (seconds: 5 | 10 | 20) => void
  pingAtPointer: () => void
  /** Takes a press that came before the tools, with what its pointer has done since. */
  replay: (events: PointerEvent[]) => void
}

/** Whether the key of the laser is down. The tools look at it in every frame. */
export const laserKey = { isHeld: false }

let toolbox: Toolbox | null = null
let waiting: ((tools: Toolbox) => void) | null = null

export const getToolbox = () => toolbox

/** The button that opens drawing mode, in the playback bar. */
const PENCIL = 'button[aria-label="Draw on the map"]'
/** A press on the map is kept for this long when the tools are not there yet. */
const EARLY_MS = 1000
const EARLY_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const

let isLoading = false
let isKeeping = false
let early: PointerEvent[] = []

const onHover = ({ target }: PointerEvent) => {
  if (target instanceof Element && target.closest(PENCIL)) loadTools()
}
// With the pointer on the pencil the tools will be wanted soon. A page where nobody draws asks for nothing.
document.addEventListener('pointerover', onHover, { passive: true })

/** Fetches the code of the tools and of the drawings ahead of their first use. BoardCanvas mounts them. */
export const loadTools = () => {
  if (isLoading) return
  isLoading = true
  document.removeEventListener('pointerover', onHover)
  void import('./BoardTools').catch(() => {})
  void import('../render/BoardLayer').catch(() => {})
}

const hasPointer = (state: BoardState) => {
  const tool = selectActiveTool(state)
  return tool !== null && tool !== 'screen'
}
// DemoViewer does this too, but only when it has rendered. A press right after the key would turn the camera.
useBoard.subscribe((state, before) => {
  if (hasPointer(state) !== hasPointer(before)) givePointer(hasPointer(state))
})

const keepEarly = (event: PointerEvent) => {
  if (early.length > 0 && event.timeStamp - early[0].timeStamp > EARLY_MS) early = []
  const last = early[early.length - 1]?.type
  const isDown = last === 'pointerdown' || last === 'pointermove'
  if (event.type === 'pointerdown') {
    const isForTool = event.button === 0 && event.isPrimary && isSceneCanvas(event.target) && useBoard.getState().isOpen
    if (early.length === 0 && isForTool) early = [event]
    // Two fingers move the camera
    else if (isDown && !event.isPrimary) early = []
    return
  }
  if (isDown && early[0].pointerId === event.pointerId) early.push(event)
}

/** The tools are wanted now. Until they are there, the first press on the map waits for them. */
export const awaitTools = () => {
  loadTools()
  if (toolbox || isKeeping) return
  isKeeping = true
  EARLY_EVENTS.forEach(type => window.addEventListener(type, keepEarly, { capture: true, passive: true }))
}

/** Tells the tools something, once they are there. */
export const withTools = (tell: (tools: Toolbox) => void) => {
  if (toolbox) return tell(toolbox)
  waiting = tell
  awaitTools()
  useBoard.setState({ hasTools: true })
}

export const setToolbox = (next: Toolbox | null) => {
  toolbox = next
  if (!next) return
  // However they came to be there, nothing is left to fetch
  loadTools()
  isKeeping = false
  EARLY_EVENTS.forEach(type => window.removeEventListener(type, keepEarly, { capture: true }))
  if (early.length > 0 && performance.now() - early[0].timeStamp <= EARLY_MS) next.replay(early)
  early = []
  if (!waiting) return
  const tell = waiting
  waiting = null
  tell(next)
}
