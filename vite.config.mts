import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline, type Duplex } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

import { LiveServer } from './server/src/live.ts'

// Serves the local TF2 asset pack at /tf2-assets/ in `npm run dev` and `vite preview` (asset contract 3.3).
// The pack lives outside the repo (DRIBBLE_ASSET_PACK, default ~/tf2-pack), never under public/, so it never
// reaches dist/ or a deploy. A missing file answers 404 and never falls through to the SPA index.html.
const ASSET_PACK_PREFIX = '/tf2-assets'
const ASSET_PACK_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.dds': 'application/octet-stream',
  '.webp': 'image/webp',
}

function assetPackPlugin(): Plugin {
  const root = path.resolve(process.env.DRIBBLE_ASSET_PACK || path.join(os.homedir(), 'tf2-pack'))
  const notFound = (res: ServerResponse) => {
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain')
    res.setHeader('Cache-Control', 'no-cache')
    res.end('not found')
  }
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET, HEAD')
      res.end()
      return
    }
    let file: string
    try {
      // Mounted at the prefix, so req.url is the path inside the pack.
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://pack').pathname)
      if (pathname.includes('\0')) return notFound(res)
      file = path.resolve(root, '.' + pathname)
    } catch {
      return notFound(res)
    }
    if (!file.startsWith(root + path.sep)) return notFound(res)
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
    } catch {
      return notFound(res)
    }
    if (!stat.isFile()) return notFound(res)
    // A symlink inside the pack must not lead out of it: compare real paths (contract 3.3).
    try {
      const realRoot = fs.realpathSync(root)
      const real = fs.realpathSync(file)
      if (!real.startsWith(realRoot + path.sep)) return notFound(res)
      file = real
    } catch {
      return notFound(res)
    }
    res.statusCode = 200
    res.setHeader(
      'Content-Type',
      ASSET_PACK_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    )
    res.setHeader('Content-Length', String(stat.size))
    res.setHeader('Cache-Control', 'no-cache')
    if (req.method === 'HEAD') return void res.end()
    // Unlike pipe(), pipeline() closes the file when the browser aborts the download
    pipeline(fs.createReadStream(file), res, () => {})
  }
  // The raw request URL, checked before connect strips the prefix: '/tf2-assets/../x' must stay a 404.
  const guard = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const raw = req.url ?? ''
    if (
      raw === ASSET_PACK_PREFIX ||
      raw.startsWith(ASSET_PACK_PREFIX + '/') ||
      raw.startsWith(ASSET_PACK_PREFIX + '?')
    ) {
      req.url = raw.slice(ASSET_PACK_PREFIX.length) || '/'
      return handler(req, res)
    }
    next()
  }
  return {
    name: 'dribble-asset-pack',
    configureServer(server) {
      server.middlewares.use(guard)
    },
    configurePreviewServer(server) {
      server.middlewares.use(guard)
    },
  }
}

// Runs the live session server (server/) inside `npm run dev` and `vite preview`, at /live on the same address. The
// hosted site gets one only when it is built with VITE_LIVE_URL (src/live/config.ts).
const LIVE_PREFIX = '/live'

function livePlugin(): Plugin {
  const pathBelow = (url: string) =>
    url === LIVE_PREFIX || url.startsWith(LIVE_PREFIX + '/') || url.startsWith(LIVE_PREFIX + '?')
      ? url.slice(LIVE_PREFIX.length) || '/'
      : null

  const mount = ({ httpServer, middlewares }: ViteDevServer | PreviewServer) => {
    if (!httpServer) return
    let live: LiveServer | undefined
    // Not before it listens: when Vite restarts, the new server is configured while the old one still writes its sessions
    httpServer.once('listening', () => {
      live = new LiveServer({ dataDir: process.env.LIVE_DATA || path.resolve('server/data') })
      // A large demo on a slow line takes longer than the 5 minutes that are the default
      if ('requestTimeout' in httpServer) httpServer.requestTimeout = 0
    })
    const close = () => live?.close()
    httpServer.once('close', close)
    process.once('exit', close) // Ctrl+C ends the process without closing the server

    middlewares.use((req, res, next) => {
      const url = pathBelow(req.url ?? '')
      if (url === null || !live) return next()
      void live.request(req, res, url)
    })
    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = pathBelow(req.url ?? '')
      if (url === null) return // Vite's own socket
      if (live) live.upgrade(req, socket, head, url)
      else socket.destroy()
    })
  }

  return { name: 'dribble-live', configureServer: mount, configurePreviewServer: mount }
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tsconfigPaths(), nodePolyfills({ include: ['events'] }), assetPackPlugin(), livePlugin()],
  server: {
    // The stored sessions of the live server: every drawing would reload the page
    watch: { ignored: ['**/server/data/**'] },
  },
  build: {
    // Vite writes files under 4 KB into the script as base64. For the kill icons that was a third of the main bundle,
    // while a match shows a few dozen of them. skull.png stands in for unknown icons, crit.png is a background.
    assetsInlineLimit: file =>
      /\/assets\/kill_icons\/(?!(skull|crit)\.png)/.test(file.replace(/\\/g, '/'))
        ? false
        : undefined,
    rollupOptions: {
      output: {
        // three.js and React change far less often than the app: in chunks of their own they stay cached over a deploy.
        // Only packages that import nothing from the rest, so no chunk cycle, and only three's core: its loaders stay
        // in the lazy chunks that import them (asset contract 3.6).
        manualChunks: id =>
          /\/node_modules\/three\/build\//.test(id)
            ? 'three'
            : /\/node_modules\/(react|react-dom|scheduler)\//.test(id)
              ? 'react'
              : undefined,
      },
    },
  },
})
