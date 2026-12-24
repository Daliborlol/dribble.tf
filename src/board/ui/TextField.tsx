import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { BOARD_LIMITS } from '@live/shared/board'
import { focusMainCanvasIfIdle } from '@utils/misc'

type TextFieldProps = {
  color: string
  text: string
  onKeep: (text: string) => void
  onDrop: () => void
}

/** A line of text at its spot on the map. Enter keeps it, Esc drops it, and going elsewhere keeps what is there. */
const TextField = ({ color, text, onKeep, onDrop }: TextFieldProps) => {
  const input = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  const fit = () => {
    const field = input.current
    if (!field) return
    field.style.width = '0'
    field.style.width = `${Math.min(280, Math.max(130, field.scrollWidth + 4))}px`
  }
  useLayoutEffect(fit, [])

  return (
    <input
      ref={input}
      type="text"
      defaultValue={text}
      maxLength={BOARD_LIMITS.textLength}
      placeholder="Type, then Enter"
      aria-label="Text on the map"
      autoComplete="off"
      autoCapitalize="sentences"
      spellCheck={false}
      enterKeyHint="done"
      // 16 px on phones, or iOS zooms the page to the field
      className="box-content h-[26px] select-text rounded-md border-2 bg-black/80 px-2 text-[14px] font-bold outline-none placeholder:font-normal placeholder:text-white/50 [@media(pointer:coarse)]:text-[16px]"
      style={{ color: color === '#111111' ? '#ffffff' : color, borderColor: color }}
      onInput={fit}
      onKeyDown={event => {
        // The keys of the viewer are for the viewer
        event.stopPropagation()
        // Enter and Esc also end what an input method is composing
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') onKeep(event.currentTarget.value)
        if (event.key === 'Escape') onDrop()
      }}
      onBlur={event => {
        // Another window: the field still has the focus here when the user comes back
        if (document.activeElement !== event.currentTarget) onKeep(event.currentTarget.value)
      }}
    />
  )
}

export type OpenTextField = {
  /** Where the spot is, in pixels of the canvas; null while it is out of view. */
  moveTo: (place: { x: number; y: number } | null) => void
  /** As going elsewhere does. */
  keep: () => void
  /** Without a word. */
  close: () => void
}

/**
 * Opens a text field over the scene. Call it in the handler of a pointer event: a phone shows its keyboard only when the
 * field gets the focus right there.
 */
export const openTextField = (
  scene: HTMLElement,
  { color, text = '', onDone }: { color: string; text?: string; onDone: (text: string | null) => void }
): OpenTextField => {
  const place = document.createElement('div')
  // Above the names of the players, which are in the same layer
  place.style.cssText = 'position:absolute;top:0;left:0;z-index:1000000000'
  scene.appendChild(place)
  const root = createRoot(place)

  let isOpen = true
  const close = () => {
    isOpen = false
    place.remove()
    // A root cannot go in the middle of its own event
    setTimeout(() => root.unmount())
    focusMainCanvasIfIdle()
  }
  const finish = (result: string | null) => {
    if (!isOpen) return // removing the field takes its focus, which is one more blur
    close()
    onDone(result)
  }

  flushSync(() => root.render(<TextField color={color} text={text} onKeep={finish} onDrop={() => finish(null)} />))
  return {
    moveTo(at) {
      // Not hidden: that would take its focus
      place.style.opacity = at ? '' : '0'
      if (!at) return
      // Kept inside with CSS, whose percentages follow the field while one types: past the edge, the browser would
      // scroll the whole scene to the caret
      const x = `clamp(8px, calc(${at.x}px - 50%), calc(${scene.clientWidth}px - 100% - 8px))`
      const y = `max(8px, calc(${at.y}px - 100% - 14px))`
      place.style.transform = `translate(${x}, ${y})`
    },
    keep: () => finish(place.querySelector('input')?.value ?? null),
    close: () => isOpen && close(),
  }
}
