import { playbackHold } from '@live/hooks'
import { isInSession, selectIsDriver, useLive } from '@live/store'
import { applyTransportAction, setPlayingAction } from '@zus/actions'
import { getState, useInstance } from '@zus/store'

//
// ─── THE DEMO WHILE SOMEONE DRAWS ───────────────────────────────────────────────
//
// The press of the one who drives pauses the demo for everyone, and it stays paused until somebody
// presses play. Without a session that is the user. Anyone else only stops their own picture, until
// they let go of the button.
//

let goOn: (() => void) | null = null

export const holdDemo = () => {
  if (goOn || !useInstance.getState().parsedDemo) return
  const live = useLive.getState()
  const { playing } = getState().playback
  if (!isInSession(live) || selectIsDriver(live)) {
    if (playing) setPlayingAction(false)
  } else if (live.isSynced) {
    playbackHold.set?.(true)
    goOn = () => playbackHold.set?.(false)
  } else if (playing) {
    // Off the shared playback: this screen is their own
    applyTransportAction({ playing: false })
    goOn = () => applyTransportAction({ playing: true })
  }
}

export const releaseDemo = () => {
  goOn?.()
  goOn = null
}
