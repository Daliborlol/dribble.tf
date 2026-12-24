// Auto-hiding controls (as/tflook, `view.autoHideControls`): while playback runs and the mouse has been idle for
// IDLE_MS, the elements marked `hl-autohide` (the playback bar and the side toolbar) fade out; any mouse move, click,
// wheel or key brings them back. The pointer resting on one of them or an open panel keeps them shown. UI timing only:
// nothing drawn in the scene depends on it (D12).

import { useEffect, type RefObject } from 'react'

import { useStore } from '@zus/store'
import { useHlSetting } from '@highlander/extras/hooks'

export const IDLE_MS = 2500
const ATTR = 'data-hl-idle'

export const ControlsAutoHide = ({ target }: { target: RefObject<HTMLElement> }) => {
  // Never behind &&: a hook that comes and goes with the Highlander switch breaks React's hook order (blank page)
  const hlOn = useHlSetting<boolean>('enabled') === true
  const autoHide = useHlSetting<boolean>('view.autoHideControls') === true
  const playing = useStore(state => state.playback.playing)
  // The panels are inside the toolbar's elements, and one that is open is there to be read
  const panelOpen = useStore(state => state.ui.activePanels.length > 0)
  const active = hlOn && autoHide && playing && !panelOpen

  useEffect(() => {
    const el = target.current
    if (!el) return
    if (!active) {
      el.removeAttribute(ATTR)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    // The click on Play came before these listeners, and a mouse left on the button sends no pointermove. Not on touch,
    // where :hover stays on the element tapped last.
    let overControls = window.matchMedia('(hover: hover)').matches && !!el.querySelector('.hl-autohide:hover')
    const hide = () => {
      if (!overControls) el.setAttribute(ATTR, '')
    }
    const wake = (event: Event) => {
      if (event.type === 'pointermove' || event.type === 'pointerdown') {
        const t = event.target as Element | null
        overControls = !!t?.closest?.('.hl-autohide')
      }
      el.removeAttribute(ATTR)
      clearTimeout(timer)
      timer = setTimeout(hide, IDLE_MS)
    }
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const
    for (const name of events) window.addEventListener(name, wake, { passive: true, capture: true })
    timer = setTimeout(hide, IDLE_MS)
    return () => {
      clearTimeout(timer)
      for (const name of events) window.removeEventListener(name, wake, { capture: true })
      el.removeAttribute(ATTR)
    }
  }, [active, target])

  return null
}
