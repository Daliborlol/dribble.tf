import { reportError } from '@utils/notice'

import { LIVE_URL } from './config'
import { isSessionId } from './shared/protocol'

//
// ─── SESSION LINKS ──────────────────────────────────────────────────────────────
//
// #session=<id> in the page's address. A hash is never sent to a server or to the statistics, and the id is all one
// needs to get in.
//

export const SESSION_HASH_PARAM = 'session'

export const parseSessionHash = (hash: string): string | null => {
  // A chat may have taken the punctuation behind it for a part of the link
  const id = readHash(hash)?.match(/^[A-Za-z0-9]+/)?.[0]
  return isSessionId(id) ? id : null
}
const readHash = (hash: string) => new URLSearchParams(hash.replace(/^#/, '')).get(SESSION_HASH_PARAM)

/** The page's address without a demo or setup: what is on screen belongs to the session. */
export const buildSessionUrl = (id: string): string => {
  const url = new URL(window.location.origin + window.location.pathname)
  url.hash = `${SESSION_HASH_PARAM}=${id}`
  return url.href
}

/** Puts the session into the address bar, or takes it out. The browser does not reload for either. */
export const showSessionInAddress = (id: string | null) => {
  const url = new URL(window.location.href)
  if (id) {
    // The demo of an older link: a reload would open it instead of what the session shows
    for (const name of ['demo', 'demoUrl', 'map', 'tick']) url.searchParams.delete(name)
    url.hash = `${SESSION_HASH_PARAM}=${id}`
  } else if (parseSessionHash(url.hash)) {
    url.hash = ''
  }
  // An empty hash still leaves its sign
  window.history.replaceState(window.history.state, '', url.href.replace(/#$/, ''))
}

/**
 * Follows the session link in the page's address, if there is one. Null when there is none or it cannot be used, which
 * the load notice then says; otherwise the map to start with, when the session has one.
 */
export const openSessionLink = async (): Promise<{ map?: string } | null> => {
  const id = parseSessionHash(window.location.hash)
  if (!id) {
    if (readHash(window.location.hash) !== null) {
      reportError("Couldn't join this session", 'The link is not complete. Copy it again.')
    }
    return null
  }
  if (!LIVE_URL) {
    reportError("Couldn't join this session", 'This site has no server for live sessions.')
    return null
  }
  try {
    const { openInvitation } = await import('./session')
    return await openInvitation(id)
  } catch (error) {
    console.error(error)
    reportError("Couldn't join this session", 'A part of the page did not load. Reload it to try again.')
    return null
  }
}
