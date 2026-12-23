// POV eye height above the player origin (contract section 5 F4, eyeHeight.ts). First version by S0, refined by F4:
// the probe reports which rule gave each height, and the extras lookup skips players without view data at once.

import { getState, useInstance } from '@zus/store'
import { DUCK_EYE_HEIGHT, EYE_HEIGHT, LEGACY_EYE_HEIGHT } from '@highlander/constants'
import { registerHlProbe } from '@highlander/debug'
import { eyeZAt } from '@highlander/extras/getters'
import { getHlSetting } from '@highlander/extras/hooks'

export type EyeHeightSource = 'legacy' | 'view' | 'duck' | 'class'

let lastSource: EyeHeightSource = 'class'

/**
 * LEGACY_EYE_HEIGHT (83) when `enabled` or `pov.eyeHeight` is off. Otherwise the networked view offset
 * (`eyeZAt`: the real eye height, crouch transitions included) when the extras have it, else DUCK_EYE_HEIGHT while
 * the base duck bit 0 is set, else the class eye height. `tick` is a cache tick (the actor's renderTick).
 * Allocation-free: actors call it several times per frame.
 */
export function getEyeHeight(entityId: number, classId: number, tick: number): number {
  if (!getHlSetting<boolean>('enabled') || !getHlSetting<boolean>('pov.eyeHeight')) {
    lastSource = 'legacy'
    return LEGACY_EYE_HEIGHT
  }

  const { parsedDemo, extras, extrasStatus } = useInstance.getState()
  const p = parsedDemo ? parsedDemo.playerIndexOfEntity(entityId) : -1

  // eyeZAt is null while observing, while dead (view offset 14) and for players whose local tables never updated
  if (p >= 0 && extras && extrasStatus === 'ready' && extras.meta.available.view) {
    const eyeZ = eyeZAt(extras, p, tick)
    if (eyeZ !== null && eyeZ > 0) {
      lastSource = 'view'
      return eyeZ
    }
  }

  if (p >= 0 && parsedDemo && (parsedDemo.playerCache.getDuck(p, tick) & 1) !== 0) {
    lastSource = 'duck'
    return DUCK_EYE_HEIGHT
  }

  lastSource = 'class'
  return EYE_HEIGHT[classId] ?? LEGACY_EYE_HEIGHT
}

/**
 * The eye height `f` of the way from tick `from` to `to`, in step with the interpolated origin. Ducking in the air raises the
 * origin and lowers the eye in the same server update; if only one of them were interpolated the camera would jolt by
 * 20 units. The parser fills the origin linearly between snapshots while the height holds its last value, so the same
 * line for the height is its mean over the next snapshot interval.
 */
export function eyeHeightBetween(entityId: number, classId: number, from: number, to: number, f: number): number {
  const eye = getEyeHeight(entityId, classId, from)
  if (f <= 0) return eye
  if (to - from > 1) return eye + (getEyeHeight(entityId, classId, to) - eye) * f
  const { extras, extrasStatus } = useInstance.getState()
  const span = extras && extrasStatus === 'ready' ? Math.max(1, Math.round(extras.meta.snapshotInterval || 1)) : 1
  let sum = (1 - f) * eye + f * getEyeHeight(entityId, classId, from + span)
  for (let i = 1; i < span; i++) sum += getEyeHeight(entityId, classId, from + i)
  return sum / span
}

/** getEyeHeight plus the rule that produced it (probes). */
export function eyeHeightWithSource(entityId: number, classId: number, tick: number): { height: number; source: EyeHeightSource } {
  const height = getEyeHeight(entityId, classId, tick)
  return { height, source: lastSource }
}

// Probe: the eye height every rendered player gets at a cache tick (default: the current renderTick).
registerHlProbe('eyeHeight.at', (tick?: number) => {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return []
  const atTick = Math.max(1, Math.floor(tick ?? getState().playback.tick - 2))
  return demo
    .getPlayersAtTick(atTick)
    .filter(({ connected, teamId }) => connected && (teamId === 2 || teamId === 3))
    .map(player => {
      const p = demo.playerIndexOfEntity(player.user.entityId)
      const { height, source } = eyeHeightWithSource(player.user.entityId, player.classId, atTick)
      return {
        entityId: player.user.entityId,
        name: player.user.name,
        classId: player.classId,
        alive: player.health > 0,
        duck: p >= 0 ? demo.playerCache.getDuck(p, atTick) : 0,
        eyeHeight: height,
        source,
      }
    })
})
