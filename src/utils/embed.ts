import axios from 'axios'

import { beginDemoLoad, downloadFileAction, openDemoFileAction, restoreBoard } from '@zus/actions'
import { replaceDemoPageUrl } from '@utils/matchLink'
import { clearNotice, reportError, showStatus } from '@utils/notice'
import { getLeftTick, readRecentDemo } from '@utils/recentDemos'

//
// ─── LOADING A DEMO FROM THE URL ────────────────────────────────────────────────
//
// Lets a demo be opened by link instead of only by drag-and-drop:
//
//   /?demo=693769                       a demos.tf id, resolved via their public API
//   /?demoUrl=https://…/foo.dem         a direct .dem URL, on any host that allows CORS
//   …&map=koth_product_final            optional, with ?demoUrl=: the demo's map, so the scene
//                                        loads it while the demo downloads
//   …&tick=1000                         optional tick to seek to once loaded
//
// Without a tick a link starts the demo at its beginning. A reload of the page goes on where playback was left, when the
// demo is one of the recent demos.
//
// This makes dribble.tf linkable from anywhere a demo is referenced — match pages,
// forum posts, Discord — and is what an <iframe> embed needs to say which demo to show.
//
// The demo is fetched by the visitor's browser; demos.tf serves
// `access-control-allow-origin: *`, so no proxy is involved.
//

const DEMOS_TF_API = 'https://api.demos.tf/demos'

// Only for the lookup, which the page waits for before it boots. A download may take as long as it needs.
const LOOKUP_TIMEOUT_MS = 15000

// ?demoUrl= takes any http(s) link, there is no list of allowed hosts. The visitor's browser fetches it like any
// other page would: without credentials and under CORS, so a host has to opt in before its files can be read. The
// file is checked to be a SourceTV demo before it is parsed.
const isFetchableUrl = (url: string): boolean => {
  try {
    const { protocol, username, password } = new URL(url, window.location.origin)
    return (protocol === 'https:' || protocol === 'http:') && !username && !password
  } catch {
    return false
  }
}

const getFileName = (url: string): string => {
  const name = url.split(/[?#]/)[0].split('/').pop() || 'demo.dem'
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/** The same page again and not a link someone followed: a reload, back, or a tab the phone had closed for its memory. */
const isPageRestored = (): boolean => {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  return navigation?.type === 'reload' || navigation?.type === 'back_forward'
}

/** Why a request failed, in words someone can act on. */
const describeRequestError = (error: unknown, url: string): string => {
  const host = new URL(url, window.location.origin).hostname

  if (axios.isAxiosError(error)) {
    const status = error.response?.status
    if (status === 404) return `${host} has no file at that link.`
    if (status) return `${host} answered with an error (${status}).`
    if (error.code === 'ERR_NETWORK') {
      return `The connection to ${host} failed. You or the site may be offline, or it may not let other sites load its files.`
    }
  }

  return error instanceof Error && error.message ? error.message : 'The download failed.'
}

export interface UrlDemoRequest {
  url: string
  name: string
  /** Map the demo was played on, when known up front — see resolveUrlDemoAction. */
  map?: string
  tick: number
  demoId?: string
  /** The sample is always one click away, so it takes no place in the recent demos. */
  isSample?: boolean
}

const reportUrlDemoError = (message: string, demoId?: string) =>
  reportError(
    "Couldn't load this demo",
    message,
    demoId ? { href: `https://demos.tf/${demoId}`, label: 'View on demos.tf' } : undefined
  )

/**
 * Phase 1 — work out WHAT to load, without downloading it yet.
 *
 * Split from the download deliberately: the demos.tf record names the map, and knowing it
 * before the scene boots lets App load that map's geometry straight away. Otherwise the
 * viewer downloads the default map's (multi-MB) model first and throws it away the moment
 * the demo finishes parsing.
 *
 * Resolves to null when no demo was requested, so the normal drag-and-drop flow is untouched.
 */
export const resolveUrlDemoAction = async (): Promise<UrlDemoRequest | null> => {
  const params = new URLSearchParams(window.location.search)
  return resolveDemoAction({
    demoId: params.get('demo'),
    demoUrl: params.get('demoUrl'),
    map: params.get('map'),
    tick: Number(params.get('tick')) || 0,
  })
}

/** The same for a demo named by a live session instead of the page's address. */
export const resolveDemoAction = async ({
  demoId,
  demoUrl: explicitUrl,
  map,
  tick = 0,
}: {
  demoId?: string | null
  demoUrl?: string | null
  map?: string | null
  tick?: number
}): Promise<UrlDemoRequest | null> => {
  if (!demoId && !explicitUrl) return null

  let request: UrlDemoRequest

  if (demoId) {
    const lookupUrl = `${DEMOS_TF_API}/${encodeURIComponent(demoId)}`

    try {
      showStatus('Looking up demo ...')

      // demos.tf's API is public, keyless and CORS-open. The record also carries the
      // original filename, which reads better in the download overlay than the hashed
      // storage path, plus the map name we want for the head start above.
      const { data } = await axios.get(lookupUrl, {
        responseType: 'json',
        timeout: LOOKUP_TIMEOUT_MS,
        timeoutErrorMessage: 'demos.tf did not answer in time.',
      })

      if (!data?.url) throw new Error(`demos.tf has no file for demo ${demoId}.`)

      request = { url: data.url, name: data.name ?? `${demoId}.dem`, map: data.map, tick, demoId }
      clearNotice()
    } catch (error) {
      console.error('[url-demo] failed to look up demo', error)
      const notFound = axios.isAxiosError(error) && error.response?.status === 404
      reportUrlDemoError(
        notFound ? `demos.tf has no demo ${demoId}.` : describeRequestError(error, lookupUrl),
        demoId
      )
      return null
    }
  } else {
    // A plain file has no record that names its map, so the linking page can (?map=)
    const url = explicitUrl as string
    request = { url, name: getFileName(url), map: map?.trim() || undefined, tick }
  }

  if (!isFetchableUrl(request.url)) {
    reportUrlDemoError('That is not a web link to a demo.', request.demoId)
    return null
  }

  return request
}

/**
 * Phase 2 — download and parse. Must run after the viewer has mounted, so the existing
 * download progress overlay is on screen for what is often a 50MB+ transfer.
 *
 * Returns the tick to seek to, which the caller applies once the scene is up. Null when the load
 * failed, or when the user picked another demo or map meanwhile.
 */
export const loadUrlDemoAction = async (
  request: UrlDemoRequest,
  load: AbortSignal = beginDemoLoad()
): Promise<{ tick: number } | null> => {
  let fileBuffer: ArrayBuffer
  clearNotice()

  // A demos.tf file never changes, unlike the one behind another link
  const kept = request.demoId
    ? await readRecentDemo({ demoId: request.demoId }).catch(error => {
        console.error(error)
        return undefined
      })
    : undefined
  if (load.aborted) return null

  try {
    fileBuffer =
      kept?.buffer ??
      (await downloadFileAction({ type: 'demo', url: request.url, name: request.name }, load))
  } catch (error) {
    if (load.aborted) return null
    console.error('[url-demo] failed to download demo', error)
    reportUrlDemoError(describeRequestError(error, request.url), request.demoId)
    restoreBoard()
    return null
  }

  const link = request.demoId ? { demoId: request.demoId } : { demoUrl: request.url }
  const demo = await openDemoFileAction(
    fileBuffer,
    load,
    request.isSample
      ? { name: request.name, isSample: true, isTemporary: true }
      : { name: request.name, ...link, file: kept?.file }
  )
  if (!demo) return null
  if (request.isSample) replaceDemoPageUrl()

  const tick = request.tick || (isPageRestored() && (await getLeftTick(demo))) || 0
  return load.aborted ? null : { tick }
}
