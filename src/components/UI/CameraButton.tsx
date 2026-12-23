import { TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import { CameraIcon } from '@components/Misc/Icons'

import { useInstance, useStore } from '@zus/store'
import { changeControlsModeAction } from '@zus/actions'
import { ControlsMode } from '@constants/types'
import { focusMainCanvas } from '@utils/misc'

const MODE_LABELS: Record<string, string> = { rts: 'RTS', spectator: 'Free', pov: 'POV' }

/** Switches between RTS and POV on screens without a keyboard, where a tap on a player leads into POV. The spectator
 * camera needs a mouse, so it is only a way out here. */
export const CameraButton = () => {
  const mode = useStore(state => state.scene.controls.mode)
  const hasDemo = useInstance(state => !!state.parsedDemo)
  const next = mode === ControlsMode.RTS ? ControlsMode.POV : ControlsMode.RTS

  if (next === ControlsMode.POV && !hasDemo) return null

  const label = `Camera: ${MODE_LABELS[mode]}. Switch to ${MODE_LABELS[next]}`

  return (
    <TogglePanelButton
      className="flex-col gap-0.5"
      aria-label={label}
      title={label}
      onClick={() => {
        changeControlsModeAction(next)
        focusMainCanvas()
      }}
    >
      <CameraIcon />
      <span className="text-[9px] font-bold leading-none">{MODE_LABELS[mode]}</span>
    </TogglePanelButton>
  )
}
