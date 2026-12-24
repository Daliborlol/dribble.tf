import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'

import { useBoard } from '@board/store'
import { useStore } from '@zus/store'
import { setHudHiddenAction } from '@zus/actions'
import { focusMainCanvasIfIdle, isTouchScreen } from '@utils/misc'

const HINT_MS = 5000

/**
 * Hides the HUD (key U): index.scss hides every .ui-layer that is not marked hud-keep, and .hud-part inside those that
 * are and on the nameplates. Hidden, not unmounted, so nothing loses its state. What the canvas draws and TF2's world
 * does not have (building labels, damage numbers, objective lines, rings, death markers) reads ui.hudHidden itself.
 * The hint says how to bring the HUD back; it returns with the drawing tool, whose toolbar is hidden too, and with a
 * tap on the scene.
 */
export const HudHidden = () => {
  const hidden = useStore(state => state.ui.hudHidden)
  const drawing = useBoard(state => state.isOpen)
  const tapped = useStore(state => state.playback.forceShowPanel)
  const [hinting, setHinting] = useState(false)

  useEffect(() => {
    if (!hidden) return
    document.documentElement.setAttribute('data-hud-hidden', '')

    // A slider or button of a hidden panel would keep the keyboard from the canvas
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused.closest('.ui-layer')) focused.blur()
    focusMainCanvasIfIdle()

    return () => document.documentElement.removeAttribute('data-hud-hidden')
  }, [hidden])

  useEffect(() => {
    if (!hidden) return
    setHinting(true)
    const timer = setTimeout(() => setHinting(false), HINT_MS)
    return () => clearTimeout(timer)
  }, [hidden, drawing])

  if (!hidden) return null

  const showing = hinting || tapped

  return (
    <div className="ui-layer hud-keep mb-8 items-end justify-center">
      <motion.button
        type="button"
        className="rounded-3xl bg-black/70 px-4 py-2 text-sm"
        style={{ pointerEvents: showing ? 'auto' : 'none' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: showing ? 1 : 0 }}
        transition={{ duration: 0.3 }}
        onClick={() => setHudHiddenAction(false)}
      >
        {isTouchScreen() ? (
          'HUD hidden. Tap here to bring it back'
        ) : (
          <>
            HUD hidden. Press <kbd>U</kbd> or <kbd>Esc</kbd> to bring it back
          </>
        )}
      </motion.button>
    </div>
  )
}
