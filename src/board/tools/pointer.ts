//
// ─── WHERE THE POINTER IS ───────────────────────────────────────────────────────
//
// For the keys that act on the spot under the pointer. Part of the viewer from the start and not of
// the tools, so that the very first key finds the pointer where it is.
//

/** The last known place, in client pixels. Off the scene, and after a finger, there is none. */
export const pointer = { clientX: 0, clientY: 0, isOnScene: false }

export const isSceneCanvas = (target: EventTarget | null): target is HTMLCanvasElement =>
  target instanceof HTMLCanvasElement && !!target.closest('#main-canvas')

const follow = (event: PointerEvent) => {
  pointer.clientX = event.clientX
  pointer.clientY = event.clientY
  pointer.isOnScene = event.pointerType !== 'touch' && isSceneCanvas(event.target)
}

window.addEventListener('pointermove', follow, { capture: true, passive: true })
window.addEventListener('pointerdown', follow, { capture: true, passive: true })
document.documentElement.addEventListener('pointerleave', () => (pointer.isOnScene = false))
