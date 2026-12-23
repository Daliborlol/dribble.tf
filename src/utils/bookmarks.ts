import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'

/**
 * Bookmarks by demo. They are demo ticks, not playback ticks: a parser change or the fallback cache builder can move the
 * start of the timeline, and a demo tick stays at the same moment.
 */
export type SavedBookmarks = Record<string, { demoTicks: number[]; map: string; savedAt: number }>

/** Demos whose bookmarks are kept; the least recently changed go first. */
const SAVED_DEMOS_LIMIT = 100

/**
 * Identifies a demo without hashing the file. The size tells recordings apart that a server crash cut off: their
 * headers have no ticks and no duration.
 */
export const getDemoBookmarksKey = ({ header, fileSize }: AsyncParser): string =>
  [header.map, header.server, header.nick, header.ticks, header.duration, fileSize].join('|')

export const changeSavedBookmarks = (
  saved: SavedBookmarks | null,
  demo: { key: string; map: string },
  change: (demoTicks: number[]) => number[]
): SavedBookmarks => {
  const { [demo.key]: current, ...others } = saved ?? {}
  const demoTicks = change(current?.demoTicks ?? [])
  if (demoTicks.length === 0) return others

  const kept = Object.entries(others)
    .sort(([, left], [, right]) => right.savedAt - left.savedAt)
    .slice(0, SAVED_DEMOS_LIMIT - 1)
  return { ...Object.fromEntries(kept), [demo.key]: { demoTicks, map: demo.map, savedAt: Date.now() } }
}
