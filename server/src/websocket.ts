import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

//
// ─── WEBSOCKET ──────────────────────────────────────────────────────────────────
//
// The server side of RFC 6455 that live sessions need: text messages both ways, no extensions
// and no subprotocols. Written here so that `npm run dev` and the Docker image need no install
// step. Browsers are the only clients, so everything they never send ends the connection:
// binary messages, unmasked frames, reserved bits, bad UTF-8 and messages over the limit.
//

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const OPCODE = { CONTINUATION: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa } as const

export const CLOSE_CODE = {
  NORMAL: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  UNSUPPORTED: 1003,
  NO_STATUS: 1005,
  ABNORMAL: 1006,
  INVALID_DATA: 1007,
  POLICY: 1008,
  TOO_BIG: 1009,
} as const

/** A connection that has sent nothing for this long gets a ping, and is dropped when it stays quiet as long again. */
const HEARTBEAT_MS = 20_000
/** How long the other side may take to answer a close. */
const CLOSE_TIMEOUT_MS = 3_000
/** Bytes a slow reader may leave unsent before it is dropped. A full board is far below it. */
const MAX_BUFFERED = 16 * 1024 * 1024
/** Above this, messages that the next one replaces anyway are skipped. */
const MAX_BUFFERED_VOLATILE = 128 * 1024

export type WebSocketHandlers = {
  onMessage: (text: string) => void
  /** Called once, whatever ended the connection. */
  onClose: (code: number) => void
}

/** The answer to the handshake, or null when the request is not a valid one. */
const acceptKeyOf = (request: IncomingMessage): string | null => {
  const { upgrade, 'sec-websocket-key': key, 'sec-websocket-version': version } = request.headers
  if (request.method !== 'GET' || upgrade?.toLowerCase() !== 'websocket') return null
  if (version !== '13' || typeof key !== 'string') return null
  if (!/^[A-Za-z0-9+/]{22}==$/.test(key)) return null
  return createHash('sha1')
    .update(key + HANDSHAKE_GUID)
    .digest('base64')
}

/**
 * Closes a socket after what was written last. Node's HTTP server leaves an upgraded socket half open, so one whose
 * other side never answers would stay for as long as the process runs.
 */
const endSocket = (socket: Duplex, lastWords?: string) => {
  if (lastWords === undefined) socket.end()
  else socket.end(lastWords)
  const timer = setTimeout(() => socket.destroy(), CLOSE_TIMEOUT_MS)
  timer.unref?.()
  socket.once('close', () => clearTimeout(timer))
  // The other side's goodbye is only seen by someone who reads
  socket.resume()
}

/** Refuses an upgrade with a plain HTTP answer. */
export const refuseUpgrade = (socket: Duplex, status: string) => {
  socket.on('error', () => {})
  endSocket(socket, `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

export class WebSocketConnection {
  private readonly socket: Duplex
  private readonly maxMessage: number
  private handlers: WebSocketHandlers | null = null
  /** What the client sent right behind its handshake. */
  private early: Buffer = Buffer.alloc(0)

  /** Bytes that arrived and are not a whole frame yet. */
  private pending: Buffer[] = []
  private pendingLength = 0
  /** Length of the frame at the front, once its header has arrived: nothing is joined before it is all there. */
  private needed = 2

  private fragments: Buffer[] = []
  private fragmentsLength = 0
  private inFragments = false

  private state: 'open' | 'closing' | 'closed' = 'open'
  private closeCode: number = CLOSE_CODE.ABNORMAL
  private closeTimer: ReturnType<typeof setTimeout> | undefined
  private heartbeat: ReturnType<typeof setInterval>
  private heardSince = true
  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  private pongWaiters: (() => void)[] = []

  private constructor(socket: Duplex, maxMessage: number) {
    this.socket = socket
    this.maxMessage = maxMessage

    // Small messages 15 times a second: waiting to fill a packet would only add delay
    const tcp = socket as Duplex & {
      setNoDelay?: (on: boolean) => void
      setTimeout?: (ms: number) => void
      setKeepAlive?: (on: boolean, ms: number) => void
    }
    tcp.setTimeout?.(0)
    tcp.setNoDelay?.(true)
    tcp.setKeepAlive?.(true, 30_000)

    socket.on('data', this.onData)
    socket.on('error', () => this.finish(CLOSE_CODE.ABNORMAL))
    socket.on('end', () => {
      this.finish(this.closeCode)
      // Gone without a goodbye. There is nobody left to send anything to.
      socket.destroy()
    })
    socket.on('close', () => this.finish(this.closeCode))

    this.heartbeat = setInterval(this.beat, HEARTBEAT_MS)
    this.heartbeat.unref?.()
  }

  /** Answers an HTTP upgrade. Null when it is not a WebSocket handshake; the socket is closed then. */
  static accept(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    { maxMessage }: { maxMessage: number }
  ): WebSocketConnection | null {
    const accept = acceptKeyOf(request)
    if (!accept) {
      refuseUpgrade(socket, '400 Bad Request')
      return null
    }

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    const connection = new WebSocketConnection(socket, maxMessage)
    connection.early = head
    return connection
  }

  /** Call it in the same turn as accept(), or the first messages are lost. */
  listen(handlers: WebSocketHandlers) {
    this.handlers = handlers
    if (this.early.length > 0) this.onData(this.early)
    this.early = Buffer.alloc(0)
  }

  get isOpen() {
    return this.state === 'open'
  }

  send(text: string) {
    if (this.state !== 'open') return
    if (this.socket.writableLength > MAX_BUFFERED) return this.terminate()
    this.writeFrame(OPCODE.TEXT, Buffer.from(text))
  }

  /** For messages the next one replaces (camera poses): skipped while the connection is behind. */
  sendVolatile(text: string) {
    if (this.socket.writableLength > MAX_BUFFERED_VOLATILE) return
    this.send(text)
  }

  /** Resolves with whether the other side answers a ping within `ms`. */
  isAlive(ms: number): Promise<boolean> {
    if (this.state !== 'open') return Promise.resolve(false)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pongWaiters = this.pongWaiters.filter(waiter => waiter !== answered)
        resolve(false)
      }, ms)
      const answered = () => {
        clearTimeout(timer)
        resolve(true)
      }
      this.pongWaiters.push(answered)
      this.writeFrame(OPCODE.PING, Buffer.alloc(0))
    })
  }

  /** Reads nothing for `ms`: the sender's own connection fills up and slows it down, and nothing is lost. */
  pauseFor(ms: number) {
    if (this.state !== 'open' || this.pauseTimer) return
    this.socket.pause()
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = undefined
      if (this.state === 'closed') return
      this.heardSince = true
      this.readFrames()
      if (!this.pauseTimer) this.socket.resume()
    }, ms)
  }

  close(code: number = CLOSE_CODE.NORMAL, reason = '') {
    if (this.state !== 'open') return
    this.state = 'closing'
    this.closeCode = code
    this.writeFrame(OPCODE.CLOSE, closePayload(code, reason))
    this.closeTimer = setTimeout(() => this.terminate(), CLOSE_TIMEOUT_MS)
    this.closeTimer.unref?.()
  }

  /** Drops the connection without a goodbye. */
  terminate() {
    this.socket.destroy()
    this.finish(this.closeCode)
  }

  //
  // ─── READING ────────────────────────────────────────────────────────────────────
  //

  private onData = (chunk: Buffer) => {
    if (this.state === 'closed') return
    this.heardSince = true
    this.pending.push(chunk)
    this.pendingLength += chunk.length
    this.readFrames()
  }

  private readFrames() {
    while (!this.pauseTimer && this.pendingLength >= this.needed && this.readFrame()) {}
  }

  /** Reads one frame from the front of `pending`; false when it is not all there yet or the connection has ended. */
  private readFrame(): boolean {
    if (this.pending.length > 1) this.pending = [Buffer.concat(this.pending, this.pendingLength)]
    const data = this.pending[0]

    const opcode = data[0] & 0x0f
    const isFinal = (data[0] & 0x80) !== 0
    const isControl = opcode >= 0x8
    if (data[0] & 0x70) return this.fail(CLOSE_CODE.PROTOCOL_ERROR) // no extension was agreed on
    if (!(data[1] & 0x80)) return this.fail(CLOSE_CODE.PROTOCOL_ERROR) // clients must mask

    let length = data[1] & 0x7f
    let offset = 2
    if (isControl && (!isFinal || length > 125)) return this.fail(CLOSE_CODE.PROTOCOL_ERROR)

    if (length === 126) {
      if (data.length < 4) return this.wait(4)
      length = data.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (data.length < 10) return this.wait(10)
      const long = data.readBigUInt64BE(2)
      if (long > BigInt(this.maxMessage)) return this.fail(CLOSE_CODE.TOO_BIG)
      length = Number(long)
      offset = 10
    }
    // Before the payload arrives, so that nobody can make the server collect it
    if (!isControl && this.fragmentsLength + length > this.maxMessage) {
      return this.fail(CLOSE_CODE.TOO_BIG)
    }

    const end = offset + 4 + length
    if (data.length < end) return this.wait(end)

    const mask = data.subarray(offset, offset + 4)
    const payload = Buffer.from(data.subarray(offset + 4, end))
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]

    this.pendingLength -= end
    this.pending = this.pendingLength > 0 ? [data.subarray(end)] : []
    this.needed = 2

    this.handleFrame(opcode, isFinal, payload)
    // `state` changes inside handleFrame
    return (this.state as string) !== 'closed'
  }

  private wait(length: number): false {
    this.needed = length
    return false
  }

  private handleFrame(opcode: number, isFinal: boolean, payload: Buffer) {
    switch (opcode) {
      case OPCODE.PING:
        if (this.state === 'open') this.writeFrame(OPCODE.PONG, payload)
        return

      case OPCODE.PONG: {
        const waiters = this.pongWaiters
        this.pongWaiters = []
        waiters.forEach(answered => answered())
        return
      }

      case OPCODE.CLOSE:
        this.handleClose(payload)
        return

      case OPCODE.TEXT:
        if (this.inFragments) return void this.fail(CLOSE_CODE.PROTOCOL_ERROR)
        break

      case OPCODE.CONTINUATION:
        if (!this.inFragments) return void this.fail(CLOSE_CODE.PROTOCOL_ERROR)
        break

      case OPCODE.BINARY:
        return void this.fail(CLOSE_CODE.UNSUPPORTED)

      default:
        return void this.fail(CLOSE_CODE.PROTOCOL_ERROR)
    }

    this.fragments.push(payload)
    this.fragmentsLength += payload.length
    this.inFragments = !isFinal
    if (!isFinal) {
      // Empty fragments cost memory without ever reaching the size limit
      if (this.fragments.length > 1024) this.fail(CLOSE_CODE.TOO_BIG)
      return
    }

    const message = Buffer.concat(this.fragments, this.fragmentsLength)
    this.fragments = []
    this.fragmentsLength = 0
    if (this.state !== 'open') return

    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(message)
    } catch {
      return void this.fail(CLOSE_CODE.INVALID_DATA)
    }
    this.handlers?.onMessage(text)
  }

  private handleClose(payload: Buffer) {
    const code = payload.length >= 2 ? payload.readUInt16BE(0) : CLOSE_CODE.NO_STATUS
    if (this.state === 'open') {
      this.closeCode = code
      this.writeFrame(OPCODE.CLOSE, closePayload(CLOSE_CODE.NORMAL, ''))
    }
    this.finish(this.closeCode)
    endSocket(this.socket)
  }

  //
  // ─── WRITING AND ENDING ─────────────────────────────────────────────────────────
  //

  private writeFrame(opcode: number, payload: Buffer) {
    if (this.socket.destroyed || this.socket.writableEnded) return
    const { length } = payload
    const header = Buffer.alloc(length < 126 ? 2 : length < 65536 ? 4 : 10)
    header[0] = 0x80 | opcode
    if (length < 126) {
      header[1] = length
    } else if (length < 65536) {
      header[1] = 126
      header.writeUInt16BE(length, 2)
    } else {
      header[1] = 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    this.socket.cork()
    this.socket.write(header)
    this.socket.write(payload)
    this.socket.uncork()
  }

  private beat = () => {
    // A paused connection is not listened to
    if (!this.heardSince && !this.pauseTimer) return this.terminate()
    this.heardSince = false
    this.writeFrame(OPCODE.PING, Buffer.alloc(0))
  }

  private fail(code: number): false {
    this.close(code)
    this.pending = []
    this.pendingLength = 0
    // Nothing that follows a broken frame can be read
    this.socket.off('data', this.onData)
    clearTimeout(this.pauseTimer)
    this.pauseTimer = undefined
    this.socket.resume()
    return false
  }

  private finish(code: number) {
    if (this.state === 'closed') return
    this.state = 'closed'
    clearInterval(this.heartbeat)
    clearTimeout(this.closeTimer)
    clearTimeout(this.pauseTimer)
    this.pending = this.fragments = []
    this.pongWaiters = []
    this.socket.off('data', this.onData)
    this.handlers?.onClose(code)
    this.handlers = null
  }
}

const closePayload = (code: number, reason: string) => {
  const text = Buffer.from(reason).subarray(0, 120)
  const payload = Buffer.alloc(2 + text.length)
  payload.writeUInt16BE(code, 0)
  text.copy(payload, 2)
  return payload
}
