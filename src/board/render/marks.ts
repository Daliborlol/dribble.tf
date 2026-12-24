//
// ─── DRAWINGS UNDER THE TOOLS ───────────────────────────────────────────────────
//
// What the eraser is about to remove is dimmed while the button is down. The board has not changed
// yet, so it is kept here and not in the store. The selected drawing is useBoard.selectedId.
//

const DIMMED_OPACITY = 0.3

let dimmed: ReadonlySet<string> = new Set()
let version = 0

/** The drawings to show at less than their strength, by id. An empty list puts all of them back. */
export const setDimmed = (ids: Iterable<string>) => {
  dimmed = new Set(ids)
  version++
}

/** Goes up with every change: the drawing layer looks at the marks only then. */
export const marksVersion = () => version

/** How much of a drawing shows because of the tools, from 0 to 1. */
export const markOpacity = (id: string) => (dimmed.has(id) ? DIMMED_OPACITY : 1)
