import localForage from 'localforage'

// Several tabs share one storage, and a tab reads it only at boot. So a change is applied to what is stored now, never
// to this tab's copy: writing the whole copy back would undo what another tab saved in between.

// This tab's reads and writes run one after another, so quick changes land in order
let queue: Promise<unknown> = Promise.resolve()

const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
  const result = queue.then(task)
  queue = result.catch(() => undefined)
  return result
}

type Change = (stored: any) => any

// Changes by key that storage does not hold: their write is still to come, or it failed (a full disk). Reads include
// them, so they last for the session, and the next write that works stores them too.
const unsaved = new Map<string, Change[]>()

const unsavedOf = (key: string) => {
  if (!unsaved.has(key)) unsaved.set(key, [])
  return unsaved.get(key)!
}

const withUnsaved = <T>(key: string, stored: T, count?: number): T =>
  unsavedOf(key)
    .slice(0, count)
    .reduce((value, change) => change(value), stored)

/** The stored value with the unsaved changes, null when there is none. Rejects when the storage cannot be read. */
export const readStored = <T>(key: string): Promise<T | null> =>
  enqueue(async () => withUnsaved(key, await localForage.getItem<T>(key)))

/**
 * Applies `change` to the stored value and resolves with the result, including later changes that wait for their write.
 * Rejects when the storage cannot be read (nothing is written then) or written; the change stays unsaved.
 */
export const updateStored = <T>(key: string, change: (stored: T | null) => T): Promise<T> => {
  unsavedOf(key).push(change)
  return enqueue(async () => {
    let next!: T
    const update = async () => {
      const stored = await localForage.getItem<T>(key)
      // Those before it are the ones that failed, those after it have their own write
      const count = unsavedOf(key).indexOf(change) + 1
      next = withUnsaved(key, stored, count) as T
      await localForage.setItem(key, next)
      unsavedOf(key).splice(0, count)
    }
    // Locks need a secure context (https or localhost); without them two tabs can still race within milliseconds
    await (navigator.locks ? navigator.locks.request(`dribble:${key}`, update) : update())
    return withUnsaved(key, next)
  })
}
