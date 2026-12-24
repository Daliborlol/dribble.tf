/**
 * The first packet after a tournament pause. Both parsers store game events and chat by demo tick, which runs on
 * during a pause, and positions and entities by server tick, which stands still. So every event after a pause is
 * stored late by the pause's length, and would play that much after the moment it belongs to.
 */
export interface PauseStep {
  /** The cache tick the parsers store this packet's events at. */
  eventTick: number
  /** The packet's cache tick, by server tick. */
  tick: number
}

/** The cache tick of an event stored at `eventTick`. Keeps the order of events. */
export const tickWithoutPauses = (pauses: PauseStep[], eventTick: number) => {
  let tick = eventTick
  for (const step of pauses) {
    // Not every packet tells its server tick, so an event from right after the pause can come before the step
    if (eventTick < step.eventTick) return Math.min(tick, step.tick)
    tick = step.tick + eventTick - step.eventTick
  }
  return tick
}

/** How many ticks later than the positions the events end. */
export const pausedTicks = (pauses: PauseStep[]) => {
  const last = pauses[pauses.length - 1]
  return last ? Math.max(0, last.eventTick - last.tick) : 0
}
