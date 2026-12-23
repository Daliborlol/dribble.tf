// Third-person animation input from the demo (as/tpanim): what src/assetpack/playerAnim.ts needs to pose a pack
// player model at a frame time, read from the base caches and the extras only, so the pose is a pure function of
// tickF (D12). Seeking to the same tick twice gives the same pose.
//
// - Velocity: the base positions 2 ticks either side; the move_x/move_y pose parameters are its direction relative
//   to the eye yaw (Source's yaw is counter-clockwise, so move_y = -sin) scaled by speed / the run's ground speed.
//   Velocity and eye angles are blended from the tick to the next one, like the drawn position.
// - Run cycle: the horizontal distance travelled since the first tick divided by the run clip's stride, so the feet
//   stay planted at any speed. Distances are summed per block of 64 ticks and cached per demo and player.
// - Crouch: the base duck bit, averaged over the last 0.2 s, the time TF2 fades a sequence change; air: the height's
//   second difference over 6 ticks either side below half of sv_gravity (800) or a vertical speed above 300 units/s,
//   averaged the same way. Players have no networked ground flag, so the start and end of a jump lag by about 6 ticks.
// - Slot: the anim slot of the held item (the disguise weapon while drawn as the disguise); deployed: TF_COND_AIMING
//   (heavy's revved minigun, the sniper's zoom).
// - Pitch: body_pitch = -eye pitch; attack gestures restart at each ATTACK_PRIMARY animation event.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { HL } from '@highlander/extras/enums'
import { animEvents, flagsAt } from '@highlander/extras/getters'
import type { HighlanderExtras } from '@highlander/extras/types'
import type { PlayerAnimInput, PlayerModelItem } from '@pack/playerAnim'
import { playerSlot } from '@pack/playerAnim'

const BLOCK = 64
const FADE_TICKS = 13 // 0.2 s at 66 tick
const AIR_HALF = 6
/** units: no player moves further in one tick (the fall speed limit is about 52), so a longer step is a teleport or respawn */
const MAX_STEP = 60
const ATTACK_PRIMARY = 0
/** gestures look back at most this many ticks (the longest attack gesture lasts under 3 s) */
const GESTURE_WINDOW = 200

const AIR_RING = 32

interface PlayerMemo {
  /** cumulative distance at the start of each block, NaN while not computed */
  prefix: Float64Array
  filled: number
  /** airborne() of the last AIR_RING ticks asked for, by tick modulo AIR_RING: a frame shares most of its 14 with the last */
  airTick: Int32Array
  air: Uint8Array
}

const memos = new WeakMap<object, Map<number, PlayerMemo>>()

type Demo = Pick<AsyncParser, 'playerCache' | 'ticks' | 'intervalPerTick'>

function px(demo: Demo, p: number, tick: number, axis: number): number {
  const cache = demo.playerCache.positionCache
  return (cache.get(p, tick, axis) | 0) / cache.scale
}

const clampTick = (demo: Demo, t: number) => Math.min(Math.max(t, 0), Math.max(0, demo.ticks - 1))

/** Horizontal step between ticks t and t + 1, 0 across teleports and respawns. */
function step(demo: Demo, p: number, t: number): number {
  const d = Math.hypot(px(demo, p, t + 1, 0) - px(demo, p, t, 0), px(demo, p, t + 1, 1) - px(demo, p, t, 1))
  return d > MAX_STEP ? 0 : d
}

/** A teleport or respawn between ticks t and t + 1. */
function jumped(demo: Demo, p: number, t: number): boolean {
  const n = clampTick(demo, t + 1)
  return Math.hypot(px(demo, p, n, 0) - px(demo, p, t, 0), px(demo, p, n, 1) - px(demo, p, t, 1), px(demo, p, n, 2) - px(demo, p, t, 2)) > MAX_STEP
}

function memoOf(demo: Demo, p: number): PlayerMemo {
  let perDemo = memos.get(demo.playerCache)
  if (!perDemo) {
    perDemo = new Map()
    memos.set(demo.playerCache, perDemo)
  }
  let memo = perDemo.get(p)
  if (!memo) {
    memo = {
      prefix: new Float64Array(Math.ceil(demo.ticks / BLOCK) + 1), filled: 0,
      airTick: new Int32Array(AIR_RING).fill(-1), air: new Uint8Array(AIR_RING),
    }
    perDemo.set(p, memo)
  }
  return memo
}

/** Horizontal distance from tick 0 to tickF. */
function distanceAt(demo: Demo, p: number, tickF: number): number {
  const cache = memoOf(demo, p)
  const t = Math.min(Math.max(Math.floor(tickF), 0), Math.max(0, demo.ticks - 2))
  const block = Math.floor(t / BLOCK)
  while (cache.filled < block) {
    const b = cache.filled
    let sum = 0
    for (let k = b * BLOCK; k < (b + 1) * BLOCK; k++) sum += step(demo, p, k)
    cache.prefix[b + 1] = cache.prefix[b] + sum
    cache.filled++
  }
  let d = cache.prefix[block]
  for (let k = block * BLOCK; k < t; k++) d += step(demo, p, k)
  return d + step(demo, p, t) * (tickF - Math.floor(tickF))
}

function airborneAt(demo: Demo, p: number, t: number, interval: number): boolean {
  const z0 = px(demo, p, clampTick(demo, t - AIR_HALF), 2)
  const z1 = px(demo, p, clampTick(demo, t), 2)
  const z2 = px(demo, p, clampTick(demo, t + AIR_HALF), 2)
  const dt = AIR_HALF * interval
  if (z0 - 2 * z1 + z2 >= -0.5 * 800 * dt * dt) {
    const vz = (px(demo, p, clampTick(demo, t + 2), 2) - px(demo, p, clampTick(demo, t - 2), 2)) / (4 * interval)
    if (Math.abs(vz) <= 300) return false
  }
  const end = clampTick(demo, t + AIR_HALF)
  for (let k = clampTick(demo, t - AIR_HALF); k < end; k++) if (jumped(demo, p, k)) return false
  return true
}

function airborne(memo: PlayerMemo, demo: Demo, p: number, t: number, interval: number): boolean {
  const i = t % AIR_RING
  if (memo.airTick[i] !== t) {
    memo.airTick[i] = t
    memo.air[i] = airborneAt(demo, p, t, interval) ? 1 : 0
  }
  return memo.air[i] === 1
}

/**
 * Weight of a binary state at tickF: its average over the last FADE_TICKS ticks. One change ramps over FADE_TICKS, and
 * a state that flips back sooner turns the ramp around where it is.
 */
function faded(now: (t: number) => boolean, tickF: number): number {
  const t = Math.floor(tickF)
  const f = tickF - t
  let sum = now(t) ? f : 0
  for (let k = 1; k < FADE_TICKS; k++) if (now(t - k)) sum++
  if (now(t - FADE_TICKS)) sum += 1 - f
  return sum / FADE_TICKS
}

/** Horizontal velocity at tick t, 0 across teleports and respawns. */
function velocityAt(demo: Demo, p: number, t: number, interval: number, out: { x: number; y: number }) {
  const a = clampTick(demo, t - 2)
  const b = clampTick(demo, t + 2)
  const span = Math.max(1, b - a) * interval
  out.x = (px(demo, p, b, 0) - px(demo, p, a, 0)) / span
  out.y = (px(demo, p, b, 1) - px(demo, p, a, 1)) / span
  if (Math.hypot(out.x, out.y) > 1500) out.x = out.y = 0
}

const _v0 = { x: 0, y: 0 }
const _v1 = { x: 0, y: 0 }

const noAngles = (v: { x: number; y: number; z: number }) => v.x === 0 && v.y === 0 && v.z === 0

export interface AnimStateOptions {
  demo: Demo
  extras: HighlanderExtras | undefined
  p: number
  tickF: number
  item: PlayerModelItem
  /** item def of the held weapon as drawn, -1 none */
  weaponDef: number
}

const _gestureCache = new WeakMap<object, { p: number; from: number; events: { tick: number; event: number }[] }>()

/** Fills `out` (see the header). */
export function playerAnimInput(o: AnimStateOptions, out: PlayerAnimInput): PlayerAnimInput {
  const { demo, extras, p, tickF, item } = o
  const interval = demo.intervalPerTick || 0.015
  const t = clampTick(demo, Math.floor(tickF))
  const next = clampTick(demo, t + 1)
  let f = Math.min(1, Math.max(0, tickF - t))
  if (f > 0 && jumped(demo, p, t)) f = 0

  velocityAt(demo, p, t, interval, _v0)
  if (f > 0) {
    velocityAt(demo, p, next, interval, _v1)
    _v0.x += (_v1.x - _v0.x) * f
    _v0.y += (_v1.y - _v0.y) * f
  }
  const speed = Math.hypot(_v0.x, _v0.y)

  // all-zero angles are a missing sample, as in playerViewAt (combat/view.ts)
  let a0 = demo.playerCache.viewAnglesCache.getAngles(p, t)
  let a1 = f > 0 || noAngles(a0) ? demo.playerCache.viewAnglesCache.getAngles(p, next) : a0
  if (noAngles(a0)) a0 = a1
  if (noAngles(a1)) a1 = a0
  const turn = ((((a1.y - a0.y) % 360) + 540) % 360) - 180
  const eyeYaw = ((a0.y + turn * f) * Math.PI) / 180
  out.pitch = Math.min(90, Math.max(-90, -(a0.x + (a1.x - a0.x) * f)))

  out.slot = playerSlot(item, o.weaponDef)
  const slot = item.anim.slots[out.slot]
  out.deployed = !!(slot?.deployed && extras && (flagsAt(extras, p, t) & HL.AIMING) !== 0)
  const run = (out.deployed ? slot?.deployed?.run : undefined) ?? slot?.run
  const groundSpeed = run?.speed && run.speed > 1 ? run.speed : 300
  const m = Math.min(1, speed / groundSpeed)
  const rel = Math.atan2(_v0.y, _v0.x) - eyeYaw
  out.moveX = speed > 1 ? Math.cos(rel) * m : 0
  out.moveY = speed > 1 ? -Math.sin(rel) * m : 0
  out.move = Math.min(1, speed / 40)
  out.distance = distanceAt(demo, p, tickF)
  out.time = tickF * interval
  out.crouch = faded(k => (demo.playerCache.getDuck(p, clampTick(demo, k)) & 1) !== 0, tickF)
  const memo = memoOf(demo, p)
  out.air = faded(k => airborne(memo, demo, p, clampTick(demo, k), interval), tickF)

  out.gesture = null
  if (extras && extras.meta.available.anim) {
    const duration = Math.max(slot?.attackStand?.duration ?? 0, slot?.attackCrouch?.duration ?? 0)
    const from = t - Math.min(GESTURE_WINDOW, Math.ceil(duration / interval) + 1)
    // events of [t - GESTURE_WINDOW - 16, t + 48): a superset of what the lookup reads, so the result never
    // depends on what an earlier frame cached
    let cached = _gestureCache.get(out)
    if (!cached || cached.p !== p || t - GESTURE_WINDOW < cached.from || t + 1 > cached.from + GESTURE_WINDOW + 64) {
      cached = { p, from: t - GESTURE_WINDOW - 16, events: animEvents(extras, p, t - GESTURE_WINDOW - 16, t + 48) }
      _gestureCache.set(out, cached)
    }
    for (let i = cached.events.length - 1; i >= 0; i--) {
      const e = cached.events[i]
      if (e.tick > tickF) continue
      if (e.tick < from) break
      if (e.event !== ATTACK_PRIMARY) continue
      const crouch = (demo.playerCache.getDuck(p, clampTick(demo, e.tick)) & 1) !== 0
      out.gesture = { crouch, t: (tickF - e.tick) * interval }
      break
    }
  }
  return out
}

export function createAnimInput(): PlayerAnimInput {
  return { slot: 'PRIMARY', deployed: false, crouch: 0, move: 0, air: 0, moveX: 0, moveY: 0, distance: 0, time: 0, pitch: 0, gesture: null }
}
