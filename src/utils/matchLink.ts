//
// ─── OPENING A DEMO FROM A LINK ─────────────────────────────────────────────────
//
// What someone types into the About panel's link box or pastes on the page, turned into the URL
// a shared link would use (?demo= / ?demoUrl= from @utils/embed). Opening it reloads into that
// URL, so the map loads first and the address bar is shareable.
//
// A demos.tf page is looked up through its API. Every other web link is fetched as a demo, which
// @utils/embed checks really is one before parsing it.
//

export type MatchLink = { param: 'demo' | 'demoUrl'; value: string } | { error: string }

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

  if (/^(www\.)?demos\.tf$/i.test(url.hostname)) {
    const id = url.pathname.match(/^\/(?:viewer\/)?(\d+)\/?$/)?.[1]
    if (id) return { param: 'demo', value: id }
  }

  return { param: 'demoUrl', value: url.href }
}

const go = ({ param, value }: { param: string; value: string }) => {
  const url = new URL(window.location.href)
  // Everything about the demo goes; flags such as ?assets=off stay
  for (const name of ['demo', 'demoUrl', 'map', 'tick']) url.searchParams.delete(name)
  url.searchParams.set(param, value)
  url.hash = ''
  window.location.assign(url.href)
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
 * that are clearly a demo count (a demos.tf page or a .dem file), so pasting anything else does nothing.
 */
export const openPastedMatchLink = (event: ClipboardEvent) => {
  const target = event.target as HTMLElement | null
  if (target?.closest?.('input, textarea, [contenteditable="true"]')) return

  const text = (event.clipboardData?.getData('text') ?? '').trim()
  if (/^\d+$/.test(text)) return

  const link = parseMatchLink(text)
  if ('error' in link) return
  if (link.param === 'demoUrl' && !/\.dem$/i.test(new URL(link.value).pathname)) return

  event.preventDefault()
  go(link)
}
