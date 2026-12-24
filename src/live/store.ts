import { create } from 'zustand'

import type { ByeReason, Person, Room, SessionSource } from './shared/protocol'

//
// ─── SESSION STATE ──────────────────────────────────────────────────────────────
//
// Who is in the session and how it stands. It changes when people come, go or press something.
// Cameras, cursors and strokes in progress move many times a second and stay out of it, see
// presence.ts and src/board/drafts.ts.
//

export type LiveStatus =
  | 'off'
  /** Asked for by a link or the start button; the name is still to come, or the server's answer. */
  | 'joining'
  | 'online'
  | 'reconnecting'

/** Why there is no session any more, or none came about. */
export type EndReason = ByeReason | 'unreachable'

export type Invitation = {
  sessionId: string
  host: string | null
  people: number
}

export type LiveToast = { id: number; text: string; color?: string }

export type LiveState = {
  status: LiveStatus
  /** Set after the session ended without the user leaving it. */
  ended?: EndReason
  /** Someone opened a link and has not said their name yet. */
  invitation?: Invitation
  sessionId?: string
  /** The session the user has just left, for the way back. */
  leftSessionId?: string
  selfId?: string
  room?: Room
  /** Everyone who is there, oneself too, in the order they came. */
  people: Person[]
  source: SessionSource | null
  sourceRev: number
  /** On the shared playback. False after playing or searching on one's own. */
  isSynced: boolean
  /** The person whose view this screen shows. */
  followingId?: string
  /** Whom the user was watching a moment ago, for the way back. */
  stoppedFollowingId?: string
  /** Someone asked everyone to their view; it starts at `at` unless the user says no. */
  gather?: { by: string; at: number }
  /** Percent of the demo file sent to the server, while it is being sent. */
  upload?: number
  /** What the server takes, in bytes of a demo, and how many days it keeps a session. 0 when it does not say. */
  demoBytes: number
  keepDays: number
  toasts: LiveToast[]
}

export const OFF_STATE: LiveState = {
  status: 'off',
  ended: undefined,
  invitation: undefined,
  sessionId: undefined,
  leftSessionId: undefined,
  selfId: undefined,
  room: undefined,
  people: [],
  source: null,
  sourceRev: 0,
  isSynced: true,
  followingId: undefined,
  stoppedFollowingId: undefined,
  gather: undefined,
  upload: undefined,
  demoBytes: 0,
  keepDays: 0,
  toasts: [],
}

export const useLive = create<LiveState>()(() => OFF_STATE)

export const getPerson = (id: string | undefined) =>
  id === undefined ? undefined : useLive.getState().people.find(person => person.id === id)

export const isInSession = ({ status }: LiveState) => status === 'online' || status === 'reconnecting'
export const selectSelf = ({ people, selfId }: LiveState) => people.find(({ id }) => id === selfId)
export const selectIsHost = ({ room, selfId }: LiveState) => !!room && room.hostId === selfId
export const selectIsDriver = ({ room, selfId }: LiveState) => !!room && room.driverId === selfId
export const selectDriver = ({ room, people }: LiveState) => people.find(({ id }) => id === room?.driverId)

const TOAST_MS = 3500
let toasts = 0

/** A short note for everyone else's doings, such as "Anna joined". It goes by itself. */
export const showToast = (text: string, color?: string) => {
  const toast: LiveToast = { id: ++toasts, text, color }
  useLive.setState(state => ({ toasts: [...state.toasts.slice(-2), toast] }))
  setTimeout(() => useLive.setState(state => ({ toasts: state.toasts.filter(({ id }) => id !== toast.id) })), TOAST_MS)
}
