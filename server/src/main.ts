import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { OpenCount } from './limits.ts'
import { LiveServer } from './live.ts'
import { createSite } from './site.ts'

//
// ─── THE PROGRAM ────────────────────────────────────────────────────────────────
//
// The session server on its own: `npm run live`, or the Docker image. It serves the built viewer
// too when there is one, so one address has everything. server/README.md lists the settings.
//

const here = path.dirname(fileURLToPath(import.meta.url))

const setting = (name: string, fallback: string) => process.env[name]?.trim() || fallback

const numberSetting = (name: string, fallback: number) => {
  const value = Number(setting(name, String(fallback)))
  if (Number.isFinite(value) && value >= 0) return value
  console.error(`[live] ${name} is not a number, using ${fallback}`)
  return fallback
}

const flagSetting = (name: string) => {
  const value = setting(name, 'off').toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(value)) return true
  if (!['0', 'false', 'no', 'off'].includes(value)) {
    console.error(`[live] ${name} is neither 1 nor 0, using 0`)
  }
  return false
}

/** Sites as browsers name them: without a path, in small letters, without the usual port. */
const originsSetting = (name: string) =>
  setting(name, '')
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean)
    .flatMap(entry => {
      if (entry === '*') return ['*']
      try {
        const { protocol, origin } = new URL(entry)
        if (protocol === 'https:' || protocol === 'http:') return [origin]
      } catch {
        // said below
      }
      console.error(`[live] ${name}: "${entry}" is no address like https://example.com, leaving it out`)
      return []
    })

const MB = 1024 * 1024
const PREFIX = '/live'
/** Files of the viewer sent to one visitor at the same time. A room full of people can share one address. */
const MAX_FILES_PER_VISITOR = 300

const port = numberSetting('PORT', 8080)
const host = setting('HOST', '0.0.0.0')
const dataDir = setting('LIVE_DATA', path.join(here, '..', 'data'))
const siteDir = setting('LIVE_SITE', path.join(here, '..', '..', 'dist'))

const live = new LiveServer({
  dataDir,
  maxDemoBytes: numberSetting('LIVE_MAX_DEMO_MB', 300) * MB,
  maxDiskBytes: numberSetting('LIVE_MAX_DISK_MB', 20 * 1024) * MB,
  maxSessions: numberSetting('LIVE_MAX_SESSIONS', 2000),
  keepDays: numberSetting('LIVE_KEEP_DAYS', 7),
  allowedOrigins: originsSetting('LIVE_ORIGINS'),
  trustProxy: flagSetting('LIVE_TRUST_PROXY'),
})

const openFiles = new OpenCount(MAX_FILES_PER_VISITOR)
const site = existsSync(path.join(siteDir, 'index.html')) ? createSite(siteDir) : null

/** The path below /live, or null when it is not one of ours. */
const livePath = (url: string) =>
  url === PREFIX || url.startsWith(`${PREFIX}/`) || url.startsWith(`${PREFIX}?`)
    ? url.slice(PREFIX.length) || '/'
    : null

const server = createServer((request, response) => {
  const url = livePath(request.url ?? '/')
  if (url !== null) return void live.request(request, response, url)
  if (site) {
    const visitor = live.visitorOf(request)
    if (!openFiles.take(visitor)) return void response.writeHead(429).end()
    response.once('close', () => openFiles.release(visitor))
    return void site(request, response).catch(() => response.destroy())
  }
  response.writeHead(404, { 'Content-Type': 'text/plain' })
  response.end('The session server runs. There is no built viewer to show here.')
})

server.on('upgrade', (request, socket, head) => {
  const url = livePath(request.url ?? '/')
  if (url === null) return void socket.destroy()
  live.upgrade(request, socket, head, url)
})

// The default would cut off a large demo on a slow line after 5 minutes; uploads have their own idle limit
server.requestTimeout = 0
server.headersTimeout = 30_000

server.on('error', error => {
  console.error(`[live] cannot listen on ${host}:${port}: ${error.message}`)
  process.exit(1)
})

try {
  await live.ready
} catch (error) {
  const who = process.getuid ? ` as user ${process.getuid()}` : ''
  console.error(`[live] the data folder ${path.resolve(dataDir)} cannot be used${who}: ${String(error)}`)
  console.error('[live] Set LIVE_DATA to a folder this user may write to, or change its owner (chown).')
  process.exit(1)
}

server.listen(port, host, () => {
  const address = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`
  console.log(`[live] ${site ? `viewer and sessions on ${address}` : `sessions on ${address}${PREFIX}`}`)
  console.log(`[live] stored in ${path.resolve(dataDir)}`)
})

let isEnding = false
const end = () => {
  if (isEnding) return
  isEnding = true
  live.close()
  server.close(() => process.exit(0))
  server.closeIdleConnections()
  // A download that is still running
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGTERM', end)
process.on('SIGINT', end)
