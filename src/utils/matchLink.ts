import { linkHook } from '@live/hooks'
import { parseSessionHash, SESSION_HASH_PARAM } from '@live/link'
import { parseSetupHash } from '@utils/setups'

//
// ─── OPENING A DEMO FROM A LINK ─────────────────────────────────────────────────
//
// What someone types into the About panel's link box or pastes on the page, turned into the URL
// a shared link would use (?demo= / ?demoUrl= from @utils/embed). Opening it reloads into that
// URL, so the map loads first and the address bar is shareable.
//
// A demos.tf page is looked up through its API. A link to this viewer (a demo or a setup someone
// shared) is opened as it is. Every other web link is fetched as a demo, which
// @utils/embed checks really is one before parsing it.
//

export type DemoLink = { param: 'demo' | 'demoUrl'; value: string } | { viewerUrl: string }

export type MatchLink = DemoLink | { error: string }

export const parseMatchLink = (input: string): MatchLink => {
  const text = input.trim()

  // A bare demos.tf id
  if (/^\d+$/.test(text)) return { param: 'demo', value: text }

  // People paste links without the scheme as often as with it
  const href = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`

  let url: URL
  try {
    url = new URL(href)
  } catch {
    return { error: "That doesn't look like a link." }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { error: "That doesn't look like a web link." }
  }
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') {
    return { error: "That doesn't look like a link." }
  }

  // Hosts are compared, not origins, because the scheme may be the one added above
  if (
    url.host === window.location.host &&
    (url.searchParams.has('demo') ||
      url.searchParams.has('demoUrl') ||
      parseSetupHash(url.hash) ||
      parseSessionHash(url.hash))
  ) {
    url.protocol = window.location.protocol
    return { viewerUrl: url.href }
  }

  if (/^(www\.)?demos\.tf$/i.test(url.hostname)) {
    const id = url.pathname.match(/^\/(?:viewer\/)?(\d+)\/?$/)?.[1]
    if (id) return { param: 'demo', value: id }
  }

  return { param: 'demoUrl', value: url.href }
}

/** This page's URL with its demo replaced by a linked one, or taken out when the demo has no link. */
export const getDemoPageUrl = ({ demoId, demoUrl }: { demoId?: string; demoUrl?: string }): string => {
  const url = new URL(window.location.href)
  // Everything about the demo goes; flags such as ?assets=off stay
  for (const name of ['demo', 'demoUrl', 'map', 'tick']) url.searchParams.delete(name)
  if (demoId) url.searchParams.set('demo', demoId)
  else if (demoUrl) url.searchParams.set('demoUrl', demoUrl)
  // In a live session the address goes on naming it
  const sessionId = parseSessionHash(url.hash)
  url.hash = sessionId ? `${SESSION_HASH_PARAM}=${sessionId}` : ''
  return url.href
}

/**
 * Once another demo or map is on screen, the address bar must not name the one before it, nor a setup: a reload, or a tab
 * a phone had closed, would open that, and a copy would share it. A setup link also opens again only when the hash changes.
 */
export const replaceDemoPageUrl = (link: { demoId?: string; demoUrl?: string } = {}) =>
  window.history.replaceState(window.history.state, '', getDemoPageUrl(link))

const go = (link: DemoLink) => {
  // A live session loads it for everyone, without leaving the page
  if (linkHook.open?.(link)) return

  if ('viewerUrl' in link) {
    // Going to the URL the page is at does nothing when it has a hash, as a setup link does
    if (link.viewerUrl === window.location.href) window.location.reload()
    else window.location.assign(link.viewerUrl)
    return
  }

  const { param, value } = link
  window.location.assign(getDemoPageUrl(param === 'demo' ? { demoId: value } : { demoUrl: value }))
}

/** Opens a link from the link box. Returns an error to show, or null once it is on its way. */
export const openMatchLink = (input: string): string | null => {
  const link = parseMatchLink(input)
  if ('error' in link) return link.error
  go(link)
  return null
}

/**
 * 'paste' listener for the window: a link pasted outside a text field opens like one from the link box. Only links
 * that are clearly a demo or setup count (a demos.tf page, a .dem file, a link to this viewer), so pasting anything
 * else does nothing.
 */
export const openPastedMatchLink = (event: ClipboardEvent) => {
  const target = event.target as HTMLElement | null
  if (target?.closest?.('input, textarea, [contenteditable="true"]')) return

  const text = (event.clipboardData?.getData('text') ?? '').trim()
  if (/^\d+$/.test(text)) return

  const link = parseMatchLink(text)
  if ('error' in link) return
  if ('param' in link && link.param === 'demoUrl' && !/\.dem$/i.test(new URL(link.value).pathname))
    return

  event.preventDefault()
  go(link)
}
