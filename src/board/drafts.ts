import type { StrokeShape, StrokeWidth, Point } from '@live/shared/board'

//
// ─── WHAT MOVES ─────────────────────────────────────────────────────────────────
//
// Strokes in progress, pings and lasers, one's own and everyone else's. They change many times a
// second, so they are plain objects without listeners: the tools and the network write them, and
// the drawing layer reads them in its frame callback. Finished drawings are in store.ts.
//

export type Draft = {
  id: string
  /** The person drawing it; undefined for oneself. */
  by?: string
  shape: StrokeShape
  color: string
  width: StrokeWidth
  map: string
  /** Source units, x, y, z after one another, as in StrokeElement. */
  points: number[]
  /** Packed normals, one per point; empty for a stroke through the air. */
  normals: number[]
  breaks: number[]
  /** Goes up with every change, whatever changed: the last points of a stroke may still move. */
  version: number
  /** performance.now() of the last change, to drop what was never finished. */
  at: number
}

/** By the id the finished element will have: once that is on the board, the draft is not drawn any more. */
export const drafts = new Map<string, Draft>()

export type Ping = {
  position: Point
  map: string
  color: string
  /** Shown next to it; nothing for one's own. */
  name?: string
  /** performance.now() when it was set. */
  at: number
}

export const pings: Ping[] = []
/** How long a ping is there, in ms. */
export const PING_MS = 4000

export const addPing = (ping: Ping) => {
  while (pings.length > 0 && ping.at - pings[0].at > PING_MS) pings.shift()
  if (pings.length < 60) pings.push(ping)
}

/** The laser of one person: where it has been, newest last. */
export type LaserTrail = {
  color: string
  map: string
  points: { position: Point; at: number; /** The first point after the laser was off. */ isStart: boolean }[]
  /** performance.now() of when it was last on. The whole trail stays until a moment after that, then fades together. */
  lastOnAt: number
}

/** By person, '' for oneself. */
export const lasers = new Map<string, LaserTrail>()

/** The trail stays this long after the laser has stopped, and then takes this long to fade. */
export const LASER_HOLD_MS = 1200
export const LASER_FADE_MS = 500
const MAX_LASER_POINTS = 600

export const moveLaser = (person: string, color: string, map: string, position: Point) => {
  const now = performance.now()
  let trail = lasers.get(person)
  if (!trail || trail.map !== map || now - trail.lastOnAt > LASER_HOLD_MS + LASER_FADE_MS) {
    trail = { color, map, points: [], lastOnAt: now }
    lasers.set(person, trail)
  }
  const isStart = trail.points.length === 0 || now - trail.lastOnAt > 250
  trail.color = color
  trail.lastOnAt = now
  trail.points.push({ position, at: now, isStart })
  if (trail.points.length > MAX_LASER_POINTS) trail.points.splice(0, trail.points.length - MAX_LASER_POINTS)
}

/** What the session does with one's own strokes, pings and laser while they happen. Set by src/live. */
export const outbox: {
  draft?: (draft: Draft) => void
  draftEnd?: (id: string) => void
  ping?: (position: Point, map: string) => void
} = {}
