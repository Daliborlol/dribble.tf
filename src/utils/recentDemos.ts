import localForage from 'localforage'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { getState, useInstance } from '@zus/store'
import type { StoreState } from '@zus/store'
import { readStored, updateStored } from '@zus/persist'
import { getDemoBookmarksKey } from '@utils/bookmarks'

//
// ─── RECENT DEMOS ───────────────────────────────────────────────────────────────
//
// The demos opened last stay in this browser, so the About panel can open them again where playback was left. Nothing
// is sent anywhere. The switch in Settings turns it off and deletes them.
//
// The list is the storage key 'recentDemos', latest first. The files are in an IndexedDB database of their own: a
// File goes from disk to disk and comes back as a handle. Not in Cache Storage, where Safari collects the whole body in
// the page's memory to store it, and reads all of it to look an entry up (DOMCache::put and
// CacheStorageDiskStore::readRecordsInternal in WebKit). A private Safari window cannot store files: it keeps nothing.
//

const MAX_RECENT_DEMOS = 5

/** Left free for the other things stored for this site, which share the quota: settings, setups and bookmarks. */
const RESERVED_BYTES = 20 * 1024 * 1024

const NOTE_INTERVAL_MS = 5000

/** Before this the demo has only begun, and opens at its start again. */
const START_SECONDS = 10

/** How far a viewing gets, by playing or seeking, before its place replaces an older one elsewhere in the demo. */
const HOLD_SECONDS = 60

const LIST_KEY = 'recentDemos'

export type RecentDemo = {
  /** getDemoBookmarksKey: the same demo from a file and from a link is one entry. Also the key of its file. */
  key: string
  name: string
  map: string
  bytes: number
  ticks: number
  openedAt: number
  /** demos.tf's id, when it was opened by one. */
  demoId?: string
  /** The link to its file, when it was opened by one that is not demos.tf's. */
  demoUrl?: string
  /** Where playback was left. The demo tick stays at its moment when the timeline moves, like a bookmark. */
  left?: { tick: number; demoTick: number }
}

/** What a demo load knows about its file. */
export type DemoSource = {
  name: string
  demoId?: string
  demoUrl?: string
  file?: File
  isSample?: boolean
  /** Not kept in the recent demos: the sample is always one click away, a live session's file goes with the session. */
  isTemporary?: boolean
}

// Headless runs must neither store demos nor load a stored one in place of a request. ?recents=on is for testing this.
const isAvailable = () =>
  !window.__dribble || new URLSearchParams(window.location.search).get('recents') === 'on'

const isEnabled = () => isAvailable() && getState().settings.ui.recentDemos

let fileStorage: LocalForage | undefined
const files = () =>
  (fileStorage ??= localForage.createInstance({ name: 'dribble-demos', driver: localForage.INDEXEDDB }))

// Between tabs too. Locks need a secure context (https or localhost).
const locked = async (task: () => Promise<void>) => {
  await (navigator.locks ? navigator.locks.request('dribble:demo-files', task) : task())
}

const readList = async () => (await readStored<RecentDemo[]>(LIST_KEY)) ?? []

const unlist = (key: string) =>
  updateStored<RecentDemo[]>(LIST_KEY, saved => (saved ?? []).filter(demo => demo.key !== key))

// The file first: a browser without storage left refuses the list, although it is shorter, until a file is gone. Listed
// without its file, a demo is forgotten when it is opened.
const forget = async (key: string) => {
  await files().removeItem(key)
  await unlist(key)
}

//
// ─── SAVING ─────────────────────────────────────────────────────────────────────
//

/** Stores the file, at the cost of the oldest `others` when the quota asks for it. False when it cannot fit. */
const storeFile = async (key: string, file: File, others: RecentDemo[]) => {
  const { usage = 0, quota = Infinity } = (await navigator.storage?.estimate?.()) ?? {}
  const removable = others.reduce((sum, { bytes }) => sum + bytes, 0)
  let missing = usage + file.size + RESERVED_BYTES - quota
  if (missing > removable) return false

  let removed = 0
  const oldestFirst = [...others].reverse()
  const removeOldest = async () => {
    const oldest = oldestFirst.shift()
    if (!oldest) return false
    missing -= oldest.bytes
    removed += oldest.bytes
    await files().removeItem(oldest.key)
    // Refused, the change waits for the next write to the list, at the latest the one that adds this demo
    await unlist(oldest.key).catch(console.warn)
    return true
  }

  while (missing > 0) await removeOldest()

  // The estimate is only that, and Chrome's says nothing about a full disk. A write that fails although the file's own
  // size has been freed does not lack that space: the other demos stay.
  for (;;) {
    try {
      await files().setItem(key, file)
      return true
    } catch (error) {
      const isFull = (error as Error)?.name === 'QuotaExceededError' && removed < file.size
      if (!isFull || !(await removeOldest())) throw error
    }
  }
}

const store = async (demo: RecentDemo, file?: File) => {
  // Another tab may have turned it off
  const settings = await readStored<StoreState['settings']>('settings')
  if (settings?.ui?.recentDemos === false) return

  const kept = await readList()
  const others = kept.filter(({ key }) => key !== demo.key)
  // The key is only the header and the size, which any file can copy. What a demos.tf id opens from now on must be the
  // file that came from there, not one that another link or a drop left under the same key.
  const isNewId = !!demo.demoId && kept.find(({ key }) => key === demo.key)?.demoId !== demo.demoId
  let isOlderFile = false
  if (!(await files().keys()).includes(demo.key)) {
    if (!file || !(await storeFile(demo.key, file, others))) return
  } else if (isNewId) {
    // The size is the same, so no other demo has to go. Refused, the older file stays, under the link it came from.
    isOlderFile = !file || !(await files().setItem(demo.key, file).then(() => true, console.warn))
  }

  const list = await updateStored<RecentDemo[]>(LIST_KEY, saved => {
    const known = saved?.find(({ key }) => key === demo.key)
    const rest = (saved ?? []).filter(({ key }) => key !== demo.key)
    const entry = isOlderFile
      ? { ...demo, ...known, demoId: known?.demoId, openedAt: demo.openedAt }
      : { ...known, ...(isNewId ? { demoUrl: undefined } : {}), ...demo }
    return [entry, ...rest].slice(0, MAX_RECENT_DEMOS)
  })

  // Those past the limit, and what a tab closed in the middle of this left behind
  for (const key of await files().keys()) {
    if (!list.some(recent => recent.key === key)) await files().removeItem(key)
  }

  noteFrom(demo.key, list.find(({ key }) => key === demo.key)?.left)
}

/**
 * Keeps a demo that has loaded. `buffer` is its file when `source` has none; the caller may transfer it right after the
 * call. Never rejects: a demo that cannot be kept is only missing from the list.
 */
export const saveRecentDemo = async (demo: AsyncParser, source: DemoSource, buffer?: ArrayBuffer) => {
  if (!isEnabled()) return
  try {
    // Not a Blob: localForage turns one the browser refuses to store into a base64 string instead of failing
    const file = source.file ?? (buffer && new File([buffer], source.name))
    const recent: RecentDemo = {
      key: getDemoBookmarksKey(demo),
      name: source.name,
      map: demo.header.map,
      bytes: demo.fileSize,
      ticks: demo.ticks,
      openedAt: Date.now(),
      // Opened from its file, a demo keeps the link it was opened by before
      ...(source.demoId ? { demoId: source.demoId } : {}),
      ...(source.demoUrl ? { demoUrl: source.demoUrl } : {}),
    }
    await locked(() => store(recent, file))
  } catch (error) {
    console.warn('[recents] the demo was not kept', error)
  }
}

//
// ─── WHERE PLAYBACK WAS LEFT ────────────────────────────────────────────────────
//

/** The demo on screen, from when it is in the list. `held`: where an older viewing left it, not replaced yet. */
let watched:
  | { key: string; openedTick: number; notedTick?: number; held?: RecentDemo['left'] }
  | undefined
let noteTimer: number | undefined

const notePlayback = () => {
  const demo = useInstance.getState().parsedDemo
  const { tick, maxTicks, intervalPerTick } = getState().playback
  if (!demo || !watched || tick === watched.notedTick || !isEnabled()) return
  const { key, openedTick, held } = watched
  if (getDemoBookmarksKey(demo) !== key) return

  // A link or a file opens the demo elsewhere, mostly at its start. The older place goes once this viewing gets
  // somewhere, not seconds after the load.
  const isNear = (other: number) => Math.abs(tick - other) * intervalPerTick < HOLD_SECONDS
  if (held && isNear(openedTick) && !isNear(held.demoTick - demo.startDemoTick)) return
  watched.held = undefined
  watched.notedTick = tick

  // Just begun or watched to the end: it starts over
  const isUnderway = tick * intervalPerTick >= START_SECONDS && tick < maxTicks
  const left = isUnderway ? { tick, demoTick: tick + demo.startDemoTick } : undefined
  updateStored<RecentDemo[]>(LIST_KEY, saved =>
    (saved ?? []).map(recent => (recent.key === key ? { ...recent, left } : recent))
  ).catch(console.error)
}

/** `held` is where the list says the demo was left. The seek of a link with a tick came before this. */
const noteFrom = (key: string, held: RecentDemo['left']) => {
  watched = { key, held, openedTick: getState().playback.tick }
  window.clearInterval(noteTimer)
  noteTimer = window.setInterval(notePlayback, NOTE_INTERVAL_MS)
  document.addEventListener('visibilitychange', notePlayback)
}

/** Notes where the demo on screen is left. Call it before another demo or a map takes its place. */
export const leaveRecentDemo = () => {
  notePlayback()
  watched = undefined
  window.clearInterval(noteTimer)
}

/** The tick an older viewing of the demo on screen left, until this one replaces it. */
export const getHeldTick = (demo: AsyncParser) => {
  notePlayback()
  if (!watched?.held || watched.key !== getDemoBookmarksKey(demo)) return undefined
  return watched.held.demoTick - demo.startDemoTick
}

/** The tick a demo that has just loaded was left at. */
export const getLeftTick = async (demo: AsyncParser) => {
  const key = getDemoBookmarksKey(demo)
  const left = (await listRecentDemos()).find(recent => recent.key === key)?.left
  return left && left.demoTick - demo.startDemoTick
}

//
// ─── READING ────────────────────────────────────────────────────────────────────
//

/** The demos kept in this browser, latest first. */
export const listRecentDemos = async (): Promise<RecentDemo[]> => {
  if (!isEnabled()) return []
  try {
    return await readList()
  } catch (error) {
    console.error(error)
    return []
  }
}

/** A kept demo with its file, undefined when this browser has none (any more). Rejects when the file cannot be read. */
export const readRecentDemo = async (
  by: Pick<RecentDemo, 'key'> | { demoId: string }
): Promise<{ recent: RecentDemo; file: File; buffer: ArrayBuffer } | undefined> => {
  if (!isEnabled()) return undefined
  const recent = (await readList()).find(demo =>
    'key' in by ? demo.key === by.key : demo.demoId === by.demoId
  )
  if (!recent) return undefined

  const file = await files().getItem<File>(recent.key)
  let buffer: ArrayBuffer | undefined
  try {
    buffer = await file?.arrayBuffer()
  } catch (error) {
    // Any other error may pass, such as a phone out of memory for the moment: the copy stays
    if ((error as Error)?.name !== 'NotFoundError') throw error
  }
  if (file && buffer?.byteLength === recent.bytes) return { recent, file, buffer }

  await locked(() => forget(recent.key))
  return undefined
}

//
// ─── DELETING ───────────────────────────────────────────────────────────────────
//

export const deleteRecentDemo = (key: string) => locked(() => forget(key)).catch(console.error)

export const clearRecentDemos = () =>
  locked(async () => {
    await files().clear() // before the list, as in forget
    await updateStored<RecentDemo[]>(LIST_KEY, () => [])
  }).catch(console.error)
