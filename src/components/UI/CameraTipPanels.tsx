import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'

import { ShortcutRow } from '@components/UI/Shared/ShortcutRow'

import { useBoard } from '@board/store'
import { useLive } from '@live/store'
import { useStore } from '@zus/store'
import { usePointerLock } from '@utils/hooks'
import { ControlsMode } from '@constants/types'
import { SHORTCUTS } from '@constants/shortcuts'

export const useShowTimeout = (
  controlsMode: ControlsMode,
  { forceShow, duration = 2000 }: { forceShow?: boolean; duration?: number } = {}
) => {
  const activeControlsMode = useStore(state => state.scene.controls.mode)
  const [showing, setShowing] = useState(false)

  useEffect(() => {
    let timeout: NodeJS.Timeout
    if (activeControlsMode === controlsMode) {
      setShowing(true)
      timeout = setTimeout(() => setShowing(false), duration)
    }
    return () => timeout && clearTimeout(timeout)
  }, [activeControlsMode, forceShow])

  return { showing: activeControlsMode === controlsMode && (showing || forceShow) }
}

export const POVCameraTipPanel = () => {
  const { showing } = useShowTimeout('pov')

  return (
    <motion.div
      className="absolute w-72 rounded-3xl bg-pp-panel/80 p-6"
      animate={showing ? { opacity: 1, x: 0 } : { opacity: 0, x: 20 }}
      transition={{ duration: 0.2 }}
      initial={false}
    >
      <div className="mb-1 flex">
        <strong>POV Camera</strong>
      </div>

      <motion.div>
        {SHORTCUTS.pov.items.map(shortcut => (
          <ShortcutRow key={shortcut.label} shortcut={shortcut} />
        ))}
      </motion.div>
    </motion.div>
  )
}

export const SpectatorCameraTipPanel = () => {
  const { isPointerLocked } = usePointerLock()
  // Flying waits for a click only while the mouse is the camera's: not with a drawing tool, or in someone else's view
  const isDrawing = useBoard(state => state.isOpen)
  const isFollowing = useLive(state => state.followingId !== undefined)
  const { showing } = useShowTimeout('spectator', {
    forceShow: !isPointerLocked && !isDrawing && !isFollowing,
  })

  return (
    <motion.div
      className="w-72 rounded-3xl bg-pp-panel/80 p-6"
      animate={showing ? { opacity: 1, x: 0 } : { opacity: 0, x: 20 }}
      transition={{ duration: 0.2 }}
      initial={false}
    >
      <div className="mb-1 flex">
        <strong>Spectator Camera</strong>
        <div className="flex-1" />
        <div>
          {isPointerLocked ? (
            <motion.div
              key={`on`}
              initial={{ opacity: 0, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
              style={{ color: '#4dd241' }}
              className="px-2"
            >
              ON
            </motion.div>
          ) : (
            <motion.div
              key={`idle`}
              initial={{ opacity: 0, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
              style={{ color: '#fa9e21' }}
              className="px-2"
            >
              IDLE
            </motion.div>
          )}
        </div>
      </div>

      <motion.div>
        {SHORTCUTS.spectator.items
          .filter(shortcut => !!shortcut.idle === !isPointerLocked)
          .map(shortcut => (
            <ShortcutRow key={shortcut.label} shortcut={shortcut} />
          ))}
      </motion.div>
    </motion.div>
  )
}

export const RtsCameraTipPanel = () => {
  const { showing } = useShowTimeout('rts', { duration: 5000 })

  return (
    <motion.div
      className="absolute w-72 rounded-3xl bg-pp-panel/80 p-6"
      animate={showing ? { opacity: 1, x: 0 } : { opacity: 0, x: 20 }}
      transition={{ duration: 0.2 }}
      initial={false}
    >
      <div className="mb-1 flex">
        <strong>RTS Camera</strong>
      </div>

      <motion.div>
        {SHORTCUTS.rts.items.map(shortcut => (
          <ShortcutRow key={shortcut.label} shortcut={shortcut} />
        ))}
      </motion.div>
    </motion.div>
  )
}
