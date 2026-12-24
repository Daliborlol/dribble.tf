import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream'

//
// ─── THE VIEWER ─────────────────────────────────────────────────────────────────
//
// Serves a built viewer (dist/) next to the sessions, so that one program is the whole site.
//

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
}

/** Written by scripts/precompress.mjs next to the file, for the ones that get much smaller. */
const COMPRESSED = [
  ['br', '.br'],
  ['gzip', '.gz'],
] as const

/** A download that nobody reads is ended: it holds a file, a connection and memory. */
const IDLE_MS = 60_000

const fileInfo = async (file: string) => {
  const info = await stat(file).catch(() => null)
  return info?.isFile() ? info : null
}

export const createSite = (directory: string) => {
  const root = path.resolve(directory)

  return async (request: IncomingMessage, response: ServerResponse) => {
    const { method } = request
    if (method !== 'GET' && method !== 'HEAD') {
      return void response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    }

    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://site').pathname)
    } catch {
      return void response.writeHead(400).end()
    }
    let file = path.join(root, pathname)
    const isInside = file === root || file.startsWith(root + path.sep)
    if (!isInside || pathname.includes('\0')) return void response.writeHead(404).end()

    let info = await fileInfo(file)
    if (!info && !path.extname(pathname)) {
      // The app has one page, whatever the path; a file that is missing stays missing
      file = path.join(root, 'index.html')
      info = await fileInfo(file)
    }
    if (!info) return void response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found')

    const accepted = String(request.headers['accept-encoding'] ?? '')
    let body = file
    let encoding: string | undefined
    for (const [name, suffix] of COMPRESSED) {
      if (!new RegExp(`\\b${name}\\b`).test(accepted)) continue
      const smaller = await fileInfo(file + suffix)
      if (!smaller) continue
      body = file + suffix
      info = smaller
      encoding = name
      break
    }

    const tag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}${encoding ?? ''}"`
    // Files under /assets/ have a hash of their content in the name; everything else is asked for again
    const isHashed = file.startsWith(path.join(root, 'assets') + path.sep)
    const headers: Record<string, string | number> = {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Accept-Encoding',
      ETag: tag,
    }
    if (request.headers['if-none-match'] === tag) return void response.writeHead(304, headers).end()
    headers['Content-Length'] = info.size
    if (encoding) headers['Content-Encoding'] = encoding

    response.writeHead(200, headers)
    if (method === 'HEAD') return void response.end()
    response.setTimeout(IDLE_MS, () => response.destroy())
    // Unlike pipe(), pipeline() closes the file when the browser stops the download
    pipeline(createReadStream(body), response, () => {})
  }
}
