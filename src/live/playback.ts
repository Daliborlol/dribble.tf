import { clamp } from 'lodash'

import { toDemoTick, toPlaybackTick } from '@board/scene'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { applyTransportAction } from '@zus/actions'
import { getState, useInstance } from '@zus/store'
import { transport, type TransportChange } from '@zus/transport'

import { playbackHold } from './hooks'
import type { Playback, PlaybackChange } from './shared/protocol'
import { selectIsDriver, useLive } from './store'

//
// ─── SHARED PLAYBACK ────────────────────────────────────────────────────────────
//
// The shared playback is a point on the server's clock: at the time `at` the demo was at `tick`,
// and it has gone on at `speed` since. Everyone works out the tick from it, the one who drives
// too. Being a little off is made up for by running a little faster or slower, which nobody sees;
// only a large gap is jumped.
//
// What the user does with the transport comes through the gate: from the one who drives it goes to
// everyone, from anyone else it takes this screen off the shared playback.
//

const CHECK_MS = 200
/** Off by less than this is left alone, off by more than JUMP_MS is jumped. */
const CLOSE_MS = 40
const JUMP_MS = 1000
/** The most the speed changes to catch up, and how far off that takes. */
const MAX_RATE = 0.08
const FULL_RATE_MS = 160
/** After a jump the loop needs a moment before its tick says anything. */
const SETTLE_MS = 400
/** A drag on the timeline seeks many times a second; the others get this many ms between two of them. */
const SEND_MS = 60

type Link = {
  /** The server's clock, in ms. */
  now: () => number
  send: (change: PlaybackChange) => void
  /** This person goes off the shared playback, or comes back. */
  setSynced: (isSynced: boolean) => void
}

let link: Link | null = null
let shared: Playback | null = null
let settledAt = 0
let timer: ReturnType<typeof setInterval> | undefined

// One's own changes on their way: until the last one has come back, older answers of the server are out of date
let waiting = 0
let unsent: PlaybackChange | null = null
let sendTimer: ReturnType<typeof setTimeout> | undefined
let sentAt = 0

/** The demo on screen, when it is the one of the session. */
const sessionDemo = () => {
  const demo = useInstance.getState().parsedDemo
  const { source } = useLive.getState()
  if (!demo || source?.kind !== 'demo') return null
  return getDemoBookmarksKey(demo) === source.demo ? demo : null
}

/** Where the demo should be now, as a playback tick with its fraction. Null when there is nothing to go by. */
const target = (): { tick: number; playing: boolean; speed: number } | null => {
  const demo = sessionDemo()
  if (!demo || !link || !shared || shared.source !== useLive.getState().sourceRev) return null
  const { maxTicks } = getState().playback
  const { playing, speed, at } = shared
  const seconds = playing ? Math.max(0, link.now() - at) / 1000 : 0
  const tick = toPlaybackTick(demo, shared.tick + (seconds / demo.intervalPerTick) * speed)
  // At the end the loop pauses by itself; asking it to play on would start a fight
  if (tick >= maxTicks) return { tick: maxTicks, playing: false, speed }
  return { tick: Math.max(1, tick), playing, speed }
}

const align = (mustJump = false) => {
  transport.rate = 1
  if (!useLive.getState().isSynced || playbackHold.isHeld) return
  const goal = target()
  if (!goal) return

  const { playback } = getState()
  const { playing, speed } = goal
  if (!playing) {
    applyTransportAction({ playing, speed, tick: Math.round(goal.tick) })
    return
  }

  const now = performance.now()
  const local = playback.tick + useInstance.getState().frameProgress
  const offMs = ((goal.tick - local) * playback.intervalPerTick * 1000) / speed
  const isOther = !playback.playing || playback.speed !== speed
  if (mustJump || isOther || (Math.abs(offMs) > JUMP_MS && now - settledAt > SETTLE_MS)) {
    settledAt = now
    applyTransportAction({ playing, speed, tick: Math.round(goal.tick) })
    return
  }
  if (Math.abs(offMs) < CLOSE_MS) return
  transport.rate = 1 + clamp(offMs / FULL_RATE_MS, -1, 1) * MAX_RATE
}

//
// ─── WHAT THE USER DOES ─────────────────────────────────────────────────────────
//

const sendSoon = (change: PlaybackChange) => {
  unsent = change
  if (sendTimer) return
  const wait = Math.max(0, SEND_MS - (performance.now() - sentAt))
  sendTimer = setTimeout(sendNow, wait)
}

const sendNow = () => {
  clearTimeout(sendTimer)
  sendTimer = undefined
  if (!unsent || !link) return
  waiting++
  sentAt = performance.now()
  link.send(unsent)
  unsent = null
}

/** Makes what is on this screen the shared playback, with `change` applied. Only for the one who drives. */
const share = (change: TransportChange = {}) => {
  const demo = sessionDemo()
  if (!demo || !link) return
  const { playback } = getState()
  const { playing, speed, tick } = { ...playback, ...change }
  const next: PlaybackChange = {
    source: useLive.getState().sourceRev,
    playing,
    speed,
    tick: Math.max(0, toDemoTick(demo, tick)),
  }
  shared = { ...next, at: link.now() }
  sendSoon(next)
}

const gate = (change: TransportChange): boolean => {
  const live = useLive.getState()
  if (selectIsDriver(live)) share(change)
  else if (live.isSynced && sessionDemo()) link?.setSynced(false)
  return true
}

/** Back to the shared playback after playing or searching on one's own. */
export const syncAgain = () => {
  if (useLive.getState().isSynced) return
  link?.setSynced(true)
  align(true)
}

//
// ─── WHAT THE SESSION DOES ──────────────────────────────────────────────────────
//

const onVisible = () => {
  // The loop stands still in a hidden tab
  if (document.visibilityState === 'visible') align(true)
}

export const startPlaybackSync = (next: Link) => {
  link = next
  transport.gate = gate
  playbackHold.set = isHeld => {
    playbackHold.isHeld = isHeld
    if (!useLive.getState().isSynced) return
    if (isHeld) {
      transport.rate = 1
      applyTransportAction({ playing: false })
    } else {
      align(true)
    }
  }
  clearInterval(timer)
  timer = setInterval(() => align(), CHECK_MS)
  document.addEventListener('visibilitychange', onVisible)
}

export const stopPlaybackSync = () => {
  link = null
  shared = null
  waiting = 0
  unsent = null
  clearTimeout(sendTimer)
  sendTimer = undefined
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
  transport.gate = undefined
  transport.rate = 1
  playbackHold.set = undefined
  playbackHold.isHeld = false
}

/** The playback of the session, after joining, coming back or another demo. */
export const resetSharedPlayback = (playback: Playback | null) => {
  waiting = 0
  shared = playback
  align(true)
}

/** A change of the playback that the server tells everyone of. */
export const receivePlayback = (playback: Playback, isOwn: boolean) => {
  if (isOwn) waiting = Math.max(0, waiting - 1)
  if (waiting > 0 || (isOwn && unsent)) return
  shared = playback
  if (!isOwn) align()
}

/** The demo is on screen now: go where the others are. */
export const alignPlayback = () => align(true)

/** Everyone to where this screen is. After a demo has loaded it stands still, because the others are still loading. */
export const sharePlayback = () => {
  if (selectIsDriver(useLive.getState())) share()
}
