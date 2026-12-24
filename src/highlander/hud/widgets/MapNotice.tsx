// Map geometry notices (contract section 4.5 item 6). Top left, beside the toolbar buttons, where it
// clears the player panels, the killfeed and, from about 1100 px wide, the objective HUD; on phones, where the toolbar
// is a row along the top, centred below all of these. A timer only fades the notice out; D12 covers demo visuals, not
// notices.
//
//   mapStatus missing   "Map geometry for <map> is not available; players and objectives still play."
//   mapStatus error     "Map geometry for <map> failed to load; players and objectives still play."
//   ready, other folder "Using <folder> geometry for <map>" (a demo on another version of a converted map)
//
// Each notice shows for 8 s and has a close button.

import React, { useEffect, useState } from 'react'

import { useInstance, useStore } from '@zus/store'
import { useIsMobile } from '@utils/hooks'
import { cn } from '@utils/styling'
import { useExtrasStatus, useHlSetting } from '@highlander/extras/hooks'
import { HUD_LAYOUT } from '@highlander/objectives/layout'

const MESSAGE_MS = 8000
const FADE = 'opacity 400ms ease'
const MAX_WIDTH = '28rem'
/** Up to the objective HUD: its half width, the notice's own 4 rem and a gap. At least 200 px, to stay readable. */
const MAX_WIDTH_BESIDE_HUD = `min(${MAX_WIDTH}, max(200px, calc(50vw - ${HUD_LAYOUT.objectiveWidth / 2}px - 4.5rem)))`

// A number per loaded demo (0 without one), so the store selector returns a primitive (contract rule
// 1.6.4) that still changes when another demo loads: the notice shows again even when its text repeats.
const demoIds = new WeakMap<object, number>()
let nextDemoId = 1
const demoLoadId = (demo: object | undefined): number => {
  if (!demo) return 0
  let id = demoIds.get(demo)
  if (id === undefined) {
    id = nextDemoId++
    demoIds.set(demo, id)
  }
  return id
}

export const MapNotice = React.memo(() => {
  const map = useStore(s => s.scene.map)
  const state = useInstance(s => s.mapStatus.state)
  const folder = useInstance(s => s.mapStatus.folder)
  const demoId = useInstance(s => demoLoadId(s.parsedDemo))
  const isMobile = useIsMobile()
  const enabled = useHlSetting<boolean>('enabled')
  const objectiveHud = useHlSetting<boolean>('hud.objective')
  // Without a demo or its extras the objective HUD never draws; while they load it keeps its room, so the notice does
  // not reflow
  const extrasStatus = useExtrasStatus()
  const besideHud =
    enabled && objectiveHud && demoId > 0 && extrasStatus !== 'error' && extrasStatus !== 'disabled'

  const message =
    state === 'missing'
      ? `Map geometry for ${map} is not available; players and objectives still play.`
      : state === 'error'
        ? `Map geometry for ${map} failed to load; players and objectives still play.`
        : state === 'ready' && demoId > 0 && folder && folder.toLowerCase() !== map.toLowerCase()
          ? `Using ${folder} geometry for ${map}`
          : null

  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!message) {
      setVisible(false)
      return
    }
    setVisible(true)
    const timer = setTimeout(() => setVisible(false), MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [message, demoId])

  if (!message) return null

  return (
    <div className={cn('ui-layer hud-keep pointer-events-none items-start', isMobile ? 'justify-center' : 'justify-start')}>
      <div
        className={cn(
          'flex select-none items-start gap-2 rounded bg-pp-panel/80 px-2 py-1',
          isMobile ? 'mx-2 text-[11px] leading-[14px]' : 'ml-16 mt-4 text-xs'
        )}
        style={{
          marginTop: isMobile ? HUD_LAYOUT.mobileNoticeTop : undefined,
          maxWidth: isMobile ? undefined : besideHud ? MAX_WIDTH_BESIDE_HUD : MAX_WIDTH,
          opacity: visible ? 1 : 0,
          transition: FADE,
          pointerEvents: visible ? 'auto' : 'none',
        }}
        role="status"
      >
        <span>{message}</span>
        {state === 'error' && (
          <button type="button" className="shrink-0 underline" onClick={useInstance.getState().retryMap}>
            Try again
          </button>
        )}
        <button
          type="button"
          className="leading-none opacity-60 hover:opacity-100"
          aria-label="Dismiss"
          onClick={() => setVisible(false)}
        >
          ×
        </button>
      </div>
    </div>
  )
})
