import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'

import {
  isFileId,
  isSessionId,
  LIVE_LIMITS,
  parseClientMessage,
  PROTOCOL_VERSION,
  type ByeReason,
} from '../../src/live/shared/protocol.ts'
import { DemoFile, fileSizeOf, freeBytes, type DemoFileInfo } from './demoFiles.ts'
import { Bucket, KeyedBuckets, OpenCount, visitorKey } from './limits.ts'
import { hashToken, randomWord } from './random.ts'
import { Session, type Connection } from './session.ts'
import { Storage } from './storage.ts'
import { CLOSE_CODE, refuseUpgrade, WebSocketConnection } from './websocket.ts'

//
// ─── THE LIVE SESSION SERVER ────────────────────────────────────────────────────
//
// Mounted on an HTTP server by whoever has one: main.ts, or the dev server of the viewer
// (vite.config.mts). Paths here are relative to where it is mounted:
//
//   GET  /health                       whether it runs, and whether it can store anything
//   POST /sessions                     starts a session
//   GET  /sessions/:id                 what an invitation shows
//   GET  /socket                       the WebSocket
//   PUT  /sessions/:id/demos/:file     the driver's demo file
//   GET  /sessions/:id/demos/:file     the same for the guests
//

export type LiveOptions = {
  dataDir: string
  /** The largest demo file it takes, in bytes; 0 takes none. */
  maxDemoBytes?: number
  /** What all sessions may take on the disk together. */
  maxDiskBytes?: number
  /** Days an unused session is kept. */
  keepDays?: number
  maxSessions?: number
  /** Sites whose pages may use this server, besides the ones on its own host: 'https://…'. '*' lets every site in. */
  allowedOrigins?: string[]
  /** The address of a visitor is what a proxy in front says (X-Forwarded-For). */
  trustProxy?: boolean
  log?: (message: string) => void
}

const DAY_MS = 24 * 60 * 60 * 1000
const SAVE_DELAY_MS = 1500
/** After a save that failed, whether or not anything changes meanwhile: the disk may work again. */
const SAVE_RETRY_MS = 30_000
/** An empty session leaves the memory after this long. */
const UNLOAD_MS = 60_000
const SWEEP_MS = 60 * 60 * 1000
const HELLO_MS = 10_000
/** Demo files a session keeps: going back to the one before needs no second upload. */
const FILES_PER_SESSION = 3
/** Left free on the disk whatever the settings say. */
const MIN_FREE_BYTES = 512 * 1024 * 1024
/** A file that was promised and does not come is given up after a minute, and as long as a slow line takes for it. */
const UPLOAD_WAIT_MS = 60_000
const SLOWEST_UPLOAD = 150 * 1024
const MAX_SOCKETS_PER_VISITOR = 60
const MAX_DOWNLOADS_PER_VISITOR = 100
/** Sessions looked at, oldest first, for one that can make room when there are too many. */
const EVICTION_CANDIDATES = 50
/** A warning about the same thing is logged this often at most. */
const WARN_EVERY_MS = 60 * 60 * 1000

/** Messages and bytes a second from one browser. A full board from a file comes in at the byte rate. */
const MESSAGES = { rate: 120, burst: 400 }
const BYTES = { rate: 768 * 1024, burst: 4 * 1024 * 1024 }

/** Goes on evenly when the computer's clock is set: the shared playback runs on it. */
const CLOCK_START = Date.now() - performance.now()
const steadyNow = () => CLOCK_START + performance.now()

type Loaded = {
  session: Session
  saveTimer?: ReturnType<typeof setTimeout>
  unloadTimer?: ReturnType<typeof setTimeout>
  /** The write in progress; the next one waits for it. */
  writing: Promise<unknown>
  /** Something changed that is not on the disk yet. */
  isUnsaved: boolean
  files: Map<string, DemoFile>
  /** Upload tokens by file id, hashed. */
  uploads: Map<string, string>
}

export class LiveServer {
  /** Resolves once the data folder is known to work; rejects when it does not. */
  readonly ready: Promise<void>
  private readonly options: Required<Omit<LiveOptions, 'dataDir'>>
  private readonly storage: Storage
  private readonly loaded = new Map<string, Loaded>()
  private readonly loading = new Map<string, Promise<Loaded | null>>()
  /** Bytes on the disk of every stored session. The files of a loaded one count by their promised size instead. */
  private readonly stored = new Map<string, { board: number; files: number }>()
  private readonly sockets = new Set<WebSocketConnection>()
  private readonly openSockets = new OpenCount(MAX_SOCKETS_PER_VISITOR)
  private readonly downloads = new OpenCount(MAX_DOWNLOADS_PER_VISITOR)
  private readonly newSessions = new KeyedBuckets(1 / 60, 12)
  private readonly lookups = new KeyedBuckets(10, 200)
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private readonly warnedAt = new Map<string, number>()
  /** Whether the last write worked. */
  private canStore = true
  private isDiskFull = false
  private isClosed = false

  constructor({ dataDir, ...options }: LiveOptions) {
    this.options = {
      maxDemoBytes: Math.floor(Math.min(options.maxDemoBytes ?? LIVE_LIMITS.demoBytes, LIVE_LIMITS.demoBytes)),
      maxDiskBytes: options.maxDiskBytes ?? 20 * 1024 ** 3,
      keepDays: options.keepDays ?? 7,
      maxSessions: options.maxSessions ?? 2000,
      allowedOrigins: options.allowedOrigins ?? [],
      trustProxy: options.trustProxy ?? false,
      log: options.log ?? (message => console.log(`[live] ${message}`)),
    }
    this.storage = new Storage(dataDir)
    this.ready = this.storage.init().then(() => this.sweep())
    this.ready.catch(() => (this.canStore = false)) // whoever starts the server says so
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_MS)
    this.sweepTimer.unref?.()
  }

  /** Logs a problem, but not every time it happens. */
  private warn(topic: string, message: string) {
    const now = performance.now()
    if (now - (this.warnedAt.get(topic) ?? -Infinity) < WARN_EVERY_MS) return
    this.warnedAt.set(topic, now)
    this.options.log(message)
  }

  //
  // ─── SESSIONS ───────────────────────────────────────────────────────────────────
  //

  private hooksFor(id: string) {
    return {
      now: steadyNow,
      save: () => this.saveSoon(id),
      openFile: (info: Omit<DemoFileInfo, 'id'>) => this.openFile(id, info),
      uploaderGone: () => this.dropWaitingFile(id),
      isDiskFull: () => this.isDiskFull,
      demoBytes: this.options.maxDemoBytes,
      keepDays: this.options.keepDays,
    }
  }

  private keep(session: Session): Loaded {
    const loaded: Loaded = {
      session,
      writing: Promise.resolve(),
      isUnsaved: false,
      files: new Map(),
      uploads: new Map(),
    }
    this.loaded.set(session.id, loaded)
    return loaded
  }

  private forget(loaded: Loaded) {
    clearTimeout(loaded.saveTimer)
    clearTimeout(loaded.unloadTimer)
    loaded.saveTimer = undefined
    // Promises to files that never came end here
    for (const [id, file] of loaded.files) if (file.state !== 'ready') this.dropFile(loaded, id, file)
    const { id } = loaded.session
    const stored = this.stored.get(id)
    if (stored) stored.files = [...loaded.files.values()].reduce((sum, { info }) => sum + info.size, 0)
    if (this.loaded.get(id) === loaded) this.loaded.delete(id)
  }

  /** A new session. It takes a place on the disk only once its host has come in. */
  private async create(): Promise<{ session: string; token: string } | 'full' | 'storage'> {
    try {
      await this.ready
      await this.storage.probe()
    } catch (error) {
      this.warn('storage', `no session can be started, the data folder does not work: ${String(error)}`)
      return 'storage'
    }
    if (this.isDiskFull) return 'full'
    const unused = [...this.loaded.values()].filter(({ session }) => session.isUnused).length
    if (this.stored.size + unused >= this.options.maxSessions && !(await this.makeRoom())) {
      this.warn(
        'sessions',
        `no session can be started, there are ${this.options.maxSessions} already (LIVE_MAX_SESSIONS)`
      )
      return 'full'
    }
    const id = randomWord(16)
    const { session, token } = Session.create(id, this.hooksFor(id))
    this.unloadSoon(this.keep(session))
    return { session: id, token }
  }

  /** Deletes the oldest session that holds nothing: nobody in it, no drawing and no demo. False when there is none. */
  private async makeRoom(): Promise<boolean> {
    const stored = (await this.storage.list())
      .filter(({ id, files }) => files === 0 && !this.loaded.has(id))
      .sort((a, b) => a.usedAt - b.usedAt || a.board - b.board)
    for (const { id } of stored.slice(0, EVICTION_CANDIDATES)) {
      const value = await this.storage.read(id).catch(() => undefined)
      if (value === undefined || this.loaded.has(id) || this.loading.has(id)) continue
      const session = Session.restore(value, this.hooksFor(id))
      if (session && session.board.elements.size > 0) continue
      await this.storage.delete(id)
      this.stored.delete(id)
      return true
    }
    return false
  }

  /** The session from memory or disk. Rejects when the disk has a problem right now. */
  private async find(id: string): Promise<Loaded | null> {
    await this.ready
    const loaded = this.loaded.get(id)
    if (loaded) return loaded
    let loading = this.loading.get(id)
    if (!loading) {
      loading = this.load(id).finally(() => this.loading.delete(id))
      this.loading.set(id, loading)
    }
    return loading
  }

  private async load(id: string): Promise<Loaded | null> {
    const value = await this.storage.read(id)
    const session = value ? Session.restore(value, this.hooksFor(id)) : null
    if (!session || session.id !== id) return null
    const onDisk = await this.storage.demoFiles(id)

    // Nothing is waited for from here on: whoever finds the session also finds its file
    const loaded = this.keep(session)
    const current = session.currentFile
    for (const { fileId, size } of onDisk) {
      const isWhole = current?.id === fileId && current.size === size
      const info: DemoFileInfo = { id: fileId, demo: isWhole ? current.demo : '', size }
      const file = new DemoFile(this.storage.folderOf(id), info, 'ready')
      // Which demo the older files hold is not stored, so they are of no use any more
      if (isWhole) loaded.files.set(fileId, file)
      else void file.delete()
    }
    if (current && !loaded.files.has(current.id)) session.fileDone(current.id, false)
    this.unloadSoon(loaded)
    return loaded
  }

  private saveSoon(id: string, delay = SAVE_DELAY_MS) {
    const loaded = this.loaded.get(id)
    if (!loaded || this.isClosed) return
    loaded.isUnsaved = true
    loaded.saveTimer ??= setTimeout(() => void this.save(loaded), delay)
  }

  /** Resolves with whether everything is on the disk. */
  private async save(loaded: Loaded): Promise<boolean> {
    clearTimeout(loaded.saveTimer)
    loaded.saveTimer = undefined
    const { session } = loaded
    const write = loaded.writing.then(async () => {
      if (this.isClosed) return false
      loaded.isUnsaved = false
      try {
        const board = await this.storage.write(session.id, session.toJSON())
        this.stored.set(session.id, { board, files: this.stored.get(session.id)?.files ?? 0 })
        this.canStore = true
        await this.checkDisk()
        return true
      } catch (error) {
        console.error(`[live] session ${session.id} could not be stored`, error)
        this.canStore = false
        // Its drawings are nowhere but here. The next try comes by itself.
        if (this.loaded.get(session.id) === loaded) this.saveSoon(session.id, SAVE_RETRY_MS)
        return false
      }
    })
    loaded.writing = write
    return write
  }

  private unloadSoon(loaded: Loaded) {
    clearTimeout(loaded.unloadTimer)
    loaded.unloadTimer = setTimeout(async () => {
      const { session } = loaded
      if (!session.isEmpty || this.isClosed) return
      if (loaded.isUnsaved && !session.isUnused) await this.save(loaded)
      // Someone has come back, or the only copy is still here
      if (!session.isEmpty || (loaded.isUnsaved && !session.isUnused)) return this.unloadSoon(loaded)
      this.forget(loaded)
    }, UNLOAD_MS)
    loaded.unloadTimer.unref?.()
  }

  /** Deletes the sessions nobody has used for `keepDays`, and counts what the others take. */
  private async sweep() {
    try {
      this.newSessions.sweep()
      this.lookups.sweep()
      const oldest = Date.now() - this.options.keepDays * DAY_MS
      const found = await this.storage.list()
      let deleted = 0
      for (const { id, usedAt, board, files } of found) {
        const loaded = this.loaded.get(id)
        if (usedAt >= oldest || loaded || this.loading.has(id)) {
          this.stored.set(id, { board, files })
          continue
        }
        await this.storage.delete(id)
        this.stored.delete(id)
        deleted++
      }
      const ids = new Set(found.map(({ id }) => id))
      for (const id of this.stored.keys()) if (!ids.has(id) && !this.loaded.has(id)) this.stored.delete(id)
      await this.checkDisk()
      if (deleted > 0) this.options.log(`deleted ${deleted} sessions unused for ${this.options.keepDays} days`)
    } catch (error) {
      console.error('[live] could not look through the stored sessions', error)
    }
  }

  //
  // ─── THE DISK ───────────────────────────────────────────────────────────────────
  //

  /** What all sessions take, with the files that are still to come. */
  private get usedBytes() {
    let sum = 0
    for (const [id, { board, files }] of this.stored) sum += board + (this.loaded.has(id) ? 0 : files)
    for (const { files } of this.loaded.values()) for (const { info } of files.values()) sum += info.size
    return sum
  }

  /** Bytes that uploads have been promised and that are not there yet. */
  private get missingBytes() {
    let sum = 0
    for (const { files } of this.loaded.values()) for (const file of files.values()) sum += file.missingBytes
    return sum
  }

  private async checkDisk() {
    const free = await freeBytes(this.storage.directory)
    const isFull = free < MIN_FREE_BYTES || this.usedBytes >= this.options.maxDiskBytes
    if (isFull && !this.isDiskFull) {
      this.options.log('no room left (LIVE_MAX_DISK_MB, or the disk itself): no new sessions, files or large boards')
    }
    this.isDiskFull = isFull
  }

  //
  // ─── DEMO FILES ─────────────────────────────────────────────────────────────────
  //

  private async openFile(sessionId: string, { demo, size }: Omit<DemoFileInfo, 'id'>) {
    const loaded = this.loaded.get(sessionId)
    if (!loaded || size > this.options.maxDemoBytes) return { refused: 'tooLarge' as const }
    const free = await freeBytes(this.storage.directory)

    // Checked and promised in one go: many of these can come at the same moment
    const known = [...loaded.files.values()].find(
      ({ info, state }) => state === 'ready' && info.demo === demo && info.size === size
    )
    for (const [id, file] of loaded.files) {
      // Offers that were followed by another one, and the oldest files
      const isOld = loaded.files.size >= FILES_PER_SESSION && file !== known
      if (file.state === 'waiting' || isOld) this.dropFile(loaded, id, file)
    }
    if (known) return { fileId: known.info.id, ready: true, upload: '' }
    const isTooMuch =
      this.usedBytes + size > this.options.maxDiskBytes || free - this.missingBytes - size < MIN_FREE_BYTES
    if (isTooMuch) return { refused: 'full' as const }

    const fileId = randomWord(16)
    const upload = randomWord(40)
    const file = new DemoFile(this.storage.folderOf(sessionId), { id: fileId, demo, size })
    loaded.files.set(fileId, file)
    loaded.uploads.set(fileId, hashToken(upload))
    // A proxy may hold the whole upload back until it has all of it, so the wait goes by the size
    setTimeout(
      () => {
        if (file.state === 'waiting') this.giveUpFile(loaded, fileId, file)
      },
      UPLOAD_WAIT_MS + (size / SLOWEST_UPLOAD) * 1000
    ).unref?.()
    return { fileId, ready: false, upload }
  }

  private dropFile(loaded: Loaded, id: string, file: DemoFile) {
    if (loaded.files.get(id) !== file) return
    file.fail()
    loaded.files.delete(id)
    loaded.uploads.delete(id)
    void file.delete()
  }

  /** The file will not come: the guests have to hear it. */
  private giveUpFile(loaded: Loaded, id: string, file: DemoFile) {
    this.dropFile(loaded, id, file)
    loaded.session.fileDone(id, false)
  }

  private dropWaitingFile(sessionId: string) {
    const loaded = this.loaded.get(sessionId)
    for (const [id, file] of loaded?.files ?? []) {
      if (loaded && file.state === 'waiting') this.giveUpFile(loaded, id, file)
    }
  }

  private async receiveDemo(request: IncomingMessage, response: ServerResponse, loaded: Loaded, fileId: string) {
    const file = loaded.files.get(fileId)
    const token = /^Bearer ([\w-]{1,64})$/.exec(request.headers.authorization ?? '')?.[1]
    if (!file || !token || hashToken(token) !== loaded.uploads.get(fileId)) {
      return this.answer(response, 403, { error: 'forbidden' })
    }
    loaded.uploads.delete(fileId) // one try; the driver asks for another slot
    // The folder comes with the first save, which may still be waiting
    if (!this.stored.has(loaded.session.id)) await this.save(loaded)
    const status = await file.receive(request)
    const isReady = status === 200 && (await fileSizeOf(file.path)) === file.info.size
    const isWanted = loaded.files.get(fileId) === file
    if (!isReady || !isWanted) {
      this.dropFile(loaded, fileId, file)
      if (!isWanted) await file.delete()
    }
    loaded.session.fileDone(fileId, isReady && isWanted)
    response.setHeader('Connection', 'close') // whatever is left of the body is not wanted
    this.answer(response, isReady ? 200 : status === 200 ? 500 : status, { ok: isReady })
  }

  //
  // ─── HTTP ───────────────────────────────────────────────────────────────────────
  //

  /** What the limits count this visitor by. */
  visitorOf(request: IncomingMessage): string {
    const forwarded = request.headers['x-forwarded-for']
    if (forwarded && !this.options.trustProxy) {
      this.warn(
        'proxy',
        'requests come through a proxy, but LIVE_TRUST_PROXY is not 1: all visitors share the limits of one'
      )
    }
    // The last one is what our own proxy saw; the ones before it anyone can write
    const last = this.options.trustProxy && forwarded ? String(forwarded).split(',').pop()?.trim() : ''
    return visitorKey(last || request.socket.remoteAddress || 'unknown')
  }

  /** Whether a page of this origin may use the server. Programs that are no browser send no origin. */
  private isAllowedOrigin(request: IncomingMessage): boolean {
    const { origin, host } = request.headers
    const { allowedOrigins } = this.options
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return true
    try {
      if (new URL(origin).host === host) return true
    } catch {
      // 'null', from a sandboxed frame or a file
    }
    const short = (value: string | undefined) => JSON.stringify(String(value).slice(0, 100))
    this.warn(
      'origin',
      `refused a page of ${short(origin)}: this server is ${short(host)}, others belong into LIVE_ORIGINS`
    )
    return false
  }

  private answer(response: ServerResponse, status: number, body: unknown) {
    if (response.headersSent || response.destroyed) return
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  /** Answers a request. `url` is the path below the mount point. */
  async request(request: IncomingMessage, response: ServerResponse, url: string) {
    try {
      await this.route(request, response, url)
    } catch (error) {
      console.error('[live] a request failed', error)
      this.answer(response, 500, { error: 'failed' })
    }
  }

  private async route(request: IncomingMessage, response: ServerResponse, url: string) {
    const { method } = request
    const { origin } = request.headers
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Vary', 'Origin')

    // Before the check, so that a page that is refused can read why
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Expose-Headers', 'Content-Length')
    }
    if (!this.isAllowedOrigin(request)) return this.answer(response, 403, { error: 'origin' })
    if (method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT')
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      response.setHeader('Access-Control-Max-Age', '86400')
      return void response.writeHead(204).end()
    }

    const parts = url.split(/[?#]/)[0].split('/').filter(Boolean)
    if ((method === 'GET' || method === 'HEAD') && parts.length === 1 && parts[0] === 'health') {
      // Not an error when nothing can be stored: whoever restarts it for that would lose what is only in memory
      return this.answer(response, 200, { ok: true, protocol: PROTOCOL_VERSION, stores: this.canStore })
    }
    if (parts[0] !== 'sessions') return this.answer(response, 404, { error: 'notFound' })

    const visitor = this.visitorOf(request)
    if (method === 'POST' && parts.length === 1) {
      if (!this.newSessions.take(visitor)) return this.answer(response, 429, { error: 'tooMany' })
      const created = await this.create()
      return typeof created === 'string'
        ? this.answer(response, 503, { error: created })
        : this.answer(response, 201, created)
    }

    const id = parts[1]
    if (!isSessionId(id)) return this.answer(response, 404, { error: 'notFound' })
    if (!this.lookups.take(visitor)) return this.answer(response, 429, { error: 'tooMany' })
    const loaded = await this.find(id)
    if (!loaded) return this.answer(response, 404, { error: 'notFound' })

    if (method === 'GET' && parts.length === 2) {
      return this.answer(response, 200, loaded.session.summary)
    }
    const fileId = parts[3]
    if (parts.length === 4 && parts[2] === 'demos' && isFileId(fileId)) {
      if (method === 'PUT') return this.receiveDemo(request, response, loaded, fileId)
      const file = loaded.files.get(fileId)
      if (method === 'GET' && file) {
        if (!this.downloads.take(visitor)) return this.answer(response, 429, { error: 'tooMany' })
        response.once('close', () => this.downloads.release(visitor))
        return file.send(request, response)
      }
    }
    this.answer(response, 404, { error: 'notFound' })
  }

  //
  // ─── WEBSOCKET ──────────────────────────────────────────────────────────────────
  //

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, url: string) {
    socket.on('error', () => {})
    if (url.split('?')[0] !== '/socket') return refuseUpgrade(socket, '404 Not Found')
    if (!this.isAllowedOrigin(request)) return refuseUpgrade(socket, '403 Forbidden')
    if (this.isClosed) return refuseUpgrade(socket, '503 Service Unavailable')

    const visitor = this.visitorOf(request)
    if (!this.openSockets.take(visitor)) return refuseUpgrade(socket, '429 Too Many Requests')
    // The socket itself, not the conversation on it: that is what costs something
    socket.once('close', () => this.openSockets.release(visitor))

    const ws = WebSocketConnection.accept(request, socket, head, {
      maxMessage: LIVE_LIMITS.messageBytes,
    })
    if (!ws) return
    this.sockets.add(ws)
    this.serve(ws, visitor)
  }

  private serve(ws: WebSocketConnection, visitor: string) {
    const messages = new Bucket(MESSAGES.rate, MESSAGES.burst)
    const bytes = new Bucket(BYTES.rate, BYTES.burst)
    let member: { id: string; loaded: Loaded } | null = null
    let isJoining = false

    const end = (reason: ByeReason) => {
      // The message for the page, the close reason for whoever reads the network log
      ws.send(JSON.stringify({ t: 'bye', reason }))
      ws.close(CLOSE_CODE.POLICY, reason)
    }
    const connection: Connection = {
      send: message => ws.send(message),
      sendVolatile: message => ws.sendVolatile(message),
      isAlive: ms => ws.isAlive(ms),
      end,
    }
    const helloTimer = setTimeout(() => ws.close(CLOSE_CODE.POLICY, 'hello'), HELLO_MS)

    ws.listen({
      onMessage: text => {
        // Too fast: read on later. Nothing is lost, and the browser's own sending slows down.
        if (!messages.take() || !bytes.take(Math.min(text.length, BYTES.burst))) {
          ws.pauseFor(250)
        }

        const message = parseClientMessage(text)
        if (!message) return end('badMessage')
        if (member) {
          const cost = member.loaded.session.handle(member.id, message)
          if (cost > 0) {
            bytes.charge(cost)
            if (bytes.debtMs > 0) ws.pauseFor(bytes.debtMs)
          }
          if (message.t === 'leave') ws.close()
          return
        }
        if (message.t !== 'hello' || isJoining) return end('badMessage')

        isJoining = true
        clearTimeout(helloTimer)
        if (message.version !== PROTOCOL_VERSION) return end('version')
        if (!this.lookups.take(visitor)) return end('tooFast')
        void this.find(message.session)
          .then(async loaded => {
            if (!loaded) return end('notFound')
            const joined = await loaded.session.join(message, connection)
            if ('refused' in joined) return end(joined.refused)
            if (!ws.isOpen) return loaded.session.leave(joined.id, connection)
            clearTimeout(loaded.unloadTimer)
            member = { id: joined.id, loaded }
          })
          .catch(error => {
            console.error('[live] joining failed', error)
            ws.close(1011, 'failed')
          })
      },
      onClose: () => {
        clearTimeout(helloTimer)
        this.sockets.delete(ws)
        if (!member) return
        const { id, loaded } = member
        loaded.session.leave(id, connection)
        if (loaded.session.isEmpty) this.unloadSoon(loaded)
      },
    })
  }

  //
  // ─── ENDING ─────────────────────────────────────────────────────────────────────
  //

  get stats() {
    return { sessions: this.loaded.size, sockets: this.sockets.size }
  }

  /** Stores everything and ends every connection, at once: whoever calls this may exit right after. */
  close() {
    if (this.isClosed) return
    this.isClosed = true
    clearInterval(this.sweepTimer)
    for (const { session, saveTimer, unloadTimer } of this.loaded.values()) {
      clearTimeout(saveTimer)
      clearTimeout(unloadTimer)
      session.end('shutdown')
      if (session.isUnused) continue
      try {
        this.storage.writeSync(session.id, session.toJSON())
      } catch (error) {
        console.error(`[live] session ${session.id} could not be stored`, error)
      }
    }
    // The goodbyes are out; an open socket would keep the HTTP server from closing
    for (const ws of [...this.sockets]) ws.terminate()
    this.loaded.clear()
  }
}
