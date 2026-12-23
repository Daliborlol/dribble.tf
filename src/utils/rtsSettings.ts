import { clamp } from 'lodash'

import type { StoreState } from '@zus/store'

type RtsSettings = StoreState['settings']['controls']['rts']

/** Slider range of the RTS camera's speeds. */
export const RTS_SPEED_RANGE = { min: 0.25, max: 3, step: 0.05 }

/** Before 2026-12 these sat directly in settings.controls, on a 1 to 10 scale: the old name and default of each. */
const OLD_SPEEDS = {
  rotateSpeed: ['rotateSpeed', 3],
  zoomSpeed: ['zoomSpeed', 5],
  keyPanSpeed: ['panSpeed', 5],
} as const

/**
 * Turns the old values in saved settings into `controls.rts`, in place, as a share of their old default. A save only
 * writes the option that changed, so the old values stay in the browser and meet the new ones here, which win.
 */
export const migrateRtsSettings = (controls: Record<string, any>) => {
  const rts: Partial<RtsSettings> = { ...controls.rts }

  for (const key of Object.keys(OLD_SPEEDS) as (keyof typeof OLD_SPEEDS)[]) {
    const [oldKey, oldDefault] = OLD_SPEEDS[key]
    const old = controls[oldKey]
    delete controls[oldKey]
    if (typeof old !== 'number' || rts[key] !== undefined) continue
    const { min, max, step } = RTS_SPEED_RANGE
    rts[key] = clamp(Number((Math.round(old / oldDefault / step) * step).toFixed(2)), min, max)
  }

  if (controls.enableDamping === false && rts.smoothing === undefined) rts.smoothing = false
  delete controls.enableDamping
  controls.rts = rts
}
