import type { Moment } from '@live/shared/board'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { getState, useInstance } from '@zus/store'

import { toDemoTick } from './scene'

//
// ─── WHEN A PINNED DRAWING SHOWS ────────────────────────────────────────────────
//
// It shows around its moment, in match time, and only in its own demo. That depends on the tick
// alone, so everyone sees the same after a seek.
//

const SHOWN_BEFORE_S = 0.5
const SHOWN_AFTER_S = 6
/** The end of SHOWN_AFTER_S, in which it fades. */
const FADE_S = 1

/** How much of a drawing shows `seconds` after its moment, from 0 to 1. */
export const opacityAfter = (seconds: number): number => {
  if (seconds < -SHOWN_BEFORE_S || seconds >= SHOWN_AFTER_S) return 0
  return Math.min(1, (SHOWN_AFTER_S - seconds) / FADE_S)
}

/** How much of a drawing shows at the tick on screen, from 0 to 1. One that is not pinned always shows. */
export const momentOpacity = (moment: Moment | undefined): number => {
  if (!moment) return 1
  const demo = useInstance.getState().parsedDemo
  if (!demo || getDemoBookmarksKey(demo) !== moment.demo) return 0
  const { tick, intervalPerTick } = getState().playback
  return opacityAfter((toDemoTick(demo, tick) - moment.tick) * intervalPerTick)
}
