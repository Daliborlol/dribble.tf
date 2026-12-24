import { liveSocketUrl } from './config'
import {
  parseServerMessage,
  PROTOCOL_VERSION,
  type ByeReason,
  type ClientMessage,
  type ServerMessage,
} from './shared/protocol'

//
// ─── THE CONNECTION ─────────────────────────────────────────────────────────────
//
// One WebSocket that comes back by itself, and the clock of the server. What the messages mean
// is up to session.ts.
//

type Welcome = Extract<ServerMessage, { t: 'welcome' }>

export type ConnectionHandlers = {
  onWelcome: (welcome: Welcome) => void
  onMessage: (message: Exclude<ServerMessage, { t: 'welcome' | 'time' | 'bye' }>) => void
  /** The connection broke; it is being made again. */
  onLost: () => void
  /** It is over, and trying again would not help. */
  onEnd: (reason: ByeReason | 'unreachable') => void
}

/** After these the server would only say the same again. */
const FINAL_REASONS: ByeReason[] = ['notFound', 'version', 'closed', 'kicked', 'replaced', 'badMessage']
/** A first connection that never came about is given up sooner than one that was there. */
const FIRST_TRIES = 4
const RETRY_MS = [300, 1000, 2000, 4000, 8000, 15_000]
const HELLO_TIMEOUT_MS = 10_000
/** Browsers do not say when a connection has silently died, so the clock is asked and has to answer. */
const TIME_EVERY_MS = 10_000
const SILENCE_MS = 25_000
/** Poses are skipped while this many bytes wait to be sent. */
const MAX_BUFFERED = 64 * 1024

export class LiveConnection {
  private readonly hello: Omit<Extract<ClientMessage, { t: 'hello' }>, 't' | 'version' | 'page'>
  private readonly handlers: ConnectionHandlers
  /** The same for as long as this page is open: the server lets it take over its own lost connection. */
  private readonly page: string

  private socket: WebSocket | undefined
  private isWelcome = false
  private wasWelcome = false
  private isClosed = false
  private tries = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private helloTimer: ReturnType<typeof setTimeout> | undefined
  private timeTimer: ReturnType<typeof setInterval> | undefined
  /**
   * When the oldest question was asked that nothing has been heard after. Not when something was last heard: the timers
   * of a hidden tab run once a minute, and that long ago is no silence.
   */
  private askedAt = 0

  /** Server clock minus this clock, from the quickest answers. */
  private offset = 0
  private samples: { offset: number; roundTrip: number }[] = []

  constructor(
    hello: { session: string; name: string; color?: string; token?: string },
    page: string,
    handlers: ConnectionHandlers
  ) {
    this.hello = hello
    this.page = page
    this.handlers = handlers
    window.addEventListener('online', this.retryNow)
    document.addEventListener('visibilitychange', this.retryNow)
    this.open()
  }

  /** The server's clock, in ms. performance.now() is not set back when the computer's clock is. */
  now() {
    return performance.now() + this.offset
  }

  /** Returns false when there is no connection: board changes are sent again after the next welcome, the rest is lost. */
  send(message: ClientMessage): boolean {
    if (!this.isWelcome || this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  /** For what the next one replaces: skipped while the connection is behind. */
  sendVolatile(message: ClientMessage): boolean {
    if ((this.socket?.bufferedAmount ?? 0) > MAX_BUFFERED) return false
    return this.send(message)
  }

  /** The name and colour to come back with. */
  updateHello(change: { name?: string; color?: string; token?: string }) {
    Object.assign(this.hello, change)
  }

  close() {
    if (this.isClosed) return
    this.send({ t: 'leave' })
    this.stop()
  }

  private stop() {
    this.isClosed = true
    this.isWelcome = false
    clearTimeout(this.retryTimer)
    clearTimeout(this.helloTimer)
    clearInterval(this.timeTimer)
    window.removeEventListener('online', this.retryNow)
    document.removeEventListener('visibilitychange', this.retryNow)
    this.dropSocket()
  }

  private dropSocket() {
    const { socket } = this
    this.socket = undefined
    if (!socket) return
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
    // What was sent last still goes out before the close
    socket.close()
  }

  private open() {
    clearTimeout(this.retryTimer)
    this.dropSocket()
    let socket: WebSocket
    try {
      socket = new WebSocket(liveSocketUrl())
    } catch (error) {
      console.error('[live] no connection possible', error)
      this.finish('unreachable')
      return
    }
    this.socket = socket
    this.askedAt = 0
    this.helloTimer = setTimeout(this.lose, HELLO_TIMEOUT_MS)

    socket.onopen = () => {
      const message: ClientMessage = { t: 'hello', version: PROTOCOL_VERSION, page: this.page, ...this.hello }
      socket.send(JSON.stringify(message))
    }
    socket.onmessage = event => {
      this.askedAt = 0
      const message = typeof event.data === 'string' ? parseServerMessage(event.data) : null
      if (message) this.receive(message)
      else console.warn('[live] a message from the server was not understood')
    }
    socket.onclose = this.lose
  }

  private receive(message: ServerMessage) {
    switch (message.t) {
      case 'welcome':
        clearTimeout(this.helloTimer)
        this.isWelcome = true
        this.wasWelcome = true
        this.tries = 0
        this.hello.token = message.token
        // The clock may be another one after a restart of the server. The answers to the first questions make it exact.
        this.samples = []
        this.offset = message.now - performance.now()
        this.startClock()
        this.handlers.onWelcome(message)
        return

      case 'time':
        this.learnTime(message)
        return

      case 'bye':
        if (FINAL_REASONS.includes(message.reason) || (message.reason === 'full' && !this.wasWelcome)) {
          this.finish(message.reason)
        } else {
          this.lose()
        }
        return

      default:
        // Nothing counts before the board and the people are known
        if (this.isWelcome) this.handlers.onMessage(message)
    }
  }

  private finish(reason: ByeReason | 'unreachable') {
    if (this.isClosed) return
    this.stop()
    this.handlers.onEnd(reason)
  }

  private lose = () => {
    if (this.isClosed) return
    clearTimeout(this.helloTimer)
    clearInterval(this.timeTimer)
    this.dropSocket()
    const wasOnline = this.isWelcome
    this.isWelcome = false

    this.tries++
    if (!this.wasWelcome && this.tries >= FIRST_TRIES) return this.finish('unreachable')
    if (wasOnline) this.handlers.onLost()
    const wait = RETRY_MS[Math.min(this.tries - 1, RETRY_MS.length - 1)]
    // Not everyone at the same moment after a restart of the server
    this.retryTimer = setTimeout(() => this.open(), wait * (0.7 + Math.random() * 0.6))
  }

  private retryNow = () => {
    if (this.isClosed || document.visibilityState === 'hidden') return
    if (this.isWelcome) {
      // Back from a hidden tab or another network: does the connection still work?
      this.askTime()
      return
    }
    if (this.socket) return // on its way
    this.open()
  }

  //
  // ─── CLOCK ──────────────────────────────────────────────────────────────────────
  //

  private startClock() {
    clearInterval(this.timeTimer)
    // A few quick ones: the shared playback runs on this
    for (const wait of [0, 150, 400, 900, 2000]) setTimeout(this.askTime, wait)
    this.timeTimer = setInterval(() => {
      if (this.askedAt && performance.now() - this.askedAt > SILENCE_MS) this.lose()
      else this.askTime()
    }, TIME_EVERY_MS)
  }

  private askTime = () => {
    this.askedAt ||= performance.now()
    this.send({ t: 'time', c: performance.now() })
  }

  private learnTime({ c, s }: { c: number; s: number }) {
    const now = performance.now()
    const roundTrip = now - c
    if (roundTrip < 0 || roundTrip > SILENCE_MS) return
    this.samples = [...this.samples.slice(-11), { offset: s - (c + now) / 2, roundTrip }]
    // The quickest answer was held up the least on either way
    this.offset = this.samples.reduce((best, sample) => (sample.roundTrip < best.roundTrip ? sample : best)).offset
  }
}
