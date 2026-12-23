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

/** The stored value, null when there is none. Rejects when the storage cannot be read. */
export const readStored = <T>(key: string): Promise<T | null> =>
  enqueue(() => localForage.getItem<T>(key))

/** Applies `change` to the stored value and resolves with the result. A failed read rejects and writes nothing. */
export const updateStored = <T>(key: string, change: (stored: T | null) => T): Promise<T> =>
  enqueue(async () => {
    let next!: T
    const update = async () => {
      next = change(await localForage.getItem<T>(key))
      await localForage.setItem(key, next)
    }
    // Locks need a secure context (https or localhost); without them two tabs can still race within milliseconds
    await (navigator.locks ? navigator.locks.request(`dribble:${key}`, update) : update())
    return next
  })
