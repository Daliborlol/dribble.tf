import { SHORT_VIEWPORT, useViewport } from '@highlander/hud/responsive'

import type { BoardState } from '../store'

/**
 * On phones, upright or on their side, there is no room for the drawing bar above the playback panel: a smaller one takes
 * the panel's place while someone draws.
 */
export const useIsBarCompact = (): boolean => {
  const { w, h } = useViewport()
  return w < 768 || h < SHORT_VIEWPORT
}

/** Whether there is anything of the drawing HUD: the tools, the bar of the selected drawing or the way to close a cut. */
export const selectHasDrawBar = ({ isOpen, selectedId, cut }: BoardState): boolean =>
  isOpen || selectedId !== undefined || cut !== null
