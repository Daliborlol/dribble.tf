// Drives the real thing for tests: builds this checkout with a session server, starts the server of server/ with the
// built viewer, opens as many browser pages as the test wants (each a person of their own) and hands them to a script.
//
//   node scripts/live/drive.mjs <script.mjs> [--out <dir>] [--pack <asset pack dir>] [--no-live] [--timeout <s>]
//
// The script's default export gets the tools below. It fails the run by throwing. Browser: the one of
// scripts/hl/harness (see its README for the setup).
//
//   open({ name, size: [w, h], touch, demo, map, session, query, waitReady }) -> page   a new person's page
//   shot(page, name)          a screenshot in the out folder
//   until(fn, what, ms)       waits for fn() to be truthy
//   sleep(ms), log(text), check(condition, what)
//   server { url, stop(), start() }       the session server, for restarts; the data stays
//   demoUrl(file)             a link to a demo file (?demoUrl=), demoPath(file) its path on disk
//   errors                    page errors and console errors so far, by page name
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { loadPlaywright, resolveBrowser, resolvePlaywright } from '../hl/harness/lib/setup.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'live-drive')

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const scriptPath = args.find((arg, i) => !arg.startsWith('--') && !['--out', '--pack'].includes(args[i - 1]))
if (!scriptPath) {
  console.error('usage: node scripts/live/drive.mjs <script.mjs> [--out dir] [--pack dir] [--no-live]')
  process.exit(2)
}
const outDir = path.resolve(option('--out', path.join(CACHE, 'out', path.basename(scriptPath, '.mjs'))))
const packDir = option('--pack', '')
const demoDirs = [process.env.DRIBBLE_DEMOS, path.join(ROOT, 'public', 'samples')].filter(Boolean)
const started = Date.now()
const log = text => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}] ${text}`)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// ─── BUILD ────────────────────────────────────────────────────────────────────────

const walk = directory =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name)
    return entry.isDirectory() ? walk(file) : [file]
  })

async function buildSite() {
  const live = flag('--no-live') ? '' : '/live'
  const pack = packDir ? '/tf2-assets/' : ''
  const hash = crypto.createHash('sha256').update(live + pack)
  const files = [
    ...walk(path.join(ROOT, 'src')),
    ...walk(path.join(ROOT, 'server', 'src')),
    ...[
      'index.html',
      'vite.config.mts',
      'tailwind.config.ts',
      'postcss.config.js',
      'tsconfig.json',
      'package.json',
    ].map(name => path.join(ROOT, name)),
  ]
  for (const file of files.sort()) hash.update(file).update(fs.readFileSync(file))
  const site = path.join(CACHE, 'sites', hash.digest('hex').slice(0, 16))
  if (fs.existsSync(path.join(site, 'index.html'))) return site

  // Older builds go: each is about 10 MB
  const sites = path.join(CACHE, 'sites')
  fs.mkdirSync(sites, { recursive: true })
  const old = fs
    .readdirSync(sites)
    .map(name => path.join(sites, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    .slice(3)
  old.forEach(directory => fs.rmSync(directory, { recursive: true, force: true }))

  log('building ...')
  const temporary = `${site}.building-${process.pid}`
  const child = spawn(
    process.execPath,
    [
      path.join(ROOT, 'scripts/hl/harness/build-child.mjs'),
      ROOT,
      temporary,
      ...(pack ? ['--asset-pack-url', pack] : []),
    ],
    { stdio: 'inherit', env: { ...process.env, VITE_LIVE_URL: live || 'off' } }
  )
  const code = await new Promise(resolve => child.on('exit', resolve))
  if (code !== 0) throw new Error(`the build failed (${code})`)
  // public/ is large, so the site only links to it
  for (const name of fs.readdirSync(path.join(ROOT, 'public'))) {
    const target = path.join(temporary, name)
    if (!fs.existsSync(target)) fs.symlinkSync(path.join(ROOT, 'public', name), target)
  }
  fs.renameSync(temporary, site)
  return site
}

// ─── SERVERS ──────────────────────────────────────────────────────────────────────

const freePort = () =>
  new Promise(resolve => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

function liveServer(site, port, dataDir) {
  let child = null
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    dataDir,
    async start() {
      child = spawn(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', path.join(ROOT, 'server/src/main.ts')],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LIVE_DATA: dataDir, LIVE_SITE: site },
        }
      )
      child.stderr.on('data', text => log(`server: ${String(text).trim()}`))
      child.stdout.on('data', () => {})
      for (let i = 0; i < 100; i++) {
        if (
          await fetch(`${this.url}/live/health`).then(
            r => r.ok,
            () => false
          )
        )
          return
        await sleep(50)
      }
      throw new Error('the session server did not start')
    },
    async stop(signal = 'SIGTERM') {
      if (!child) return
      const gone = new Promise(resolve => child.on('exit', resolve))
      child.kill(signal)
      await gone
      child = null
    },
  }
}

const demoPath = file => {
  if (path.isAbsolute(file)) return file
  const name = file.endsWith('.dem') ? file : `${file}.dem`
  const found = demoDirs.map(directory => path.join(directory, name)).find(candidate => fs.existsSync(candidate))
  if (!found) throw new Error(`no demo ${name} in ${demoDirs.join(' or ')} (set DRIBBLE_DEMOS)`)
  return found
}

/** Demos and the asset pack, on an address of their own as demos.tf is. */
async function fileServer() {
  const served = new Map()
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname)
    const file = served.get(pathname)
    response.setHeader('Access-Control-Allow-Origin', '*')
    if (!file) return void response.writeHead(404).end()
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(file).size })
    fs.createReadStream(file).pipe(response)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    close: () => server.closeAllConnections() ?? server.close(),
    demoUrl(file) {
      const full = demoPath(file)
      const route = `/${path.basename(full)}`
      served.set(route, full)
      return base + route
    },
  }
}

// ─── RUN ──────────────────────────────────────────────────────────────────────────

const site = await buildSite()
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const dataDir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || os.tmpdir()), 'live-data-'))
const server = liveServer(site, await freePort(), dataDir)
// Whatever goes wrong, no server stays behind
process.on('exit', () => void server.stop('SIGKILL'))
await server.start()
const files = await fileServer()

const playwright = resolvePlaywright()
const chromium = await loadPlaywright(playwright)
const { executablePath } = await resolveBrowser('shell', playwright)
const env = { ...process.env }
delete env.DISPLAY
delete env.WAYLAND_DISPLAY
const browser = await chromium.launch({
  executablePath,
  headless: true,
  env,
  args: [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--mute-audio',
    '--use-gl=angle',
    '--use-angle=gl-egl',
    '--enable-gpu',
  ],
})

const errors = {}
const contexts = []

async function open({
  name = `person${contexts.length + 1}`,
  size = [1280, 720],
  touch = false,
  demo,
  map,
  session,
  query = {},
  waitReady = !!demo,
  keepPointerLock = false,
  storageState,
} = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: 1,
    hasTouch: touch,
    isMobile: touch && size[0] < 768,
    permissions: ['clipboard-read', 'clipboard-write'],
    storageState,
  })
  contexts.push(context)
  if (!keepPointerLock) {
    await context.addInitScript({ path: path.join(ROOT, 'scripts/hl/harness/tools/perf-no-pointer-lock.js') })
  }
  await context.route(
    url => url.hostname !== '127.0.0.1',
    route => route.abort('blockedbyclient')
  )
  if (packDir) {
    const root = path.resolve(packDir)
    await context.route('**/tf2-assets/**', route => {
      const file = path.join(
        root,
        decodeURIComponent(new URL(route.request().url()).pathname).replace('/tf2-assets/', '/')
      )
      const isThere = file.startsWith(root + path.sep) && fs.existsSync(file)
      return isThere ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
    })
  }
  const page = await context.newPage()
  page.personName = name
  errors[name] = []
  const note = text => {
    if (/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED|ERR_FAILED/.test(text)) return
    errors[name].push(text)
    log(`${name}: ${text.slice(0, 400)}`)
  }
  page.on('pageerror', error => note(`page error: ${error.stack || error}`))
  page.on('console', message => {
    if (message.type() === 'error') note(`console error: ${message.text()}`)
  })

  const params = new URLSearchParams({ debug: '1', ...query })
  if (demo) params.set('demoUrl', files.demoUrl(demo))
  if (map) params.set('map', map)
  await page.goto(`${server.url}/?${params}${session ? `#session=${session}` : ''}`)
  await page.waitForFunction(() => !!window.__dribble, null, { timeout: 60_000 })
  if (waitReady) await ready(page)
  return page
}

/** The demo is on screen with its map. */
const ready = page =>
  page.waitForFunction(() => window.__dribble.getState().ready && window.__dribble.getState().scene.mapLoaded, null, {
    timeout: 240_000,
  })

async function until(test, what, ms = 10_000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try {
      last = await test()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`)
}

let checks = 0
const failures = []
const check = (condition, what) => {
  checks++
  if (condition) return log(`ok    ${what}`)
  failures.push(what)
  log(`FAIL  ${what}`)
}

const shot = async (page, name) => {
  const file = path.join(outDir, `${name}.png`)
  await page.screenshot({ path: file })
  log(`shot  ${file}`)
  return file
}

let exitCode = 0
const timer = setTimeout(
  () => {
    log('the run took too long')
    process.exit(124)
  },
  Number(option('--timeout', '900')) * 1000
)
try {
  const { default: run } = await import(pathToFileURL(path.resolve(scriptPath)).href)
  await run({
    open,
    ready,
    shot,
    until,
    sleep,
    log,
    check,
    server,
    errors,
    outDir,
    browser,
    demoPath,
    demoUrl: files.demoUrl,
  })
} catch (error) {
  log(`the script failed: ${error?.stack || error}`)
  exitCode = 1
}
clearTimeout(timer)
if (failures.length > 0) exitCode = 1
log(
  `${checks - failures.length} of ${checks} checks passed${failures.length ? `. Failed:\n  - ${failures.join('\n  - ')}` : ''}`
)
await browser.close().catch(() => {})
await server.stop().catch(() => {})
files.close()
fs.rmSync(dataDir, { recursive: true, force: true })
process.exit(exitCode)
