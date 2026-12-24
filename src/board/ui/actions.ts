import { isInSession, selectIsHost, useLive } from '@live/store'
import { useInstance, useStore } from '@zus/store'

import { ownAuthor, redoBoard, undoBoard } from '../edit'
import { boardMapOf } from '../scene'
import { getActiveTool, useBoard, type BoardState } from '../store'

//
// ─── WHAT THE DRAWING BAR DOES ──────────────────────────────────────────────────
//

const isOnGlass = () => getActiveTool() === 'screen'

/** The brush on the glass has strokes of its own, which are not part of the board. */
export const undo = () => (isOnGlass() ? useInstance.getState().drawingCanvas?.undo() : undoBoard())
export const redo = () => redoBoard()
export const clearGlass = () => useInstance.getState().drawingCanvas?.clear()

/** What there is to clear on this map: nothing, only one's own, or drawings of others too that one may clear. */
export const useClearable = (): 'nothing' | 'own' | 'all' => {
  const map = useStore(state => boardMapOf(state.scene.map))
  const mayClearAll = useLive(state => isInSession(state) && selectIsHost(state))
  return useBoard(({ elements }: BoardState) => {
    const own = ownAuthor()
    let clearable: 'nothing' | 'own' = 'nothing'
    for (const element of elements.values()) {
      if (element.map !== map) continue
      if (element.by === own) clearable = 'own'
      else if (mayClearAll) return 'all'
    }
    return clearable
  })
}
