import { useCallback, useEffect, useRef } from 'react'
import keycode from 'keycode'
import { get } from 'lodash'
import { isMobile } from 'react-device-detect'

import { useThree } from '@react-three/fiber'

import { getState, useInstance, useStore } from '@zus/store'
import {
  togglePlaybackAction,
  playbackJumpAction,
  changeControlsModeAction,
  resetRtsCameraAction,
  changePlaySpeedAction,
  changeSceneModeAction,
  toggleSettingsOptionAction,
  toggleBookmarkAction,
  updateSettingsOptionAction,
  addEventHistoryAction,
} from '@zus/actions'

import { useEventListener } from '@utils/hooks'
import { jumpToTimelineMarker } from '@highlander/hud/timeline'
import { toggleViewStyle } from '@highlander/view/viewStyle'
import type { HighlanderSettings } from '@highlander/settings'

type DisguiseView = HighlanderSettings['players']['disguiseView']

const DISGUISE_VIEWS: DisguiseView[] = ['auto', 'true', 'enemy', 'pov']
const DISGUISE_VIEW_LABELS: Record<DisguiseView, string> = {
  auto: 'Auto',
  true: 'Spectator view',
  enemy: 'Enemy view',
  pov: "POV player's view",
}

const highlanderOn = () => getState().settings.highlander?.enabled === true

/**
 * With the HUD hidden (U) these keys would save a changed setting that nothing on screen shows: the HUD's own, and the
 * POV's from another camera.
 */
const actsUnseen = (key: string) => {
  const { ui, scene } = getState()
  if (!ui.hudHidden) return false
  if (scene.controls.mode !== 'pov' && ['v', '4'].includes(key)) return true
  return ['h', 'i', 'n', 'p', 't'].includes(key)
}

/** Toggle a boolean setting and show the new state in the playback panel. */
const toggleSetting = (path: string, label: string) => {
  const enabled = !get(getState().settings, path)
  toggleSettingsOptionAction(path)
  addEventHistoryAction('setting', `${label}: ${enabled ? 'on' : 'off'}`)
}

const cycleDisguiseView = () => {
  const current = getState().settings.highlander?.players.disguiseView ?? 'auto'
  const next = DISGUISE_VIEWS[(DISGUISE_VIEWS.indexOf(current) + 1) % DISGUISE_VIEWS.length]
  updateSettingsOptionAction('highlander.players.disguiseView', next)
  addEventHistoryAction('highlanderSetting', `Disguise view: ${DISGUISE_VIEW_LABELS[next]}`)
}

/**
 * This is just a null object added to Scene to make it easier for us to handle
 * any desired key press behaviour if the user has the Canvas focused
 */
export const CanvasKeyHandler = () => {
  const { gl } = useThree()

  const controls = useStore(state => state.scene.controls)
  const isTabHeld = useRef(false)

  const canvasKeyDown = useCallback(
    (event: KeyboardEvent) => {
      try {
        // Leave Ctrl+1, Cmd+O, Alt+2 and so on to the browser
        if (event.ctrlKey || event.metaKey || event.altKey) return

        // GlobalKeyHandler opens the keys. On a German or French keyboard this is also the key code of [ or the comma.
        if (event.key === '?') return

        const key = keycode(event)
        if (actsUnseen(key)) return

        switch (key) {
          case 'space':
            event.preventDefault() // Space and the arrows would also scroll the page
            if (event.repeat) break
            togglePlaybackAction()
            break

          case 'left':
            event.preventDefault()
            playbackJumpAction('seekBackward')
            break

          case 'right':
            event.preventDefault()
            playbackJumpAction('seekForward')
            break

          case ',':
            playbackJumpAction('previousTick')
            break

          case '.':
            playbackJumpAction('nextTick')
            break

          case 'up':
            event.preventDefault()
            changePlaySpeedAction('faster')
            break

          case 'down':
            event.preventDefault()
            changePlaySpeedAction('slower')
            break

          case 'm':
            if (event.repeat) break
            changeSceneModeAction('next')
            break

          case 'n':
            if (event.repeat) break
            toggleSetting('ui.nameplate.enabled', 'Nameplates')
            break

          case 'o':
            if (event.repeat) break
            toggleSetting('ui.playerOutlines', 'Player outlines')
            break

          case 't':
            if (isMobile || event.repeat) break // Phones never show the chat
            toggleSetting('ui.showChat', 'Chat')
            break

          case 'b':
            if (event.repeat) break
            toggleBookmarkAction()
            break

          case '1':
            if (event.repeat) break // Prevent rapid camera cycling
            changeControlsModeAction('pov', { direction: event.shiftKey ? 'prev' : 'next' })
            break

          case '2':
            if (isMobile) break // Spectator camera not supported on mobile
            if (event.repeat) break
            changeControlsModeAction('spectator')
            break

          case '3':
            if (event.repeat) break
            if (getState().scene.controls.mode === 'rts') resetRtsCameraAction()
            else changeControlsModeAction('rts')
            break

          // ─── Highlander (contract section 6.2 item 10) ───
          // With Highlander off these keys do nothing (rule 7.4): no setting, no toast, and Tab keeps its default.

          case 'v':
            if (!highlanderOn() || event.repeat) break
            toggleSetting('highlander.pov.viewmodel', 'Viewmodel')
            break

          case 'i':
            if (!highlanderOn() || event.repeat) break
            cycleDisguiseView()
            break

          case 'x':
            if (!highlanderOn() || event.repeat) break
            toggleSetting('highlander.players.xrayGlow', 'Player glow through walls')
            break

          case '4':
            if (!highlanderOn() || event.repeat) break
            toggleSetting('highlander.pov.chase', 'Chase camera')
            break

          case 'p':
            if (!highlanderOn() || event.repeat) break
            toggleSetting('highlander.view.playerColumns', 'Player columns')
            break

          case 'h':
            if (!highlanderOn() || event.repeat) break
            toggleViewStyle()
            break

          case '[':
            jumpToTimelineMarker(-1)
            break

          case ']':
            jumpToTimelineMarker(1)
            break

          case 'tab':
            if (!highlanderOn()) break
            // Shift+Tab is the keyboard's way from the canvas to the toolbar; in flight Shift is the sprint key
            if (event.shiftKey && !document.pointerLockElement) break
            event.preventDefault() // Tab would move the focus away from the canvas
            isTabHeld.current = true
            useInstance.getState().setScoreboardOpen(true)
            break
        }
      } catch (error) {
        console.error(error)
      }
    },
    [controls] // eslint-disable-line react-hooks/exhaustive-deps
  )

  // The scoreboard closes on Tab keyup wherever the focus went. With the window's focus that keyup is lost, so then
  // too, but not when a click on the objective HUD opened it.
  const closeScoreboardOnTabUp = useCallback((event: KeyboardEvent) => {
    if (keycode(event) !== 'tab') return
    isTabHeld.current = false
    useInstance.getState().setScoreboardOpen(false)
  }, [])
  const closeHeldScoreboard = useCallback(() => {
    if (isTabHeld.current) useInstance.getState().setScoreboardOpen(false)
    isTabHeld.current = false
  }, [])

  // The canvas gets the focus from code (focusMainCanvas), which would draw the browser's focus ring around the view
  useEffect(() => {
    gl.domElement.style.outline = 'none'
  }, [gl])

  useEventListener('keydown', canvasKeyDown, gl.domElement)
  useEventListener('keyup', closeScoreboardOnTabUp, window)
  useEventListener('blur', closeHeldScoreboard, window)

  return null
}
