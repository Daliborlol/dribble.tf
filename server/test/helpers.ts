import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { SOLO_AUTHOR, type BoardElement } from '../../src/live/shared/board.ts'
import {
  parseServerMessage,
  PROTOCOL_VERSION,
  type ClientMessage,
  type ServerMessage,
} from '../../src/live/shared/protocol.ts'
import { LiveServer, type LiveOptions } from '../src/live.ts'
import { randomWord } from '../src/random.ts'

export type TestServer = {
  live: LiveServer
  http: Server
  base: string
  port: number
  dataDir: string
  /** Stops it and keeps the data, as a restart does. */
  stop: () => Promise<void>
  /** Stops it and deletes the data. */
  end: () => Promise<void>
}

export const startServer = async (options: Partial<LiveOptions> = {}): Promise<TestServer> => {
  const dataDir = options.dataDir ?? (await mkdtemp(path.join(tmpdir(), 'live-test-')))
  const live = new LiveServer({ log: () => {}, trustProxy: true, ...options, dataDir })
  const http = createServer((request, response) => void live.request(request, response, request.url ?? '/'))
  http.on('upgrade', (request, socket, head) => live.upgrade(request, socket, head, request.url ?? '/'))
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo

  const stop = async () => {
    live.close()
    await new Promise<void>(resolve => {
      http.close(() => resolve())
      http.closeAllConnections()
    })
  }
  return {
    live,
    http,
    base: `http://127.0.0.1:${port}`,
    port,
    dataDir,
    stop,
    end: async () => {
      await stop()
      await rm(dataDir, { recursive: true, force: true })
    },
  }
}

export const createSession = async (server: TestServer) => {
  // Everyone comes from their own address, or the limits per address would stop the tests
  const headers = { 'X-Forwarded-For': `10.0.0.1, ${randomWord(8)}` }
  const response = await fetch(`${server.base}/sessions`, { method: 'POST', headers })
  if (response.status !== 201) throw new Error(`no session: ${response.status}`)
  return (await response.json()) as { session: string; token: string }
}

type OfType<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>

/** A browser's side of the protocol, as small as a test needs it. */
export class TestClient {
  readonly socket: WebSocket
  readonly messages: ServerMessage[] = []
  welcome!: OfType<'welcome'>
  closed: { code: number; reason: string } | null = null
  private listeners = new Set<() => void>()
  private n = 0

  constructor(server: TestServer) {
    // Node's own extension of the browser's WebSocket
    const init = { headers: { 'X-Forwarded-For': randomWord(8) } } as unknown as string[]
    this.socket = new WebSocket(`ws://127.0.0.1:${server.port}/socket`, init)
    this.socket.addEventListener('message', event => {
      const message = parseServerMessage(String(event.data))
      if (!message) throw new Error(`the client cannot read ${String(event.data).slice(0, 200)}`)
      this.messages.push(message)
      this.listeners.forEach(listener => listener())
    })
    this.socket.addEventListener('close', ({ code, reason }) => {
      this.closed = { code, reason }
      this.listeners.forEach(listener => listener())
    })
  }

  get id() {
    return this.welcome.you
  }

  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message))
  }

  put(...elements: BoardElement[]) {
    this.send({ t: 'op', n: ++this.n, op: { do: 'put', elements } })
    return this.n
  }

  remove(...ids: string[]) {
    this.send({ t: 'op', n: ++this.n, op: { do: 'remove', ids } })
    return this.n
  }

  restore(...ids: string[]) {
    this.send({ t: 'op', n: ++this.n, op: { do: 'restore', ids } })
    return this.n
  }

  async until(isDone: () => boolean, what: string, ms = 4000) {
    if (isDone()) return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener)
        reject(new Error(`timed out waiting for ${what}`))
      }, ms)
      const listener = () => {
        if (!isDone()) return
        clearTimeout(timer)
        this.listeners.delete(listener)
        resolve()
      }
      this.listeners.add(listener)
    })
  }

  /** The first message of this kind that matches, taken out of the list. */
  async next<T extends ServerMessage['t']>(
    type: T,
    matches: (message: OfType<T>) => boolean = () => true
  ): Promise<OfType<T>> {
    const find = () => this.messages.findIndex(message => message.t === type && matches(message as OfType<T>))
    await this.until(() => find() >= 0, type)
    return this.messages.splice(find(), 1)[0] as OfType<T>
  }

  /** Whether nothing like this comes within a moment. */
  async never<T extends ServerMessage['t']>(type: T, matches: (message: OfType<T>) => boolean = () => true, ms = 150) {
    await new Promise(resolve => setTimeout(resolve, ms))
    const found = this.messages.find(message => message.t === type && matches(message as OfType<T>))
    if (found) throw new Error(`unexpected ${JSON.stringify(found).slice(0, 300)}`)
  }

  async ended() {
    await this.until(() => this.closed !== null, 'the end of the connection')
    return this.closed!
  }

  leave() {
    this.socket.close()
  }
}

export const join = async (
  server: TestServer,
  session: string,
  {
    name = 'Anna',
    token,
    page = randomWord(40),
    color,
  }: { name?: string; token?: string; page?: string; color?: string } = {}
) => {
  const client = new TestClient(server)
  await new Promise<void>((resolve, reject) => {
    client.socket.addEventListener('open', () => resolve())
    client.socket.addEventListener('error', () => reject(new Error('no connection')))
  })
  client.send({ t: 'hello', version: PROTOCOL_VERSION, session, name, token, page, color })
  await client.until(
    () => client.closed !== null || client.messages.some(({ t }) => t === 'welcome' || t === 'bye'),
    'the welcome'
  )
  const welcome = client.messages.find(({ t }) => t === 'welcome')
  if (welcome) client.welcome = await client.next('welcome')
  return client
}

export const stroke = (id: string, changes: Partial<Extract<BoardElement, { kind: 'stroke' }>> = {}) =>
  ({
    id,
    by: SOLO_AUTHOR,
    map: 'koth_product_final',
    color: '#f8a300',
    kind: 'stroke',
    shape: 'pen',
    width: 1,
    points: [0, 0, 0, 10, 0, 0, 20, 5, 0],
    ...changes,
  }) satisfies BoardElement
