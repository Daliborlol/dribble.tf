// Download of the map model that is loading or shown. three's FileLoader cannot stop a request, and a connection
// lost in the middle of a file leaves its promise pending for good, also for every later request of that URL.

import type { Download } from '@constants/types'
import { addDownloadAction, updateDownloadAction } from '@zus/actions'
import { dispatch } from '@zus/store'

interface MapModelDownload {
  folder: string
  url: string
  controller: AbortController
  bytes: Promise<ArrayBuffer>
}

/** One model at a time: kept after the download, so another render mode of the same map does not fetch it again. */
let current: MapModelDownload | null = null

/** Stops and forgets the model of any map folder other than `folder`. */
export function dropOtherMapModels(folder: string | undefined) {
  if (!current || current.folder === folder) return
  const { url, controller } = current
  current = null
  controller.abort()
  dispatch({ type: 'REMOVE_DOWNLOAD', payload: { url } })
}

/**
 * The bytes of a map model, with a row in the downloads overlay while they arrive. A second call for the same URL
 * (another version name of the map, another render mode) joins the first. Rejects on a dropped connection, and with
 * `error.response` set on an HTTP error; the next call then tries again.
 */
export function loadMapModel(folder: string, url: string, name: string): Promise<ArrayBuffer> {
  if (current?.url === url) return current.bytes
  dropOtherMapModels(undefined)

  const controller = new AbortController()
  let listed = false
  const bytes = fetchBytes(url, controller.signal, (loaded, total) => {
    if (current !== download) return
    if (!listed) addDownloadAction({ type: 'map', name, url })
    listed = true
    // Content-Length is the size on the wire, so a compressed response passes 100 % before its end
    if (total) updateDownloadAction(url, { progress: Math.min(99, (loaded / total) * 100), size: total })
    else updateDownloadAction(url, { progress: 0, received: loaded })
  })
  const download: MapModelDownload = { folder, url, controller, bytes }
  current = download

  const finish = (update: Partial<Download>) => {
    if (current === download) dispatch({ type: 'UPDATE_DOWNLOAD', payload: { url, ...update } })
  }
  bytes.then(
    () => finish({ status: 'success', progress: 100 }),
    () => {
      finish({ status: 'error' })
      if (current === download) current = null
    }
  )
  return bytes
}

async function fetchBytes(
  url: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void
): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw Object.assign(new Error(`${url} answered ${response.status}`), { response })
  }
  if (!response.body) return response.arrayBuffer()

  const total = Number(response.headers.get('content-length')) || 0
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.length
    onProgress(loaded, total)
  }

  const bytes = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes.buffer
}
