// Imported for its side effect (DemoViewer): the player, projectile, prop and pack files load through this.
//
// three's FileLoader (r163) copies every response through a stream that ignores read errors. A connection lost in the
// middle of a file leaves its load pending for good, and with it every later load of the same URL. Read without that
// stream, the load fails like an HTTP error does, and what waits for it shows its fallback and may ask again.

import * as THREE from 'three'

type FileData = string | ArrayBuffer

const loadWithProgress = THREE.FileLoader.prototype.load
const requests = new Map<string, Promise<FileData>>()

const requestFile = async (loader: THREE.FileLoader, url: string): Promise<FileData> => {
  const response = await fetch(url, {
    headers: loader.requestHeader,
    credentials: loader.withCredentials ? 'include' : 'same-origin',
  })
  if (!response.ok) {
    const message = `fetch for "${response.url}" responded with ${response.status}: ${response.statusText}`
    throw Object.assign(new Error(message), { response })
  }

  const data = await (loader.responseType === 'arraybuffer' ? response.arrayBuffer() : response.text())
  THREE.Cache.add(url, data)
  return data
}

THREE.FileLoader.prototype.load = function (url, onLoad, onProgress, onError) {
  const { manager, path, responseType } = this
  const file = manager.resolveURL((path ?? '') + url)
  const canRead = responseType === 'arraybuffer' || responseType === 'text'

  // Only that stream counts the bytes. Nothing here asks for progress: map models load through @utils/mapDownload
  if (onProgress || !canRead || THREE.Cache.get(file) !== undefined) {
    return loadWithProgress.call(this, url, onLoad, onProgress, onError)
  }

  let request = requests.get(file)
  if (!request) {
    request = requestFile(this, file).finally(() => requests.delete(file))
    requests.set(file, request)
  }

  manager.itemStart(file)
  request
    .then(onLoad, error => {
      manager.itemError(file)
      onError?.(error)
    })
    .finally(() => manager.itemEnd(file))
}
