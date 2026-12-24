//
// ─── TRANSPORT GATE ─────────────────────────────────────────────────────────────
//
// Play, pause, seek and speed come from the user (requestTransport in actions.ts), from the
// playback loop, from a load, or from a live session. Only what the user does passes the gate, so
// that a session can share it or take the user off the shared playback. Without a session there is
// no gate. Imports nothing: actions.ts, the viewer's loop and src/live all read it.
//

/** What to change; a tick is a playback tick, already inside the timeline. */
export type TransportChange = { tick?: number; playing?: boolean; speed?: number }

export const transport: {
  /** False swallows the change. */
  gate?: (change: TransportChange) => boolean
  /**
   * How much faster or slower than the chosen speed the loop runs, to catch up with the shared playback without a jump.
   * Never stored in playback.speed, which the buttons show and step through.
   */
  rate: number
} = { gate: undefined, rate: 1 }
