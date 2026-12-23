import { debounce } from 'lodash'

/**
 * Simple sleep helper function
 */

export const sleep = (millis: number) => {
  return new Promise(resolve => {
    return setTimeout(resolve, millis)
  })
}

/**
 * Function to force refocus on the main three.js canvas
 * (may be useful in case clicking certain UI causes focus to be lost)
 */

export const focusMainCanvas = debounce((): void => {
  try {
    const mainCanvas = document
      .getElementById(`main-canvas`)
      ?.getElementsByTagName('canvas')
      .item(0)

    mainCanvas?.focus?.({ preventScroll: true })
  } catch (error) {
    console.error(error)
  }
}, 20)

/**
 * Focus the canvas when nothing else has the keyboard: the playback and camera keys
 * listen on it only. A text field, slider or button that has the focus keeps it, and an
 * embed does not take the focus from the page around it.
 */

export const focusMainCanvasIfIdle = (): void => {
  const focused = document.activeElement
  if (focused && focused !== document.body) return
  if (window.self !== window.top && !document.hasFocus()) return

  focusMainCanvas()
}

/** The main pointer is a finger: a phone or tablet, not a laptop that also has a touch screen. */
export const isTouchScreen = (): boolean => window.matchMedia('(pointer: coarse)').matches

/**
 * Conditionally fetch map file from either 1. local assets or 2. Cloudfront
 * (becausing serving large static binaries on Netlify is really slow)
 * (TODO: ther should be some check if fetching from Cloudfront fails --
 * if so, it should always fallback to loading from local assets)
 */

/**
 * Read the current JS heap memory usage in megabytes (Chrome only).
 * Returns undefined on browsers that don't support performance.memory.
 */
export const readJsHeapMemoryMb = (): number | undefined => {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } })
    .memory
  if (!mem) return undefined
  return mem.usedJSHeapSize / (1024 * 1024)
}

/**
 * Check if performance logging is enabled via `?perf=true` URL parameter.
 */
export const isPerfLoggingEnabled = (): boolean => {
  try {
    return new URLSearchParams(window.location.search).get('perf') === 'true'
  } catch {
    return false
  }
}

export const getAsset = (endpoint: string): string => {
  let url = ''

  if (import.meta.env.PROD && !!import.meta.env.VITE_APP_ASSET_URL) {
    url += `${import.meta.env.VITE_APP_ASSET_URL}`
  }

  url += endpoint

  return url
}
