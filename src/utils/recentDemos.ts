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
  /** Where playback was left. The demo tick stays at its moment when the timeline moves, like a bookmark. */
  left?: { tick: number; demoTick: number }
}

/** What a demo load knows about its file. */
export type DemoSource = { name: string; demoId?: string; file?: File }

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

const forget = async (key: string) => {
  await updateStored<RecentDemo[]>(LIST_KEY, saved => (saved ?? []).filter(demo => demo.key !== key))
  await files().removeItem(key)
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

  const oldestFirst = [...others].reverse()
  const removeOldest = async () => {
    const oldest = oldestFirst.shift()
    if (!oldest) return false
    missing -= oldest.bytes
    await forget(oldest.key)
    return true
  }

  while (missing > 0) await removeOldest()

  // The estimate is only that, and Chrome's says nothing about a full disk
  for (;;) {
    try {
      await files().setItem(key, file)
      return true
    } catch (error) {
      if ((error as Error)?.name !== 'QuotaExceededError' || !(await removeOldest())) throw error
    }
  }
}

const store = async (demo: RecentDemo, file?: File) => {
  // Another tab may have turned it off
  const settings = await readStored<StoreState['settings']>('settings')
  if (settings?.ui?.recentDemos === false) return

  const others = (await readList()).filter(({ key }) => key !== demo.key)
  if (!(await files().keys()).includes(demo.key)) {
    if (!file || !(await storeFile(demo.key, file, others))) return
  }

  const list = await updateStored<RecentDemo[]>(LIST_KEY, saved => {
    const known = saved?.find(({ key }) => key === demo.key)
    const rest = (saved ?? []).filter(({ key }) => key !== demo.key)
    return [{ ...known, ...demo }, ...rest].slice(0, MAX_RECENT_DEMOS)
  })

  // Those past the limit, and what a tab closed in the middle of this left behind
  for (const key of await files().keys()) {
    if (!list.some(kept => kept.key === key)) await files().removeItem(key)
  }

  noteFrom(demo.key)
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
      ...(source.demoId ? { demoId: source.demoId } : {}),
    }
    await locked(() => store(recent, file))
  } catch (error) {
    console.warn('[recents] the demo was not kept', error)
  }
}

//
// ─── WHERE PLAYBACK WAS LEFT ────────────────────────────────────────────────────
//

let notedKey: string | undefined
let notedTick: number | undefined
let noteTimer: number | undefined

const notePlayback = () => {
  const demo = useInstance.getState().parsedDemo
  const { tick, maxTicks } = getState().playback
  if (!demo || tick === notedTick || !isEnabled() || getDemoBookmarksKey(demo) !== notedKey) return

  notedTick = tick
  const key = notedKey
  // Watched to the end: it starts over
  const left = tick < maxTicks ? { tick, demoTick: tick + demo.startDemoTick } : undefined
  updateStored<RecentDemo[]>(LIST_KEY, saved =>
    (saved ?? []).map(recent => (recent.key === key ? { ...recent, left } : recent))
  ).catch(console.error)
}

const noteFrom = (key: string) => {
  notedKey = key
  notedTick = undefined
  if (noteTimer !== undefined) return
  noteTimer = window.setInterval(notePlayback, NOTE_INTERVAL_MS)
  document.addEventListener('visibilitychange', notePlayback)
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
    await updateStored<RecentDemo[]>(LIST_KEY, () => [])
    await files().clear()
  }).catch(console.error)
