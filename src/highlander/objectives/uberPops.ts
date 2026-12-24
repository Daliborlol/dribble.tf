// Uber pops as the match feed and the timeline list them. A Vaccinator charge is a quarter of the bar and protects for
// 3 s, and its medic uses one every few seconds of a fight: listed one by one they bury the other ubers (108 of the 123
// pops of 1417479). So charges used back to back are one pop, and only a run of several counts as an uber there; the
// scoreboard and the medic panel count every charge, as the game does.

import { medigunAt, type MedigunType } from '@highlander/extras/getters'
import type { HighlanderExtras } from '@highlander/extras/types'

export interface UberPop {
  /** cache tick of the first charge */
  tick: number
  medic: number
  /** the patient, 255 when unknown or not the same one for every charge */
  target: number
  type: MedigunType | undefined
  /** Vaccinator charges used back to back, 1 for the other mediguns */
  charges: number
}

/** The next charge follows at most a second after the last one ran out. */
const RUN_GAP_SECONDS = 4
/** From three of the four charges of a full bar on, a run counts as an uber. */
const UBER_CHARGES = 3
const NO_TARGET = 255

/** Joins the Vaccinator charges of each medic; `deployed` in tick order per medic. */
export function uberPops(x: HighlanderExtras, deployed: { tick: number; medic: number; target: number }[]): UberPop[] {
  const gap = RUN_GAP_SECONDS / (x.meta.intervalPerTick || 0.015)
  const runs = new Map<number, { pop: UberPop; last: number }>()
  const pops: UberPop[] = []
  for (const e of deployed) {
    const type = medigunAt(x, e.medic, e.tick)?.type
    const run = runs.get(e.medic)
    if (type === 'vaccinator' && run && e.tick - run.last <= gap) {
      run.pop.charges++
      run.last = e.tick
      if (run.pop.target !== e.target) run.pop.target = NO_TARGET
      continue
    }
    const pop: UberPop = { tick: e.tick, medic: e.medic, target: e.target, type, charges: 1 }
    pops.push(pop)
    if (type === 'vaccinator') runs.set(e.medic, { pop, last: e.tick })
    else runs.delete(e.medic)
  }
  return pops
}

/** One or two Vaccinator charges: the feed lists them under a chip of their own, the timeline not at all. */
export const isMinorPop = (pop: UberPop): boolean => pop.type === 'vaccinator' && pop.charges < UBER_CHARGES
