import { useRef, useLayoutEffect, CSSProperties, useEffect, useState } from 'react'
import CanvasDraw from 'react-canvas-draw'
import { motion } from 'framer-motion'

import { selectActiveTool, useBoard } from '@board/store'
import { useIsBarCompact } from '@board/ui/layout'
import { getState, useStore, useInstance } from '@zus/store'
import { setDrawingBrushColorAction, setDrawingBrushRadiusAction } from '@zus/actions'
import { BRUSH_COLOR_OPTIONS, BRUSH_RADIUS_OPTIONS } from '@constants/drawing'
import { cn } from '@utils/styling'

/**
 * The flat brush on the glass: the tool 'screen'. It draws on the screen, not on the map, nobody else sees it, and it
 * has its own undo and clear. The drawing bar has the buttons for those; colour and size are here.
 */
export const DemoDrawing = () => {
  const drawingCanvasRef = useRef<CanvasDraw | null>(null)
  const setDrawingCanvas = useInstance(state => state.setDrawingCanvas)
  const enabled = useBoard(state => selectActiveTool(state) === 'screen')
  const isBarCompact = useIsBarCompact()
  const isCut = useBoard(state => state.cut !== null)
  const brushColor = useStore(state => state.drawing.brushColor)
  const brushRadius = useStore(state => state.drawing.brushRadius)

  // the four full-screen CanvasDraw canvases and their rAF loop mount with the first use of the tool
  const [mountCanvas, setMountCanvas] = useState(false)
  useEffect(() => {
    if (enabled) setMountCanvas(true)
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    return () => {
      if (getState().settings.drawing.autoClear) drawingCanvasRef.current?.clear()
    }
  }, [enabled])

  const drawingCanvasStyle: CSSProperties = {
    position: 'absolute',
    width: '100%',
    height: '100%',
    background: 'none',
    pointerEvents: enabled ? 'auto' : 'none',
    cursor: enabled ? 'crosshair' : 'auto',
  }

  useLayoutEffect(() => {
    if (drawingCanvasRef.current) {
      setDrawingCanvas(drawingCanvasRef.current)
    }
  }, [drawingCanvasRef, setDrawingCanvas, mountCanvas])

  return (
    <>
      {mountCanvas && (
        <CanvasDraw
          ref={drawingCanvasRef}
          style={drawingCanvasStyle}
          brushColor={brushColor}
          brushRadius={brushRadius}
          lazyRadius={6}
          hideInterface
          hideGrid
        />
      )}

      <div
        className={cn(
          'pointer-events-none absolute inset-0 flex items-end justify-center overflow-hidden [transition:0.3s_ease_all]',
          // at offset 0 this outline lies outside the viewport, yet it keeps a full-screen layer with four
          // rastered tiles (8.4 MB, a full-screen blend per frame) alive; transparent paints nothing until the tool opens
          enabled ? '[outline:8px_solid_rgba(0,0,0,0.6)]' : '[outline:8px_solid_transparent]',
          enabled && '-outline-offset-8'
        )}
      >
        <motion.div
          className={cn(
            'hud-part flex items-center gap-3 rounded-2xl bg-black/80 px-3 py-2 text-white',
            // Above the drawing bar, which is above the playback bar or, on phones, in its place, and above the note
            // about an open roof
            isBarCompact ? (isCut ? 'mb-[10.5rem]' : 'mb-[7.25rem]') : isCut ? 'mb-[18.5rem]' : 'mb-[16.25rem]',
            enabled ? 'pointer-events-auto' : 'pointer-events-none'
          )}
          role="toolbar"
          aria-label="Screen brush"
          aria-hidden={!enabled}
          animate={
            enabled
              ? { opacity: 1, y: 0, visibility: 'visible' }
              : { opacity: 0, y: 20, transitionEnd: { visibility: 'hidden' } }
          }
          transition={{ duration: 0.2 }}
          initial={false}
        >
          <div className="flex items-center gap-1.5">
            {BRUSH_COLOR_OPTIONS.map(({ color, label }) => (
              <button
                key={color}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={brushColor === color}
                className={cn(
                  'h-6 w-6 rounded-full border-2 border-white/25 transition-transform hover:scale-110 max-md:h-8 max-md:w-8',
                  brushColor === color && 'scale-110 border-white'
                )}
                style={{ backgroundColor: color }}
                onClick={() => setDrawingBrushColorAction(color)}
              />
            ))}
          </div>

          <div className="flex items-center">
            {BRUSH_RADIUS_OPTIONS.map(({ label, size }) => (
              <button
                key={size}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={brushRadius === size}
                className={cn(
                  'inline-flex h-8 w-8 items-center justify-center rounded-xl transition-colors hover:bg-white/20 max-md:h-10',
                  brushRadius === size && 'bg-white text-black hover:bg-white'
                )}
                onClick={() => setDrawingBrushRadiusAction(size)}
              >
                <span className="rounded-full bg-current" style={{ width: size * 2, height: size * 2 }} />
              </button>
            ))}
          </div>
        </motion.div>
      </div>
    </>
  )
}
