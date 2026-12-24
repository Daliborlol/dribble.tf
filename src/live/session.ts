import { addPing, moveLaser } from '@board/drafts'
import { confirmChange, enterSession, leaveSessionBoard, setResend, updateActor } from '@board/edit'
import { currentBoardMap } from '@board/scene'
import { useBoard } from '@board/store'
import { clearNotice, reportError } from '@utils/notice'
import { toggleUIPanelAction } from '@zus/actions'
import { useInstance } from '@zus/store'

import { liveHttpUrl } from './config'
import { LiveConnection } from './connection'
import { dropDraftsOf, receiveDraft, receiveDraftEnd, startDraftSync, stopDraftSync } from './draftSync'
import { followPerson, startFollowSync, stopFollowing, stopFollowingLeaver } from './follow'
import { readIdentity, readToken, saveIdentity, saveToken, type Identity } from './identity'
import { buildSessionUrl, showSessionInAddress } from './link'
import { resendOwnPose, startOwnPose, stopOwnPose } from './ownPose'
import { receivePlayback, resetSharedPlayback, startPlaybackSync, stopPlaybackSync } from './playback'
import { addPose, poses } from './presence'
import { isRecord, type BoardActor, type BoardOp } from './shared/board'
import {
  isSessionId,
  isToken,
  parseSource,
  type HostAction,
  type Person,
  type Room,
  type ServerMessage,
} from './shared/protocol'
import {
  announceSource,
  offerAgain,
  onDriverChange,
  receiveSource,
  reportLoadAgain,
  startSourceSync,
  stopSourceSync,
} from './source'
import {
  getPerson,
  isInSession,
  OFF_STATE,
  selectIsDriver,
  selectIsHost,
  showToast,
  useLive,
  type EndReason,
} from './store'

//
// ─── THE SESSION ────────────────────────────────────────────────────────────────
//
// Joining and leaving, and handing every message to the part of the viewer it is for. There is
// one session at a time.
//

type Welcome = Extract<ServerMessage, { t: 'welcome' }>
type Update = Exclude<ServerMessage, { t: 'welcome' | 'time' | 'bye' }>

/** How long everyone has to say no when someone asks them to their view. */
const GATHER_MS = 3000
const REQUEST_TIMEOUT_MS = 10_000
const WRONG_SITE = 'The session server does not take this site. Whoever runs it has to add the address.'

/** One for as long as the page is open, see LiveConnection. */
const page = [...crypto.getRandomValues(new Uint8Array(24))].map(byte => byte.toString(16).padStart(2, '0')).join('')

let connection: LiveConnection | undefined
/** Everything this person drew before goes into the session they start. */
let isStarting = false
/** The number of the last change to the board. */
let opNumber = 0
let gatherTimer: ReturnType<typeof setTimeout> | undefined
/** Asked for while an older request may still be on its way. */
let requests = 0

const request = async (path: string, init?: RequestInit): Promise<Response> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(liveHttpUrl(path), { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

//
// ─── COMING IN ──────────────────────────────────────────────────────────────────
//

/** Starts a session with what is on screen, and joins it as its host. */
export const startSession = async (who: Identity): Promise<void> => {
  if (useLive.getState().status !== 'off') return
  clearNotice()
  const attempt = ++requests
  useLive.setState({ ...OFF_STATE, status: 'joining' })
  try {
    const response = await request('/sessions', { method: 'POST' })
    const answer: unknown = response.ok ? await response.json() : null
    const problem: unknown = response.ok ? null : await response.json().catch(() => null)
    if (attempt !== requests) return
    if (!isRecord(answer) || !isSessionId(answer.session) || !isToken(answer.token)) {
      useLive.setState(OFF_STATE)
      reportError(
        "Couldn't start a session",
        response.status === 429
          ? 'Too many sessions were started from here. Try again in a few minutes.'
          : response.status === 403
            ? WRONG_SITE
            : isRecord(problem) && problem.error === 'full'
              ? 'The server has no room for another session right now.'
              : 'The session server has a problem. Whoever runs it finds more in its log.'
      )
      return
    }
    await saveToken(answer.session, answer.token)
    if (attempt !== requests) return
    isStarting = true
    await connect(answer.session, who, answer.token)
  } catch (error) {
    if (attempt !== requests) return
    console.error(error)
    useLive.setState(OFF_STATE)
    reportError("Couldn't start a session", 'The session server does not answer. Try again in a moment.')
  }
}

/**
 * A session link was opened. Someone who has been there before goes straight in again, as after a reload; anyone else is
 * asked for a name. Resolves with the map to start with, or with null when there is no such session.
 */
export const openInvitation = async (sessionId: string): Promise<{ map?: string } | null> => {
  const live = useLive.getState()
  if (live.sessionId === sessionId || live.invitation?.sessionId === sessionId) return {}
  if (isInSession(live)) leaveSession()
  clearNotice()

  const { leftSessionId } = live
  const attempt = ++requests
  useLive.setState({ ...OFF_STATE, status: 'joining' })
  try {
    const [response, token, known] = await Promise.all([
      request(`/sessions/${sessionId}`),
      readToken(sessionId),
      readIdentity(),
    ])
    const summary: unknown = response.ok ? await response.json() : null
    if (attempt !== requests) return null
    if (!isRecord(summary)) {
      useLive.setState(OFF_STATE)
      showSessionInAddress(null)
      reportError(
        "Couldn't join this session",
        response.status === 404
          ? 'It does not exist any more. Sessions are deleted some time after the last visit.'
          : response.status === 403
            ? WRONG_SITE
            : 'The session server had a problem. Try the link again in a moment.'
      )
      return null
    }

    const source = parseSource(summary.source)
    const start = source ? { map: source.map } : {}
    if (token && known.name) {
      void connect(sessionId, { name: known.name, color: known.color }, token)
      return start
    }
    // Someone who was there before still gets in; for anyone new there is no use in asking for a name
    if (!token && (summary.closed === true || summary.full === true)) {
      useLive.setState({ ...OFF_STATE, ended: summary.closed === true ? 'closed' : 'full' })
      showSessionInAddress(null)
      return start
    }
    useLive.setState({
      invitation: {
        sessionId,
        host: typeof summary.host === 'string' ? summary.host : null,
        people: typeof summary.people === 'number' ? summary.people : 0,
      },
    })
    return start
  } catch (error) {
    if (attempt !== requests) return null
    console.error(error)
    useLive.setState({ ...OFF_STATE, leftSessionId })
    reportError(
      "Couldn't join this session",
      `The session server does not answer. ${leftSessionId ? 'Try again in a moment.' : 'Reload the page to try again.'}`
    )
    return null
  }
}

/** Joins the session of the link that was opened (useLive.invitation). */
export const joinInvitation = async (who: Identity): Promise<void> => {
  const { invitation } = useLive.getState()
  if (!invitation) return
  await connect(invitation.sessionId, who, await readToken(invitation.sessionId))
}

export const declineInvitation = () => {
  if (!useLive.getState().invitation) return
  requests++
  useLive.setState(OFF_STATE)
  showSessionInAddress(null)
}

const connect = async (sessionId: string, who: Identity, token?: string) => {
  useLive.setState({ ...OFF_STATE, status: 'joining', sessionId })
  // The About panel is open at the start, and nobody is here to read it
  void toggleUIPanelAction('About', false)
  void saveIdentity(who)
  connection?.close()
  opNumber = 0
  connection = new LiveConnection({ session: sessionId, name: who.name, color: who.color, token }, page, {
    onWelcome,
    onMessage,
    onLost: () => useLive.setState({ status: 'reconnecting' }),
    onEnd,
  })
}

const sendOp = (op: BoardOp) => {
  opNumber++
  connection?.send({ t: 'op', n: opNumber, op })
  return opNumber
}

const actorOf = (selfId: string, room: Room, self: Person | undefined): BoardActor => {
  const isHost = room.hostId === selfId
  return { id: selfId, isHost, canDraw: isHost || (!room.drawLocked && self?.canDraw !== false) }
}

const onWelcome = (welcome: Welcome) => {
  if (!connection) return
  const { you, token, room, people, source, sourceRev, playback, elements, seen } = welcome
  const isFirst = useLive.getState().status === 'joining'
  const self = people.find(({ id }) => id === you)
  const { sessionId } = useLive.getState()
  if (!sessionId) return

  const before = useLive.getState()
  useLive.setState({
    status: 'online',
    selfId: you,
    room,
    people,
    demoBytes: welcome.demoBytes,
    keepDays: welcome.keepDays,
    ...(isFirst ? { isSynced: true, invitation: undefined } : {}),
  })
  void saveToken(sessionId, token)

  poses.clear()
  welcome.poses.forEach(([id, pose]) => addPose(id, pose))
  resendOwnPose()

  opNumber = Math.max(opNumber, seen)
  const actor = actorOf(you, room, self)
  enterSession({ actor, send: sendOp }, elements, seen, { bring: isStarting })
  updateRights()

  if (isFirst) {
    showSessionInAddress(sessionId)
    startParts()
    // One's own colour is the first pen, so that everyone can tell the drawings apart
    if (self) useBoard.setState({ color: self.color })
  }
  isStarting = false

  if (source) {
    const isDriver = room.driverId === you
    const isKnown = before.source !== null && before.sourceRev === sourceRev
    receiveSource(source, sourceRev, { isOwn: isDriver && isKnown })
    if (!isFirst) reportLoadAgain()
    if (isDriver) offerAgain()
  } else if (room.driverId === you) {
    announceSource()
  }
  resetSharedPlayback(playback)

  // The server has forgotten what this screen does
  const { isSynced, followingId } = useLive.getState()
  if (!isFirst && (!isSynced || followingId)) {
    connection.send({ t: 'status', synced: isSynced, following: followingId ?? null })
  }
  if (followingId && !getPerson(followingId)) stopFollowingLeaver(followingId)
}

/** The parts of the viewer that take part in a session. */
const startParts = () => {
  const send = (message: Parameters<LiveConnection['send']>[0]) => connection?.send(message) ?? false
  setResend((op, n) => send({ t: 'op', n, op }))
  startPlaybackSync({
    now: () => connection?.now() ?? 0,
    send: playback => send({ t: 'playback', playback }),
    setSynced: isSynced => {
      useLive.setState({ isSynced })
      send({ t: 'status', synced: isSynced })
    },
  })
  startSourceSync({
    announce: source => send({ t: 'source', source }),
    setLoad: load => send({ t: 'status', load }),
  })
  startFollowSync(following => send({ t: 'status', following }))
  startDraftSync({
    draft: draft => connection?.sendVolatile({ t: 'draft', draft }),
    draftEnd: id => send({ t: 'draftEnd', id }),
    ping: (position, map) => send({ t: 'ping', position, map }),
  })
  startOwnPose(pose => connection?.sendVolatile({ t: 'pose', pose }) ?? false)
}

const stopParts = () => {
  stopFollowing()
  stopPlaybackSync()
  stopSourceSync()
  stopDraftSync()
  stopOwnPose()
  poses.clear()
}

//
// ─── MESSAGES ───────────────────────────────────────────────────────────────────
//

const updateRights = () => {
  const { selfId, room, people } = useLive.getState()
  if (!selfId || !room) return
  const self = people.find(({ id }) => id === selfId)
  const actor = actorOf(selfId, room, self)
  updateActor(actor)
  const host = getPerson(room.hostId)?.name
  const blocked = actor.canDraw
    ? null
    : room.drawLocked
      ? host
        ? `Only ${host} draws right now`
        : 'Only the host may draw, and they are away'
      : `${host ?? 'The host'} has turned off drawing for you`
  if (useBoard.getState().blocked !== blocked) useBoard.setState({ blocked })
}

const onPerson = (person: Person) => {
  const { people, selfId } = useLive.getState()
  const known = people.some(({ id }) => id === person.id)
  useLive.setState({
    people: known ? people.map(other => (other.id === person.id ? person : other)) : [...people, person],
  })
  if (!known && person.id !== selfId) {
    showToast(`${person.name} joined`, person.color)
    resendOwnPose()
  }
  if (person.id === selfId || person.id === useLive.getState().room?.hostId) updateRights()
}

const onRoom = (room: Room) => {
  const { room: before, selfId } = useLive.getState()
  useLive.setState({ room })
  updateRights()
  if (!before) return
  const host = getPerson(room.hostId)
  if (before.drawLocked !== room.drawLocked && room.hostId !== selfId) {
    showToast(room.drawLocked ? `Only ${host?.name ?? 'the host'} draws now` : 'Everyone can draw again')
  }
  if (before.driverId !== room.driverId) {
    onDriverChange(getPerson(room.driverId)?.name)
    // Whoever drives is on the shared playback, wherever they were before
    if (room.driverId === selfId) syncSelf()
  }
}

const syncSelf = () => {
  if (useLive.getState().isSynced) return
  useLive.setState({ isSynced: true })
  connection?.send({ t: 'status', synced: true })
}

const onMessage = (message: Update) => {
  const { selfId, people, sourceRev } = useLive.getState()
  switch (message.t) {
    case 'person':
      return onPerson(message.person)

    case 'left': {
      const person = getPerson(message.id)
      useLive.setState({ people: people.filter(({ id }) => id !== message.id) })
      poses.delete(message.id)
      dropDraftsOf(message.id)
      stopFollowingLeaver(message.id)
      updateRights()
      if (person) showToast(`${person.name} left`, person.color)
      return
    }

    case 'room':
      return onRoom(message.room)

    case 'poses':
      for (const [id, pose] of message.poses) {
        addPose(id, pose)
        const person = pose.laser && pose.cursor ? getPerson(id) : undefined
        if (person && pose.cursor) moveLaser(id, person.color, currentBoardMap(), pose.cursor)
      }
      return

    case 'draft':
      if (message.by !== selfId) receiveDraft(message.by, message.draft)
      return

    case 'draftEnd':
      return receiveDraftEnd(message.by, message.id)

    case 'ping': {
      const person = getPerson(message.by)
      if (!person) return
      const { position, map } = message
      addPing({ position, map, color: person.color, name: person.name, at: performance.now() })
      return
    }

    case 'op':
      confirmChange(message.op, message.by, message.n)
      if (message.op === null && message.n !== undefined && !useBoard.getState().blocked) {
        showToast('The session did not take that change')
      }
      return

    case 'source':
      receiveSource(message.source, message.sourceRev, {
        isOwn: message.by === selfId,
        upload: message.upload,
      })
      if (message.sourceRev !== sourceRev) resetSharedPlayback(null)
      return

    case 'playback':
      return receivePlayback(message.playback, message.by === selfId)

    case 'gather':
      return onGather(message.by)
  }
}

//
// ─── GOING ──────────────────────────────────────────────────────────────────────
//

const end = (ended?: EndReason) => {
  const { sessionId, status } = useLive.getState()
  requests++
  clearTimeout(gatherTimer)
  if (isInSession(useLive.getState())) stopParts()
  connection?.close()
  connection = undefined
  isStarting = false
  leaveSessionBoard()
  useBoard.setState({ blocked: null })
  useLive.setState({ ...OFF_STATE, ended, leftSessionId: !ended && status !== 'joining' ? sessionId : undefined })
  // What the session had to say is over with it. Not the word about a demo that is on its way.
  if (useInstance.getState().notice?.state === 'error') clearNotice()
  // Where a reload is offered it has to lead back in
  showSessionInAddress(ended === 'version' || ended === 'badMessage' ? (sessionId ?? null) : null)
}

const onEnd = (reason: EndReason) => end(reason)

export const leaveSession = () => {
  if (useLive.getState().status !== 'off') end()
}

/** Closes the message that says why the session ended (useLive.ended). */
export const dismissEnded = () => {
  useLive.setState({ ended: undefined })
  showSessionInAddress(null)
}

//
// ─── THE LINK ───────────────────────────────────────────────────────────────────
//

/** The link to invite others with; empty without a session. */
export const sessionLink = (): string => {
  const { sessionId } = useLive.getState()
  return sessionId ? buildSessionUrl(sessionId) : ''
}

/** False when the browser does not allow it, as on plain http: show the link to copy by hand then. */
export const copySessionLink = async (): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(sessionLink())
    return true
  } catch {
    return false
  }
}

//
// ─── WHAT PEOPLE DO ─────────────────────────────────────────────────────────────
//

export const setProfile = async (who: Identity): Promise<void> => {
  const { name, color = '#ffffff' } = who
  connection?.updateHello({ name, color })
  connection?.send({ t: 'profile', name, color })
  await saveIdentity(who)
}

const asHost = (action: HostAction) => {
  if (selectIsHost(useLive.getState())) connection?.send({ t: 'host', action })
}

export const lockDrawing = (on: boolean) => asHost({ do: 'lock', on })
export const closeDoor = (on: boolean) => asHost({ do: 'close', on })
export const mutePerson = (id: string, on: boolean) => asHost({ do: 'mute', id, on })
export const kickPerson = (id: string) => asHost({ do: 'kick', id })

/** The playback and the choice of the demo go to someone else; the host can take them back with their own id. */
export const handOver = (id: string) => {
  const live = useLive.getState()
  if (selectIsHost(live) || selectIsDriver(live)) connection?.send({ t: 'drive', id })
}

/** Asks everyone to one's own view. */
export const gatherEveryone = () => {
  const live = useLive.getState()
  if (!selectIsHost(live) && !selectIsDriver(live)) return
  if (live.followingId) stopFollowing()
  connection?.send({ t: 'gather' })
}

const onGather = (by: string) => {
  const { followingId, isSynced } = useLive.getState()
  if (!getPerson(by) || (followingId === by && isSynced)) return
  clearTimeout(gatherTimer)
  useLive.setState({ gather: { by, at: performance.now() + GATHER_MS } })
  gatherTimer = setTimeout(() => answerGather(true), GATHER_MS)
}

export const answerGather = (yes: boolean) => {
  const { gather } = useLive.getState()
  clearTimeout(gatherTimer)
  useLive.setState({ gather: undefined })
  if (yes && gather) followPerson(gather.by)
}
