import { useRef, useCallback } from 'react'
import keycode from 'keycode'

import { useStore, useInstance } from '@zus/store'
import {
  clearStickersAction,
  deleteSelectedStickerAction,
  popUIPanelAction,
  redoStickersAction,
  setStickersPanelOpenAction,
  toggleMapCenterPickerAction,
  toggleUIDrawingAction,
  undoStickersAction,
} from '@zus/actions'
import { DrawingTool } from '@constants/types'

import { useEventListener } from '@utils/hooks'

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

/**
 * This is just a null object added to Scene to make it easier for us to handle
 * any global key press behaviour
 */
export const GlobalKeyHandler = () => {
  const isDrawKeyHeld = useRef(false)

  const settings = useStore(state => state.settings)
  const drawing = useStore(state => state.drawing)
  const drawingCanvas = useInstance(state => state.drawingCanvas)
  const activePanels = useStore(state => state.ui.activePanels)
  const mapCenterPickerActive = useInstance(state => state.mapCenterPickerActive)

  const canvasKeyDown = useCallback(
    (event: KeyboardEvent) => {
      try {
        if (isTextEntryTarget(event.target)) return

        // Leave Ctrl+F, Cmd+C, Alt+1 and so on to the browser; only undo and redo take Ctrl or Cmd
        const key = keycode(event)
        if (event.altKey || ((event.ctrlKey || event.metaKey) && key !== 'z')) return

        switch (key) {
          case 'esc':
            if (mapCenterPickerActive) {
              toggleMapCenterPickerAction(false)
            } else if (activePanels.length > 0) {
              popUIPanelAction()
            } else if (drawing.enabled) {
              // Also support dismissing the drawing UI by using Esc key
              toggleUIDrawingAction(false)
            } else if (drawing.stickersPanelOpen) {
              setStickersPanelOpenAction(false)
            }
            break

          case 'f':
            if (event.repeat) break
            isDrawKeyHeld.current = true
            popUIPanelAction()
            toggleUIDrawingAction()
            break

          case 'g':
            if (event.repeat) break
            setStickersPanelOpenAction(!drawing.stickersPanelOpen)
            break

          case 'c':
            if (document.pointerLockElement) break // the spectator camera flies down with C
            if (drawing.enabled && drawing.tool === DrawingTool.BRUSH) {
              drawingCanvas?.clear()
            } else if (drawing.stickersPanelOpen) {
              clearStickersAction()
            }
            break

          case 'z':
            if (drawing.enabled && drawing.tool === DrawingTool.BRUSH) {
              drawingCanvas?.undo()
            } else if (event.shiftKey) {
              redoStickersAction()
            } else {
              undoStickersAction()
            }
            break

          case 'backspace':
          case 'delete':
            if (drawing.selectedStickerId) {
              deleteSelectedStickerAction()
            }
            break
        }
      } catch (error) {
        console.error(error)
      }
    },
    [activePanels, drawing, drawingCanvas, mapCenterPickerActive] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const releaseDrawKey = useCallback(() => {
    if (!isDrawKeyHeld.current) return
    isDrawKeyHeld.current = false
    if (settings.drawing.activation === 'hold') toggleUIDrawingAction(false)
  }, [settings])

  const canvasKeyUp = useCallback(
    (event: KeyboardEvent) => {
      if (keycode(event) === 'f') releaseDrawKey()
    },
    [releaseDrawKey]
  )

  useEventListener('keydown', canvasKeyDown, window)
  useEventListener('keyup', canvasKeyUp, window)
  useEventListener('blur', releaseDrawKey, window) // the keyup of a held F is lost with the window's focus

  return null
}
