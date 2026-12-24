import assert from 'node:assert/strict'
import { chmod, readFile } from 'node:fs/promises'
import { connect } from 'node:net'
import path from 'node:path'
import { describe, test } from 'node:test'

import { BOARD_LIMITS } from '../../src/live/shared/board.ts'
import type { ServerMessage, SessionSource } from '../../src/live/shared/protocol.ts'
import { Bucket, OpenCount, visitorKey } from '../src/limits.ts'
import { randomWord } from '../src/random.ts'
import { DRIVER_GRACE_MS, Session, type Connection, type SessionHooks } from '../src/session.ts'
import { createSession, join, startServer, stroke, type TestServer } from './helpers.ts'

// What people with bad intentions or bad luck do to a server on the open internet

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const until = async (isDone: () => boolean | Promise<boolean>, what: string, ms = 5000) => {
  const end = Date.now() + ms
  while (!(await isDone())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await wait(20)
  }
}

const connections = (server: TestServer) =>
  new Promise<number>((resolve, reject) =>
    server.http.getConnections((error, count) => (error ? reject(error) : resolve(count)))
  )

const handshake = (visitor = randomWord(8)) =>
  [
    'GET /socket HTTP/1.1',
    'Host: test',
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    `X-Forwarded-For: ${visitor}`,
    '\r\n',
  ].join('\r\n')

describe('sockets', () => {
  const kinds: [string, (socket: ReturnType<typeof connect>) => void][] = [
    ['hang up without a word', socket => socket.end()],
    ['hang up and go on listening', socket => socket.end()],
    ['send a close frame and never hang up', socket => void socket.write(Buffer.from([0x88, 0x80, 0, 0, 0, 0]))],
  ]
  for (const [what, act] of kinds) {
    test(`leaves nothing behind when people ${what}`, async () => {
      const server = await startServer()
      const sockets = Array.from({ length: 20 }, () => {
        const socket = connect({ port: server.port, host: '127.0.0.1', allowHalfOpen: true })
        socket.on('error', () => {})
        if (what === 'hang up without a word') socket.on('end', () => socket.destroy())
        socket.resume()
        socket.write(handshake())
        return socket
      })
      await until(async () => (await connections(server)) === 20, 'the connections')
      await wait(50)
      sockets.forEach(act)
      await until(async () => (await connections(server)) === 0, 'the connections to go')
      assert.equal(server.live.stats.sockets, 0)
      sockets.forEach(socket => socket.destroy())
      await server.end()
    })
  }

  test('counts open sockets by visitor and closes the ones it refuses', async () => {
    const server = await startServer()
    let refused = 0
    const sockets = Array.from({ length: 70 }, () => {
      const socket = connect({ port: server.port, host: '127.0.0.1', allowHalfOpen: true })
      socket.on('error', () => {})
      socket.on('data', data => (refused += String(data).startsWith('HTTP/1.1 429') ? 1 : 0))
      socket.write(handshake('203.0.113.7'))
      return socket
    })
    await until(() => refused === 10, 'the refusals')
    await until(async () => (await connections(server)) === 60, 'the refused ones to go')
    sockets.forEach(socket => socket.destroy())
    await server.end()
  })
})

describe('limits', () => {
  test('counts a line and not each of its addresses', () => {
    assert.equal(visitorKey('203.0.113.7'), '203.0.113.7')
    assert.equal(visitorKey('::ffff:203.0.113.7'), '203.0.113.7')
    assert.equal(visitorKey('2001:db8:1:2:aaaa::1'), visitorKey('2001:0DB8:0001:0002::ffff'))
    assert.notEqual(visitorKey('2001:db8:1:2::1'), visitorKey('2001:db8:1:3::1'))
    assert.equal(visitorKey('fe80::1%eth0'), visitorKey('fe80::2'))
    assert.equal(visitorKey('::1'), visitorKey('0:0:0:0:0:0:0:1'))
  })

  test('a debt is paid at the usual rate', () => {
    const bucket = new Bucket(10, 100, 0)
    bucket.charge(150, 0)
    assert.equal(bucket.debtMs, 5000)
    assert.equal(bucket.take(1, 4000), false)
    assert.equal(bucket.take(1, 5200), true)
  })

  test('an open count goes down again', () => {
    const count = new OpenCount(1)
    assert.equal(count.take('a'), true)
    assert.equal(count.take('a'), false)
    count.release('a')
    assert.equal(count.take('a'), true)
  })

  test('someone who toggles a large drawing on and off cannot throw the others out', async () => {
    const server = await startServer()
    const { session, token } = await createSession(server)
    const host = await join(server, session, { name: 'Host', token })
    const ben = await join(server, session, { name: 'Ben' })
    const points = Array.from({ length: BOARD_LIMITS.points * 3 }, (_, i) => (i % 977) + 0.5)
    const ids = Array.from({ length: 120 }, (_, i) => `big${i}`)
    for (const id of ids) ben.put(stroke(id, { points }))
    await host.until(() => host.messages.filter(({ t }) => t === 'op').length === ids.length, 'the board', 20_000)
    host.messages.length = 0
    for (let i = 0; i < 40; i++) {
      ben.remove(...ids)
      ben.restore(...ids)
    }
    await wait(1500)
    assert.equal(host.closed, null)
    const restored = host.messages.filter(message => message.t === 'op' && message.op?.do === 'put').length
    assert.ok(restored <= 3, `${restored} whole boards in 1.5 seconds`)
    await server.end()
  })
})

describe('demo files', () => {
  const offer = (demo: string, size: number): SessionSource => ({
    kind: 'demo',
    map: 'koth_product_final',
    name: 'match.dem',
    demo,
    origin: { kind: 'file', fileId: '', size, ready: false },
  })

  test('many offers at once get only what fits', async () => {
    const server = await startServer({ maxDiskBytes: 100_000_000 })
    const answers: string[] = []
    for (let i = 0; i < 5; i++) {
      const { session, token } = await createSession(server)
      const host = await join(server, session, { token })
      for (let j = 0; j < 20; j++) host.send({ t: 'source', source: offer(`demo-${j}`, 30_000_000) })
      const { source } = await host.next('source')
      answers.push(source.kind === 'demo' ? source.origin.kind : '')
    }
    assert.deepEqual(answers, ['file', 'file', 'file', 'none', 'none'])
    await server.end()
  })

  test(
    'everyone hears that a file is not coming when its driver has gone',
    { timeout: DRIVER_GRACE_MS + 10_000 },
    async () => {
      const server = await startServer()
      const { session, token } = await createSession(server)
      const host = await join(server, session, { name: 'Host', token })
      const guest = await join(server, session, { name: 'Guest' })
      host.send({ t: 'source', source: offer('demo-1', 1_000_000) })
      await guest.next('source')
      host.leave()
      await guest.until(() => guest.messages.some(({ t }) => t === 'source'), 'the news', DRIVER_GRACE_MS + 5000)
      const { source } = await guest.next('source')
      assert.deepEqual(source.kind === 'demo' && source.origin, { kind: 'none', reason: 'failed' })
      await server.end()
    }
  )
})

describe('a disk that does not work', () => {
  test('starts no session, and says so', async t => {
    if (process.getuid?.() === 0) return t.skip('root may write everywhere')
    const server = await startServer()
    await server.live.ready
    const { session, token } = await createSession(server)
    const host = await join(server, session, { token })
    host.put(stroke('a1'))
    const file = path.join(server.dataDir, session, 'session.json')
    await until(async () => (await readFile(file, 'utf8').catch(() => '')).includes('a1'), 'the save')

    await chmod(path.join(server.dataDir, session), 0o500)
    await chmod(server.dataDir, 0o500)
    const answer = await fetch(`${server.base}/sessions`, { method: 'POST' })
    assert.equal(answer.status, 503)
    assert.deepEqual(await answer.json(), { error: 'storage' })
    host.put(stroke('a2'))
    await until(
      async () => !((await (await fetch(`${server.base}/health`)).json()) as { stores: boolean }).stores,
      'the failed save'
    )
    // It works again, and the last version gets there
    await chmod(server.dataDir, 0o700)
    await chmod(path.join(server.dataDir, session), 0o700)
    await server.stop()
    assert.ok((await readFile(file, 'utf8')).includes('a2'))
    await server.end()
  })

  test('answers HEAD for uptime monitors', async () => {
    const server = await startServer()
    assert.equal((await fetch(`${server.base}/health`, { method: 'HEAD' })).status, 200)
    await server.end()
  })
})

describe('coming and going', () => {
  const hooks = (changes: Partial<SessionHooks> = {}): SessionHooks => ({
    now: () => Date.now(),
    save: () => {},
    openFile: async () => ({ refused: 'full' }),
    uploaderGone: () => {},
    isDiskFull: () => false,
    demoBytes: 1e8,
    keepDays: 7,
    ...changes,
  })
  const connection = (isAlive: () => Promise<boolean> = async () => true) => {
    const messages: ServerMessage[] = []
    const it: Connection & { messages: ServerMessage[]; ended: string | null } = {
      messages,
      ended: null,
      send: text => void messages.push(JSON.parse(text) as ServerMessage),
      sendVolatile: () => {},
      isAlive,
      end: reason => void (it.ended = reason),
    }
    return it
  }
  const enter = async (session: Session, name: string, token?: string, own = connection(), page = randomWord(40)) => {
    const joined = await session.join({ t: 'hello', version: 1, session: session.id, name, token, page }, own)
    const welcome = own.messages.find(message => message.t === 'welcome')
    return { ...joined, own, token: welcome?.t === 'welcome' ? welcome.token : '', welcome }
  }
  const idOf = (joined: Awaited<ReturnType<typeof enter>>) => ('id' in joined ? joined.id : '')

  test('someone kicked while their reconnect is being checked stays out', async () => {
    const { session, token } = Session.create('x', hooks())
    const host = await enter(session, 'Host', token)
    let answer = (_isAlive: boolean) => {}
    const slow = connection(() => new Promise(resolve => (answer = resolve)))
    const ben = await enter(session, 'Ben', undefined, slow)
    for (const isAlive of [false, true]) {
      const again = enter(session, 'Ben', ben.token)
      await wait(5)
      session.handle(idOf(host), { t: 'host', action: { do: 'kick', id: idOf(ben) } })
      answer(isAlive)
      const result = await again
      assert.deepEqual('refused' in result && result.refused, 'kicked')
    }
  })

  test('whoever drove before a restart drives again when they are back in time', async () => {
    const { session, token } = Session.create('x', hooks())
    const host = await enter(session, 'Host', token)
    const anna = await enter(session, 'Anna')
    const ben = await enter(session, 'Ben')
    session.handle(idOf(host), { t: 'drive', id: idOf(anna) })

    const restored = Session.restore(JSON.parse(JSON.stringify(session.toJSON())), hooks())!
    const benBack = await enter(restored, 'Ben', ben.token)
    const driver = (joined: typeof host) => (joined.welcome?.t === 'welcome' ? joined.welcome.room.driverId : '')
    assert.equal(driver(benBack), idOf(ben), 'the first one back can drive at once')
    await enter(restored, 'Host', token)
    const annaBack = await enter(restored, 'Anna', anna.token)
    assert.equal(driver(annaBack), idOf(anna))
  })

  test('the newest of very many people can still be kicked', async () => {
    const { session, token } = Session.create('x', hooks())
    const host = await enter(session, 'Host', token)
    for (let i = 0; i < 420; i++) {
      const guest = await enter(session, `P${i}`)
      session.handle(idOf(guest), { t: 'op', n: 1, op: { do: 'put', elements: [stroke(`s${i}`)] } })
      session.leave(idOf(guest), guest.own)
    }
    const vandal = await enter(session, 'Vandal')
    session.handle(idOf(host), { t: 'host', action: { do: 'kick', id: idOf(vandal) } })
    assert.equal(vandal.own.ended, 'kicked')
    assert.ok(session.toJSON().members.length <= 401)
  })

  test('whoever comes in while a demo is being set gets it afterwards under a new number', async () => {
    let open = (_slot: { refused: 'full' }) => {}
    const { session, token } = Session.create('x', hooks({ openFile: () => new Promise(resolve => (open = resolve)) }))
    const host = await enter(session, 'Host', token)
    session.handle(idOf(host), { t: 'source', source: { kind: 'map', map: 'cp_steel_f12' } })
    await wait(5)
    session.handle(idOf(host), {
      t: 'source',
      source: {
        kind: 'demo',
        map: 'm',
        name: 'n',
        demo: 'd',
        origin: { kind: 'file', fileId: '', size: 5, ready: false },
      },
    })
    const late = await enter(session, 'Late')
    assert.equal(late.welcome?.t === 'welcome' && late.welcome.source?.kind, 'map')
    open({ refused: 'full' })
    await wait(5)
    const news = late.own.messages.find(message => message.t === 'source')
    assert.ok(news?.t === 'source' && late.welcome?.t === 'welcome')
    assert.ok(news.sourceRev > late.welcome.sourceRev)
  })

  test('on a full disk large boards do not grow, and can still be cleared', async () => {
    const { session, token } = Session.create('x', hooks({ isDiskFull: () => true }))
    const host = await enter(session, 'Host', token)
    const points = Array(BOARD_LIMITS.points * 3).fill(1)
    let taken = 0
    for (let i = 0; i < 30; i++) {
      session.handle(idOf(host), { t: 'op', n: i + 1, op: { do: 'put', elements: [stroke(`b${i}`, { points })] } })
      taken = session.board.elements.size
    }
    assert.ok(taken > 5 && taken < 15, `${taken}`)
    session.handle(idOf(host), { t: 'op', n: 99, op: { do: 'remove', ids: [...session.board.elements.keys()] } })
    assert.equal(session.board.elements.size, 0)
  })
})
