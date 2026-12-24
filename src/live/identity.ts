import { isColor, isRecord } from './shared/board'
import { isSessionId, isToken, parseName } from './shared/protocol'
import { readStored, updateStored } from '@zus/persist'

//
// ─── WHO ONE IS ─────────────────────────────────────────────────────────────────
//
// The nickname, the colour, and for each session the token that lets one back in as the same
// person. Kept in this browser under the key 'live', not in the settings, which a reset clears.
//

const KEY = 'live'
/** The server deletes sessions that nobody visits any more, and their tokens open nothing. */
const MAX_SESSIONS = 20

export type Identity = { name: string; color?: string }

type StoredLive = {
  name?: string
  color?: string
  sessions: { id: string; token: string; usedAt: number }[]
}

const normalize = (value: unknown): StoredLive => {
  const raw = isRecord(value) ? value : {}
  const name = parseName(raw.name)
  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).flatMap(entry =>
    isRecord(entry) && isSessionId(entry.id) && isToken(entry.token)
      ? [{ id: entry.id, token: entry.token, usedAt: typeof entry.usedAt === 'number' ? entry.usedAt : 0 }]
      : []
  )
  return { ...(name ? { name } : {}), ...(isColor(raw.color) ? { color: raw.color } : {}), sessions }
}

// What storage cannot keep (a private window, a full disk) lasts for the page
let current: StoredLive = { sessions: [] }

const change = async (apply: (stored: StoredLive) => StoredLive) => {
  current = apply(current)
  await updateStored<StoredLive>(KEY, stored => apply(normalize(stored))).catch(error => {
    console.warn('[live] the browser does not keep who you are', error)
  })
}

/** What was used last time, for the name field. */
export const readIdentity = async (): Promise<Partial<Identity>> => {
  const stored = await readStored<unknown>(KEY).catch(() => null)
  const { name, color } = stored ? normalize(stored) : current
  return { name, color }
}

export const saveIdentity = ({ name, color }: Identity) =>
  change(stored => ({ ...stored, name, ...(color ? { color } : {}) }))

// A second tab of the same browser is a second person and keeps its token to itself: it would take the place of the
// first tab after a reload otherwise.
const TAB_PREFIX = 'dribble-live-'
const readTab = (id: string) => {
  try {
    return sessionStorage.getItem(TAB_PREFIX + id)
  } catch {
    return null
  }
}

export const readToken = async (id: string): Promise<string | undefined> => {
  const tab = readTab(id)
  if (isToken(tab)) return tab
  const stored = await readStored<unknown>(KEY).catch(() => null)
  const { sessions } = stored ? normalize(stored) : current
  return sessions.find(session => session.id === id)?.token
}

export const saveToken = async (id: string, token: string) => {
  const known = await readToken(id)
  try {
    sessionStorage.setItem(TAB_PREFIX + id, token)
  } catch {
    // the browser's own copy below is enough for one tab
  }
  const usedAt = Date.now()
  await change(stored => {
    const other = stored.sessions.find(session => session.id === id)
    // The first tab's token stays the one the browser remembers
    const kept = other && other.token !== token && known !== undefined ? other.token : token
    const sessions = [{ id, token: kept, usedAt }, ...stored.sessions.filter(session => session.id !== id)]
    return { ...stored, sessions: sessions.slice(0, MAX_SESSIONS) }
  })
}
