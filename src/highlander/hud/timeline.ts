// Timeline marker navigation (contract section 5 F5, owner F5). The S0 key handler binds `[` and `]` to it.
// The markers are the ones PlaybackPanel draws (objectives/timelineModel.ts), filtered by the enabled
// categories; marker ticks are playback ticks.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { addEventHistoryAction, goToTickAction } from '@zus/actions'
import { getState, useInstance } from '@zus/store'
import { enabledTimelineMarkers, type TimelineMarker } from '@highlander/objectives/timelineModel'

/**
 * Render count of PlaybackPanel's marker strip, for the `timeline.markers` probe: it should change only when the
 * marker list does (extras, toggles), not with the playback tick.
 */
export const timelineStripStats = { renders: 0 }

/** The markers `[` / `]` step through right now (empty while Highlander, the markers or the extras are off). */
export function activeTimelineMarkers(): TimelineMarker[] {
  const hl = getState().settings.highlander
  const { extras, extrasStatus, parsedDemo } = useInstance.getState()
  if (!hl?.enabled || !hl.hud.timelineMarkers || extrasStatus !== 'ready' || !extras || !parsedDemo) return []
  return enabledTimelineMarkers(parsedDemo, extras, {
    medic: hl.hud.timelineMedic,
    objective: hl.hud.timelineObjective,
    spy: hl.hud.timelineSpy,
    engineer: hl.hud.timelineEngineer,
  })
}

/** The marker after (1) or before (-1) a playback tick, or null. */
export function timelineMarkerFrom(markers: TimelineMarker[], tick: number, direction: 1 | -1): TimelineMarker | null {
  if (direction > 0) return markers.find(m => m.tick > tick) ?? null
  for (let i = markers.length - 1; i >= 0; i--) if (markers[i].tick < tick) return markers[i]
  return null
}

/** The last marker jumped to and when (performance.now()), per demo. */
const lastJump = new WeakMap<AsyncParser, { tick: number; at: number }>()

/** Seek to the next (1) or previous (-1) marker of an enabled timeline category. */
export function jumpToTimelineMarker(direction: 1 | -1): void {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return
  const { tick, playing, speed } = getState().playback
  // Playback leaves a marker behind at once: for a second of real time after a jump, `[` steps back from the marker
  // it went to instead of returning to it, unless a seek has moved the playhead since
  const last = lastJump.get(demo)
  const recent = !!last && performance.now() - last.at <= 1000
  const passed = last ? (tick - last.tick) * (demo.intervalPerTick || 0.015) : -1
  const from = direction < 0 && playing && recent && passed >= 0 && passed <= speed ? last.tick : tick
  const marker = timelineMarkerFrom(activeTimelineMarkers(), from, direction)
  if (!marker) return
  if (!goToTickAction(marker.tick)) return
  lastJump.set(demo, { tick: marker.tick, at: performance.now() })
  addEventHistoryAction('timelineMarker', marker.text)
}
