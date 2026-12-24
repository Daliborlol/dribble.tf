import axios from 'axios'

import { getDemoBookmarksKey } from '@utils/bookmarks'
import { demoSourceOf } from '@utils/demoSource'
import { loadUrlDemoAction, resolveDemoAction } from '@utils/embed'
import type { DemoLink } from '@utils/matchLink'
import { getAsset } from '@utils/misc'
import { clearNotice, reportError } from '@utils/notice'
import { parseSetupHash } from '@utils/setups'
import {
  applyTransportAction,
  beginDemoLoad,
  downloadFileAction,
  forgetBoard,
  loadEmptySceneMapAction,
  goToTickAction,
  openDemoFileAction,
  restoreBoard,
} from '@zus/actions'
import { getState, useInstance, useStore } from '@zus/store'

import { liveHttpUrl } from './config'
import { linkHook, pickGuard } from './hooks'
import { parseSessionHash } from './link'
import { alignPlayback, sharePlayback } from './playback'
import { demoFilePath, parseWebUrl, type DemoOrigin, type LoadState, type SessionSource } from './shared/protocol'
import { selectDriver, selectIsDriver, showToast, useLive } from './store'

//
// ─── WHAT IS ON SCREEN ──────────────────────────────────────────────────────────
//
// The one who drives picks the demo or map. Their viewer says what it has loaded, and the others'
// viewers load the same: from demos.tf or its link, or the file through the session's server.
//

type Link = {
  announce: (source: SessionSource) => void
  setLoad: (load: LoadState) => void
}

const SAMPLE_PATH = '/samples/i52_snakewater_gc.dem'
/** How often one's file is offered again after an upload that failed. */
const MAX_OFFERS = 3
const FILE_TRIES = 3
const PROGRESS_MS = 1000
/** How long the server's own word about a broken upload may take. */
const UPLOAD_NEWS_MS = 1500

let link: Link | null = null
let unsubscribe: (() => void)[] = []
/** The source being loaded for the session: what changes on screen meanwhile is not the user's pick. */
let applying: number | null = null
/** Something was picked that the session has not answered yet, as when the connection is down. */
let isUnheard = false
let upload: AbortController | undefined
let offers = { demo: '', count: 0 }

/** Where others can get the demo on screen. */
const originOf = (): DemoOrigin => {
  const demo = useInstance.getState().parsedDemo
  const source = demo && demoSourceOf(demo)
  if (!source) return { kind: 'none', reason: 'unknown' }
  if (source.isSample) return { kind: 'sample' }
  if (source.demoId) return { kind: 'demosTf', id: source.demoId }
  const url = source.demoUrl && parseWebUrl(new URL(source.demoUrl, window.location.href).href)
  if (url) return { kind: 'link', url }
  if (source.file) return { kind: 'file', fileId: '', size: source.file.size, ready: false }
  return { kind: 'none', reason: 'unknown' }
}

const ownSource = (): SessionSource => {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return { kind: 'map', map: getState().scene.map }
  return {
    kind: 'demo',
    map: demo.header.map,
    name: demoSourceOf(demo)?.name ?? `${demo.header.map}.dem`,
    demo: getDemoBookmarksKey(demo),
    origin: originOf(),
  }
}

/** Whether this screen shows it already. */
const isOnScreen = (source: SessionSource) => {
  const demo = useInstance.getState().parsedDemo
  if (source.kind === 'map') return !demo && getState().scene.map === source.map
  return !!demo && getDemoBookmarksKey(demo) === source.demo
}

//
// ─── THE ONE WHO DRIVES ─────────────────────────────────────────────────────────
//

/** Something else is on screen: when this person drives and picked it, everyone gets it. */
const onScene = () => {
  const live = useLive.getState()
  if (!link || applying !== null || !selectIsDriver(live)) return
  // The map of a demo that is still being read comes before the demo
  if (getState().parser.status === 'loading') return
  if (live.source && isOnScreen(live.source)) {
    isUnheard = false
    return
  }
  // The others still have to load it
  applyTransportAction({ playing: false })
  announceSource()
}

/** Says what is on screen, as when a session starts with it. */
export const announceSource = () => {
  if (!link) return
  isUnheard = true
  link.announce(ownSource())
}

/** After a reconnect: what was picked meanwhile, or a file that did not get through before the connection broke. */
export const offerAgain = () => {
  if (isUnheard) onScene()
  const { source } = useLive.getState()
  if (source?.kind !== 'demo' || !isOnScreen(source) || upload) return
  const isMissing = source.origin.kind === 'none' || (source.origin.kind === 'file' && !source.origin.ready)
  if (isMissing && originOf().kind !== 'none') announceSource()
}

const uploadDemo = async (sessionId: string, fileId: string, token: string) => {
  const demo = useInstance.getState().parsedDemo
  const file = demo && demoSourceOf(demo)?.file
  if (!file) return
  upload?.abort()
  const controller = (upload = new AbortController())
  useLive.setState({ upload: 0 })
  try {
    await axios.put(liveHttpUrl(demoFilePath(sessionId, fileId)), file, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
      onUploadProgress: ({ progress = 0 }) => {
        const percent = Math.round(progress * 100)
        if (upload === controller && useLive.getState().upload !== percent) useLive.setState({ upload: percent })
      },
    })
  } catch (error) {
    if (controller.signal.aborted) return
    console.error('[live] the demo file did not get to the server', error)
    // The server has told everyone when it saw the upload break. Of one that something in between refused, such as a
    // proxy with a limit of its own, it knows nothing.
    setTimeout(() => {
      const { source } = useLive.getState()
      if (source?.kind === 'demo' && source.origin.kind === 'file' && source.origin.fileId === fileId) {
        offerAgainOrGiveUp(source)
      }
    }, UPLOAD_NEWS_MS)
  } finally {
    if (upload === controller) {
      upload = undefined
      useLive.setState({ upload: undefined })
    }
  }
}

/** After an upload that failed: a few tries, then the others are told that the file is not coming. */
const offerAgainOrGiveUp = (source: Extract<SessionSource, { kind: 'demo' }>) => {
  if (!isOnScreen(source)) return
  offers = { demo: source.demo, count: offers.demo === source.demo ? offers.count + 1 : 1 }
  if (offers.count < MAX_OFFERS) return announceSource()
  if (source.origin.kind !== 'none') {
    link?.announce({ ...source, origin: { kind: 'none', reason: 'failed' } })
    return // and the answer to that shows the message
  }
  reportNoFile('It did not get to the server.')
}

const reportNoFile = (why: string) =>
  reportError(
    "The others can't get this demo",
    `${why} They can open the same file themselves, or you can open it from demos.tf.`
  )

/** The answer to one's own announcement. */
const onOwnSource = (source: SessionSource, token: string | undefined, isNew: boolean) => {
  if (source.kind !== 'demo') return
  const { origin } = source
  const { sessionId } = useLive.getState()
  if (origin.kind === 'file' && token && sessionId) void uploadDemo(sessionId, origin.fileId, token)
  if (isNew) sharePlayback()

  if (origin.kind !== 'none' || originOf().kind === 'none') return
  const { demoBytes } = useLive.getState()
  if (origin.reason === 'tooLarge') {
    reportNoFile(
      demoBytes > 0
        ? `This server takes files up to ${Math.floor(demoBytes / 1024 / 1024)} MB.`
        : 'This server passes on no demo files.'
    )
  } else if (origin.reason === 'full') reportNoFile('The server has no room for it.')
  else offerAgainOrGiveUp(source)
}

//
// ─── EVERYONE ELSE ──────────────────────────────────────────────────────────────
//

const loadDemoFile = async (source: Extract<SessionSource, { kind: 'demo' }>, fileId: string, load: AbortSignal) => {
  const { sessionId } = useLive.getState()
  if (!sessionId) return
  const url = liveHttpUrl(demoFilePath(sessionId, fileId))
  for (let attempt = 1; ; attempt++) {
    try {
      const buffer = await downloadFileAction({ type: 'demo', name: source.name, url }, load)
      await openDemoFileAction(buffer, load, { name: source.name, isTemporary: true })
      return
    } catch (error) {
      if (load.aborted) return
      console.error('[live] the demo file did not arrive', error)
      const current = useLive.getState().source
      const isGone = current?.kind !== 'demo' || current.origin.kind !== 'file'
      if (isGone) return // whoever drives is told, and offers it again
      if (attempt >= FILE_TRIES) {
        reportError(
          "Couldn't load this demo",
          'The file did not arrive from the session. Reload the page to try again.'
        )
        return
      }
      await new Promise(resolve => setTimeout(resolve, 1500 * attempt))
    }
  }
}

const loadDemo = async (source: Extract<SessionSource, { kind: 'demo' }>) => {
  const { origin, map, name } = source
  const load = beginDemoLoad()
  // The map while the demo is still on its way
  if (getState().scene.map !== map || useInstance.getState().parsedDemo) {
    await loadEmptySceneMapAction(map, { keepDemoLoad: true, quiet: true, load })
  }
  if (load.aborted) return
  // When the demo does not come, this map stays: the others draw on it
  forgetBoard()

  switch (origin.kind) {
    case 'file':
      return loadDemoFile(source, origin.fileId, load)

    case 'sample':
      await loadUrlDemoAction({ url: getAsset(SAMPLE_PATH), name, tick: 1, isSample: true }, load)
      return

    case 'demosTf':
    case 'link': {
      const request = await resolveDemoAction(
        origin.kind === 'demosTf' ? { demoId: origin.id, tick: 1 } : { demoUrl: origin.url, map, tick: 1 }
      )
      if (request && !load.aborted) await loadUrlDemoAction(request, load)
      return
    }

    case 'none': {
      const live = useLive.getState()
      if (selectIsDriver(live)) {
        reportError(
          'The demo is needed once more',
          `The session has no copy of ${name}. Open the file again, and everyone gets it.`
        )
        return
      }
      const driver = selectDriver(live)?.name ?? 'The host'
      reportError(
        'This demo has to come from you',
        `${driver} has it from a file that this server cannot pass on. Drop the same file (${name}) here to watch along.`
      )
    }
  }
}

let reported: LoadState = { state: 'ready' }
const reportLoad = (load: LoadState) => {
  if (load.state === reported.state && load.progress === reported.progress) return
  reported = load
  link?.setLoad(load)
}
/** After a reconnect the server has forgotten it. */
export const reportLoadAgain = () => link?.setLoad(reported)

/** Percent of the download, for the list of people. */
const readProgress = (): number | undefined => {
  for (const { type, status, progress } of getState().downloads.values()) {
    if (type === 'demo' && status === 'loading') return Math.round(progress)
  }
  return undefined
}

/** Shows what the session shows. Resolves once it is on screen or has failed. */
const applySource = async (source: SessionSource, rev: number) => {
  // That was about the one before
  clearNotice()
  if (isOnScreen(source)) {
    if (applying !== null) beginDemoLoad() // stops the load of the one before
    applying = null
    forgetBoard()
    reportLoad({ state: 'ready' })
    alignPlayback()
    return
  }

  applying = rev
  reportLoad({ state: 'loading' })
  const timer = setInterval(() => {
    if (applying === rev) reportLoad({ state: 'loading', progress: readProgress() })
  }, PROGRESS_MS)
  try {
    if (source.kind === 'map') await loadEmptySceneMapAction(source.map)
    else await loadDemo(source)
  } finally {
    clearInterval(timer)
  }
  if (applying !== rev) return // something newer
  applying = null
  reportLoad({ state: isOnScreen(source) ? 'ready' : 'failed' })
  alignPlayback()
}

/** Back from what this person picked while they drove, and the session never took. */
const dropUnheardPick = () => {
  const live = useLive.getState()
  const { source, sourceRev } = live
  if (!link || applying !== null || !source || selectIsDriver(live)) return
  // One that could not be loaded here would be tried again for ever
  if (reported.state !== 'ready' || isOnScreen(source)) return
  showToast(`${selectDriver(live)?.name ?? 'Someone else'} picks the demo now, so yours was closed`)
  void applySource(source, sourceRev)
}

/** The demo or map of the session, after joining or when it changed. */
export const receiveSource = (
  source: SessionSource,
  rev: number,
  { isOwn, upload: token }: { isOwn: boolean; upload?: string }
) => {
  const { sourceRev, source: before } = useLive.getState()
  const isNew = sourceRev !== rev
  useLive.setState({ source, sourceRev: rev })
  if (isNew) {
    isUnheard = false
    // What the server has just set for this person
    reported = { state: isOwn ? 'ready' : 'loading' }
  }
  if (isOwn) return onOwnSource(source, token, isNew)
  if (!isNew) {
    // The same demo from elsewhere: the upload is through, or it was offered again
    if (reported.state === 'failed' && source.kind === 'demo' && source.origin.kind !== 'none') {
      void applySource(source, rev)
    } else dropUnheardPick()
    return
  }
  useLive.setState({ isSynced: true })
  if (before?.kind === 'demo' && source.kind === 'map') {
    showToast(`${selectDriver(useLive.getState())?.name ?? 'Someone'} closed the demo and opened the map`)
  }
  void applySource(source, rev)
}

/** The user opened something that this session cannot pass on, and has it on screen now. */
const onOwnLoad = () => {
  const { source } = useLive.getState()
  if (!link || applying !== null || !source || selectIsDriver(useLive.getState())) return
  if (isOnScreen(source)) {
    reportLoad({ state: 'ready' })
    alignPlayback()
  } else if (source.kind === 'demo' && source.origin.kind === 'none') {
    if (reported.state === 'ready') reportLoad({ state: 'failed' })
  } else dropUnheardPick()
}

//
// ─── WHO MAY PICK ───────────────────────────────────────────────────────────────
//

const pickReason = (): string | null => {
  const live = useLive.getState()
  if (selectIsDriver(live)) return null
  // The file that the session cannot pass on has to come from the disk of everyone
  if (live.source?.kind === 'demo' && live.source.origin.kind === 'none') return null
  const driver = selectDriver(live)?.name ?? 'The host'
  return `${driver} picks the demo in this session. Leave the session to open something else.`
}

/** A link pasted by the one who drives opens for everyone, without leaving the page. */
const openLink = (demoLink: DemoLink): boolean => {
  const reason = pickReason()
  if (reason) {
    reportError("You can't open this now", reason)
    return true
  }
  const { hash } = 'viewerUrl' in demoLink ? new URL(demoLink.viewerUrl) : { hash: '' }
  if (parseSetupHash(hash)) {
    // As if it had been opened in this tab, but without leaving the page
    window.location.hash = hash
    return true
  }
  const wanted = readDemoLink(demoLink)
  if (!wanted) return false
  void (async () => {
    const load = beginDemoLoad()
    const request = await resolveDemoAction(wanted)
    if (load.aborted) return
    if (!request) return restoreBoard()
    const loaded = await loadUrlDemoAction(request, load)
    // Not loaded.tick: after a reload of the page that can be where an older viewing left the demo
    if (loaded && request.tick) goToTickAction(request.tick)
  })()
  return true
}

/** The demo a link names. Null for another session, which is for the page to open. */
const readDemoLink = (demoLink: DemoLink): Parameters<typeof resolveDemoAction>[0] | null => {
  if ('param' in demoLink) {
    return demoLink.param === 'demo' ? { demoId: demoLink.value } : { demoUrl: demoLink.value }
  }
  const { hash, searchParams } = new URL(demoLink.viewerUrl)
  if (parseSessionHash(hash)) return null
  return {
    demoId: searchParams.get('demo'),
    demoUrl: searchParams.get('demoUrl'),
    map: searchParams.get('map'),
    tick: Number(searchParams.get('tick')) || 0,
  }
}

export const startSourceSync = (next: Link) => {
  link = next
  reported = { state: 'ready' }
  pickGuard.reason = pickReason
  linkHook.open = openLink
  const onChange = () => {
    onScene()
    onOwnLoad()
  }
  unsubscribe = [
    // The scene object is new with every demo and map; the instance store has the new demo before that
    useStore.subscribe((state, previous) => {
      const isNewScene = state.scene.map !== previous.scene.map || state.scene.bounds !== previous.scene.bounds
      const isParsed = state.parser.status !== previous.parser.status
      if (isNewScene || isParsed) queueMicrotask(onChange)
    }),
  ]
}

export const stopSourceSync = () => {
  unsubscribe.forEach(stop => stop())
  unsubscribe = []
  link = null
  applying = null
  isUnheard = false
  upload?.abort()
  upload = undefined
  pickGuard.reason = undefined
  linkHook.open = undefined
}

/** Someone else drives now; their next pick counts. */
export const onDriverChange = (name: string | undefined) => {
  const live = useLive.getState()
  isUnheard = false
  if (selectIsDriver(live)) showToast('You control the playback and the demo now')
  else {
    if (name) showToast(`${name} controls the playback now`)
    dropUnheardPick()
  }
}
