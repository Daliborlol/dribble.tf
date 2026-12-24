//
// ─── HOOKS ──────────────────────────────────────────────────────────────────────
//
// Where a live session reaches into the viewer. A site without a session server never loads the
// session code, so the viewer reads these and does not import the rest. Imports nothing heavy.
//

import type { Point } from './shared/board'

/** A view to show instead of the user's own, in Source units. */
export type FollowedView = {
  mode: 'rts' | 'spectator'
  position: Point
  quaternion: [number, number, number, number]
  fov: number
  aspect: number
  /** RTS: what it orbits, how far away and in which direction. */
  orbit?: { target: Point; radius: number; theta: number; phi: number }
}

export const followHook: {
  /** The view of the person being followed, for this frame; undefined to leave the camera alone. */
  sample?: () => FollowedView | undefined
  /** The user moved the camera. */
  takeOver?: () => void
  /** Someone else's view is on screen; also between two samples. */
  isActive: boolean
} = { isActive: false }

/**
 * Why the user may not open another demo or map right now, or null when they may. In a session the one who drives picks
 * for everyone.
 */
export const pickGuard: { reason?: () => string | null } = {}

/** Opens a pasted link inside a session. False when there is none, and the page opens it itself. */
export const linkHook: {
  open?: (link: { param: 'demo' | 'demoUrl'; value: string } | { viewerUrl: string }) => boolean
} = {}

/** Tells the user when they may not pick a demo. Set with `pickGuard`. */
export const isPickBlocked = (tell: (reason: string) => void): boolean => {
  const reason = pickGuard.reason?.() ?? null
  if (reason) tell(reason)
  return reason !== null
}

/**
 * Holds the picture of someone who does not drive while they draw, so that the players do not run away under the pen. It
 * goes back to the shared playback on release. Unset without a session, and does nothing for the one who drives, whose
 * press pauses the demo for everyone.
 */
export const playbackHold: { set?: (isHeld: boolean) => void; isHeld: boolean } = { isHeld: false }
