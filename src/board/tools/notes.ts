import { addEventHistoryAction } from '@zus/actions'
import { getState, useInstance } from '@zus/store'

import { isPickReady } from '../pick'
import { canDrawOnMap } from '../scene'
import { useBoard } from '../store'

/** A short note over the playback bar. */
export const tell = (text: string) => void addEventHistoryAction('board', text)

/** The map answers to nobody before it is searched through, or when it has no geometry. Null when it does. */
export const whyNoMap = (): string | null => {
  if (!canDrawOnMap()) return `There is no geometry of ${getState().scene.map} to draw on`
  const isLoaded = useInstance.getState().mapStatus.state === 'ready'
  return isLoaded && isPickReady() ? null : 'The map is still loading'
}

/** Why one cannot draw now, or null when one can. */
export const whyNotDraw = (): string | null => useBoard.getState().blocked ?? whyNoMap()
