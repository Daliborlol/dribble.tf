import { useEffect, useRef } from 'react'
import keycode from 'keycode'

import {
  cancelStroke,
  closeDrawing,
  deepenCut,
  deleteSelected,
  holdLaser,
  openDrawing,
  pingAtPointer,
  selectTool,
  toggleDepth,
  togglePin,
  undoCutStep,
} from '@board/tools/actions'
import { cutKey } from '@board/tools/keys'
import { forgetSteps, redoBoard, undoBoard } from '@board/edit'
import { boardMapOf } from '@board/scene'
import { getActiveTool, useBoard, type BoardTool } from '@board/store'
import { followHook } from '@live/hooks'
import { useLive } from '@live/store'

import { getState, useInstance, useStore } from '@zus/store'
import {
  popUIPanelAction,
  setHudHiddenAction,
  setStickersPanelOpenAction,
  toggleMapCenterPickerAction,
  toggleShortcutsAction,
} from '@zus/actions'
import { DrawingActivation } from '@constants/types'

import { useEventListener } from '@utils/hooks'
import { focusMainCanvasIfIdle } from '@utils/misc'
import { clearNotice } from '@utils/notice'

// Inputs that take no text; they keep the focus after a click, e.g. in the settings
const NON_TEXT_INPUT_TYPES = ['checkbox', 'radio', 'range', 'button', 'submit', 'file']

function isTextEntryTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.includes(target.type)

  return (
    target.isContentEditable ||
    !!target.closest(
      'textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]'
    )
  )
}

// A toolbar button used with the keyboard still has the focus; let go of it, or Space would open the panel again
const popPanel = () => {
  if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
  popUIPanelAction()
}

/** F held longer than this goes back on release, and K held longer than this is the laser. */
const HOLD_MS = 250

const TOOL_KEYS: Record<string, BoardTool> = {
  '5': 'arrow',
  '6': 'pen',
  '7': 'sightline',
  '8': 'circle',
  '9': 'text',
  '0': 'eraser',
}

/** One press of F or Shift+F, until it is let go of. */
type DrawKeyPress = {
  at: number
  before: { isOpen: boolean; tool: BoardTool }
  hasDrawn: boolean
  /** Set when the key goes up during a stroke, which ends first. */
  heldMs?: number
}

const isBrushOn = () => getActiveTool() === 'screen'

// The bar with the tools and the sticker palette are part of the HUD
const showHud = () => {
  if (getState().ui.hudHidden) setHudHiddenAction(false)
}

const openTool = (tool?: BoardTool) => {
  showHud()
  openDrawing(tool)
}

/** Esc: the first of these that is there. */
const onEscape = () => {
  if (cancelStroke()) return

  const { ui, drawing } = getState()
  const { mapCenterPickerActive, notice } = useInstance.getState()
  const { isOpen, selectedId } = useBoard.getState()

  if (ui.hudHidden) setHudHiddenAction(false) // Before the rest, which is hidden with it
  else if (mapCenterPickerActive) toggleMapCenterPickerAction(false)
  else if (ui.activePanels.length > 0) popPanel()
  else if (isOpen) closeDrawing()
  else if (drawing.stickersPanelOpen) setStickersPanelOpenAction(false)
  else if (selectedId) useBoard.setState({ selectedId: undefined })
  else if (notice?.state === 'error') clearNotice()
  else if (followHook.isActive) followHook.takeOver?.()
}

/** The keys that work wherever the focus is, except in a text field. CanvasKeyHandler has those of the scene. */
export const GlobalKeyHandler = () => {
  const drawKey = useRef<DrawKeyPress | null>(null)
  const isPointerDown = useRef(false)
  const pointKey = useRef<{ timer: ReturnType<typeof setTimeout>; isLaser: boolean } | null>(null)

  const pressDrawKey = (tool?: BoardTool) => {
    const { isOpen, tool: before } = useBoard.getState()
    drawKey.current = {
      at: performance.now(),
      before: { isOpen, tool: before },
      hasDrawn: false,
    }
    if (getState().ui.activePanels.length > 0) popPanel()
    if (isOpen && (!tool || tool === before)) closeDrawing()
    else openTool(tool)
  }

  /** After a tap drawing stays on or off. After holding the key, or drawing meanwhile, all is as before. */
  const endDrawKey = ({ before, hasDrawn, heldMs = 0 }: DrawKeyPress) => {
    drawKey.current = null
    const isHoldMode = getState().settings.drawing.activation === DrawingActivation.HOLD
    if (!isHoldMode && !hasDrawn && heldMs <= HOLD_MS) return
    // The text tool waits for what is being typed
    if (isTextEntryTarget(document.activeElement)) return

    if (before.isOpen && !isHoldMode) {
      openDrawing(before.tool)
    } else {
      closeDrawing()
      if (isHoldMode || useBoard.getState().tool === 'screen') useBoard.setState({ tool: before.tool })
    }
  }

  const releaseDrawKey = () => {
    const press = drawKey.current
    if (!press || press.heldMs !== undefined) return
    press.heldMs = performance.now() - press.at
    if (!isPointerDown.current) endDrawKey(press)
  }

  const pressPointKey = () => {
    const press = {
      isLaser: false,
      timer: setTimeout(() => {
        press.isLaser = true
        holdLaser(true)
      }, HOLD_MS),
    }
    pointKey.current = press
  }

  const releasePointKey = ({ isTap }: { isTap: boolean }) => {
    const press = pointKey.current
    if (!press) return
    pointKey.current = null
    clearTimeout(press.timer)
    if (press.isLaser) holdLaser(false)
    else if (isTap) pingAtPointer()
  }

  const releaseCutKey = ({ isTap }: { isTap: boolean }) => {
    if (isTap && cutKey.isHeld && !cutKey.isUsed) deepenCut()
    cutKey.isHeld = false
  }

  const onKeyDown = (event: KeyboardEvent) => {
    try {
      if (isTextEntryTarget(event.target)) return

      // Leave Ctrl+F, Cmd+C, Alt+1 and so on to the browser; only undo and redo take Ctrl or Cmd
      const key = keycode(event)
      if (event.altKey || ((event.ctrlKey || event.metaKey) && key !== 'z')) return

      // By its character: every layout has it on another key
      if (event.key === '?') {
        if (!event.repeat) toggleShortcutsAction()
        return
      }

      if (key === 'z') {
        if (isBrushOn()) {
          if (!event.shiftKey) useInstance.getState().drawingCanvas?.undo()
        } else if (event.shiftKey) {
          redoBoard()
        } else {
          undoBoard()
        }
        return
      }

      // Only undo and redo go on while their key is held
      if (event.repeat) return

      if (TOOL_KEYS[key]) {
        showHud()
        selectTool(TOOL_KEYS[key])
        return
      }

      switch (key) {
        case 'esc':
          onEscape()
          break

        case 'f':
          pressDrawKey(event.shiftKey ? 'screen' : undefined)
          break

        case 'g': {
          const isOpen = getState().drawing.stickersPanelOpen && !getState().ui.hudHidden
          showHud()
          setStickersPanelOpenAction(!isOpen)
          break
        }

        case 'j':
          if (event.shiftKey) {
            undoCutStep()
          } else {
            cutKey.isHeld = true
            cutKey.isUsed = false
          }
          break

        case 'k':
          pressPointKey()
          break

        case 'l':
          if (useBoard.getState().isOpen) toggleDepth()
          break

        case 'y':
          togglePin()
          break

        case 'u':
          setHudHiddenAction(!getState().ui.hudHidden)
          break

        case 'c':
          // The cameras fly down with C, so it clears nothing on the map
          if (isBrushOn() && !document.pointerLockElement) useInstance.getState().drawingCanvas?.clear()
          break

        case 'backspace':
        case 'delete':
          if (useBoard.getState().selectedId) deleteSelected()
          break
      }
    } catch (error) {
      console.error(error)
    }
  }

  const onKeyUp = (event: KeyboardEvent) => {
    switch (keycode(event)) {
      case 'f':
        releaseDrawKey()
        break
      case 'j':
        releaseCutKey({ isTap: true })
        break
      case 'k':
        releasePointKey({ isTap: true })
        break
      case 'enter':
      case 'space':
        // What the key has pressed may be gone, and the focus with it. Not for Tab: Shift+Tab goes past the page itself.
        setTimeout(() => {
          if (getState().ui.activePanels.length === 0) focusMainCanvasIfIdle()
        })
        break
    }
  }

  // The keyup of a held key is lost with the window's focus
  const onBlur = () => {
    isPointerDown.current = false
    const press = drawKey.current
    if (press) {
      press.heldMs ??= performance.now() - press.at
      endDrawKey(press)
    }
    releaseCutKey({ isTap: false })
    releasePointKey({ isTap: false })
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement)) return
    isPointerDown.current = true
    if (drawKey.current) drawKey.current.hasDrawn = true
  }

  const onPointerUp = (event: PointerEvent) => {
    const inPanel = event.target instanceof Element && !!event.target.closest('[data-toggle-panel]')
    isPointerDown.current = false

    // the click follows the pointerup within the same task
    setTimeout(() => {
      // F was let go of during the stroke, which has ended now
      if (drawKey.current?.heldMs !== undefined) endDrawKey(drawKey.current)

      // A click on the HUD leaves the focus on the page or on the clicked button, where Space would press the button
      // again. Give the keyboard back to the canvas, unless the click was in a panel that is still open afterwards.
      if (inPanel && getState().ui.activePanels.length > 0) return
      // The question for a name keeps it until it is answered
      if (useLive.getState().invitation) return
      if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
      focusMainCanvasIfIdle()
    })
  }

  useEventListener('keydown', onKeyDown, window)
  useEventListener('keyup', onKeyUp, window)
  useEventListener('blur', onBlur, window)

  // Another map keeps its drawings, but what is no longer on screen is neither selected nor undone. Not an effect on
  // the map: a setup is applied right after its map has loaded, before the next render, and can be undone.
  useEffect(
    () =>
      useStore.subscribe(({ scene }, { scene: previous }) => {
        if (scene.map === previous.map || boardMapOf(scene.map) === boardMapOf(previous.map)) return
        forgetSteps()
        useBoard.setState({ selectedId: undefined })
      }),
    []
  )

  // Captured, because a sticker or a tool may keep the event for itself. The handlers only use refs.
  useEffect(() => {
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerUp, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return null
}
