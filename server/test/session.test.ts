import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { utimes, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'

import type { Pose, SessionSource } from '../../src/live/shared/protocol.ts'
import { randomWord } from '../src/random.ts'
import { createSession, join, startServer, stroke, type TestClient, type TestServer } from './helpers.ts'

const pose = (x: number, changes: Partial<Pose> = {}): Pose => ({
  mode: 'rts',
  position: [x, 0, 500],
  quaternion: [0, 0, 0, 1],
  fov: 90,
  aspect: 1.5,
  ...changes,
})

const demo = (origin: Extract<SessionSource, { kind: 'demo' }>['origin'], key = 'demo-1'): SessionSource => ({
  kind: 'demo',
  map: 'koth_product_final',
  name: 'match.dem',
  demo: key,
  origin,
})

describe('sessions', () => {
  let server: TestServer
  let session: string
  let token: string
  let host: TestClient
  let anna: TestClient
  let clients: TestClient[] = []
  const enter = async (...args: Parameters<typeof join> extends [unknown, unknown, ...infer Rest] ? Rest : never) => {
    const client = await join(server, session, ...args)
    clients.push(client)
    return client
  }

  before(async () => {
    server = await startServer()
  })
  after(() => server.end())
  beforeEach(async () => {
    ;({ session, token } = await createSession(server))
    host = await enter({ name: 'Host', token })
    anna = await enter({ name: 'Anna' })
    await host.next('person', ({ person }) => person.id === anna.id)
  })
  afterEach(async () => {
    clients.forEach(client => client.leave())
    clients = []
  })

  test('the one who started it is the host and drives', () => {
    assert.equal(anna.welcome.room.hostId, host.id)
    assert.equal(anna.welcome.room.driverId, host.id)
    assert.deepEqual(anna.welcome.people.map(({ name }) => name).sort(), ['Anna', 'Host'])
    assert.notEqual(anna.welcome.people[0].color, anna.welcome.people[1].color)
  })

  test('tells an invitation who is there, without letting it in', async () => {
    const answer = await fetch(`${server.base}/sessions/${session}`)
    assert.deepEqual(await answer.json(), { host: 'Host', people: 2, closed: false, full: false, source: null })
    assert.equal((await fetch(`${server.base}/sessions/${randomWord(16)}`)).status, 404)
    assert.equal((await fetch(`${server.base}/sessions/..%2f..%2fetc`)).status, 404)
  })

  test('refuses an unknown session, an old page and nonsense', async () => {
    const nowhere = await join(server, randomWord(16))
    assert.deepEqual(await nowhere.next('bye'), { t: 'bye', reason: 'notFound' })

    const { TestClient } = await import('./helpers.ts')
    for (const text of ['', 'null', '[]', '{"t":"hello"}', '{"t":"op"}', 'x'.repeat(1000)]) {
      const client = new TestClient(server)
      await new Promise(resolve => client.socket.addEventListener('open', resolve))
      client.socket.send(text)
      assert.deepEqual(await client.next('bye'), { t: 'bye', reason: 'badMessage' })
      await client.ended()
    }
    const old = new TestClient(server)
    await new Promise(resolve => old.socket.addEventListener('open', resolve))
    old.send({ t: 'hello', version: 0, session, name: 'x', page: randomWord(40) })
    assert.equal((await old.next('bye')).reason, 'version')
  })

  test('a drawing reaches the others, and its author hears that it counts', async () => {
    const n = anna.put(stroke('a1'))
    const seen = await host.next('op')
    assert.equal(seen.by, anna.id)
    assert.equal(seen.op?.do === 'put' && seen.op.elements[0].by, anna.id)
    assert.equal(seen.n, undefined)
    const own = await anna.next('op')
    assert.equal(own.n, n)
    assert.equal(own.op?.do, 'put')
  })

  test('a refused change is answered with null and goes to nobody else', async () => {
    host.put(stroke('h1'))
    await anna.next('op')
    await host.next('op')
    anna.remove('h1')
    assert.equal((await anna.next('op')).op, null)
    await host.never('op')
    host.remove('h1')
    assert.deepEqual((await anna.next('op')).op, { do: 'remove', ids: ['h1'] })
  })

  test('someone who comes later gets the board, the people and their cameras', async () => {
    anna.put(stroke('a1'), stroke('a2'))
    host.send({ t: 'pose', pose: pose(7) })
    await host.next('op')
    const ben = await enter({ name: 'Ben' })
    assert.deepEqual(
      ben.welcome.elements.map(({ id }) => id),
      ['a1', 'a2']
    )
    assert.equal(ben.welcome.people.length, 3)
    assert.deepEqual(ben.welcome.poses, [[host.id, pose(7)]])
  })

  test('cameras go out together and never back to their owner', async () => {
    const ben = await enter({ name: 'Ben' })
    host.send({ t: 'pose', pose: pose(1) })
    anna.send({ t: 'pose', pose: pose(2) })
    const { poses } = await ben.next('poses', message => message.poses.length === 2)
    assert.deepEqual(
      new Map(poses),
      new Map([
        [host.id, pose(1)],
        [anna.id, pose(2)],
      ])
    )
    const { poses: forAnna } = await anna.next('poses')
    assert.deepEqual(forAnna, [[host.id, pose(1)]])
  })

  test('strokes in progress and pings pass through', async () => {
    const draft = {
      id: 'd1',
      shape: 'pen' as const,
      color: '#ffffff',
      width: 1 as const,
      map: 'm',
      from: 0,
      points: [1, 2, 3],
    }
    anna.send({ t: 'draft', draft })
    assert.deepEqual((await host.next('draft')).draft, draft)
    anna.send({ t: 'draftEnd', id: 'd1' })
    await host.next('draftEnd')
    anna.send({ t: 'ping', position: [1, 2, 3], map: 'm' })
    assert.equal((await host.next('ping')).by, anna.id)
  })

  test('the host locks drawing for all or for one', async () => {
    host.send({ t: 'host', action: { do: 'lock', on: true } })
    assert.equal((await anna.next('room')).room.drawLocked, true)
    anna.put(stroke('a1'))
    assert.equal((await anna.next('op')).op, null)
    anna.send({
      t: 'draft',
      draft: { id: 'd', shape: 'pen', color: '#ffffff', width: 0, map: 'm', from: 0, points: [0, 0, 0] },
    })
    await host.never('draft')
    host.put(stroke('h1'))
    assert.ok((await host.next('op')).op, 'the host still draws')

    host.send({ t: 'host', action: { do: 'lock', on: false } })
    host.send({ t: 'host', action: { do: 'mute', id: anna.id, on: true } })
    assert.equal(
      (await anna.next('person', ({ person }) => person.id === anna.id && !person.canDraw)).person.canDraw,
      false
    )
    anna.put(stroke('a2'))
    assert.equal((await anna.next('op', ({ n }) => n === 2)).op, null)
  })

  test('only the host has the host rights', async () => {
    anna.send({ t: 'host', action: { do: 'lock', on: true } })
    anna.send({ t: 'host', action: { do: 'kick', id: host.id } })
    anna.send({ t: 'host', action: { do: 'close', on: true } })
    anna.send({ t: 'drive', id: anna.id })
    anna.send({ t: 'gather' })
    await host.never('room')
    assert.equal(host.closed, null)
    host.send({ t: 'host', action: { do: 'kick', id: host.id } })
    await host.never('bye')
  })

  test('a kicked person is out at once and stays out with their token', async () => {
    host.send({ t: 'host', action: { do: 'kick', id: anna.id } })
    assert.equal((await anna.next('bye')).reason, 'kicked')
    assert.equal((await host.next('left')).id, anna.id)
    const again = await enter({ name: 'Anna', token: anna.welcome.token })
    assert.equal((await again.next('bye')).reason, 'kicked')
  })

  test('a closed session lets nobody new in, and people who were there back', async () => {
    host.send({ t: 'host', action: { do: 'close', on: true } })
    await anna.next('room')
    const ben = await enter({ name: 'Ben' })
    assert.equal((await ben.next('bye')).reason, 'closed')
    anna.leave()
    await host.next('left')
    const back = await enter({ name: 'Anna', token: anna.welcome.token })
    assert.equal(back.id, anna.id)
  })

  test('holds 24 people', async () => {
    for (let i = 0; i < 22; i++) await enter({ name: `P${i}` })
    const last = await enter({ name: 'Too many' })
    assert.equal((await last.next('bye')).reason, 'full')
  })

  test('a reload is the same person, with their drawings', async () => {
    anna.put(stroke('a1'))
    await anna.next('op')
    anna.leave()
    await host.next('left')
    const back = await enter({ name: 'Anna B', token: anna.welcome.token })
    assert.equal(back.id, anna.id)
    assert.equal(back.welcome.seen, 1)
    back.remove('a1')
    assert.ok((await back.next('op')).op)
  })

  test('a second tab joins as someone else, a lost connection is taken over', async () => {
    const tab = await enter({ name: 'Anna', token: anna.welcome.token })
    assert.notEqual(tab.id, anna.id)
    assert.notEqual(tab.welcome.token, anna.welcome.token)
    assert.equal(anna.closed, null)

    const page = randomWord(40)
    const ben = await enter({ name: 'Ben', page })
    const again = await enter({ name: 'Ben', page, token: ben.welcome.token })
    assert.equal(again.id, ben.id)
    assert.equal((await ben.next('bye')).reason, 'replaced')
    await host.next('person', ({ person }) => person.id === ben.id)
    await host.never('left')
  })

  test('playback comes from the driver alone and carries the time', async () => {
    host.send({ t: 'source', source: demo({ kind: 'demosTf', id: '12' }) })
    const { sourceRev } = await anna.next('source')
    const change = { source: sourceRev, playing: true, speed: 1, tick: 500 }
    anna.send({ t: 'playback', playback: change })
    await host.never('playback')
    // Her page waits for an answer, or it would take no more playback after losing it in the middle of a drag
    const refused = await anna.next('playback')
    assert.equal(refused.by, anna.id)
    assert.equal(refused.playback.playing, false)
    assert.equal(refused.playback.tick, 0)
    host.send({ t: 'playback', playback: { ...change, source: sourceRev - 1 } })
    await anna.never('playback')
    const before = Date.now()
    host.send({ t: 'playback', playback: change })
    const { playback, by } = await anna.next('playback')
    assert.equal(by, host.id)
    assert.ok(playback.at > before - 50 && playback.at < Date.now() + 50)
    assert.equal(playback.tick, 500)
  })

  test('the driver hands over, and the host takes it back', async () => {
    host.send({ t: 'drive', id: anna.id })
    assert.equal((await anna.next('room')).room.driverId, anna.id)
    anna.send({ t: 'source', source: { kind: 'map', map: 'pl_upward_f12' } })
    assert.equal((await host.next('source')).source.map, 'pl_upward_f12')
    host.send({ t: 'source', source: { kind: 'map', map: 'cp_steel_f12' } })
    await anna.never('source', ({ source }) => source.map === 'cp_steel_f12')
    anna.send({ t: 'gather' })
    assert.equal((await host.next('gather')).by, anna.id)
    host.send({ t: 'drive', id: host.id })
    assert.equal((await anna.next('room', ({ room }) => room.driverId === host.id)).room.driverId, host.id)
  })

  test('status and profile reach everyone, and two people never have the same colour', async () => {
    anna.send({ t: 'status', synced: false, following: host.id, load: { state: 'loading', progress: 40.4 } })
    const { person } = await host.next('person', message => !message.person.synced)
    assert.deepEqual([person.following, person.load], [host.id, { state: 'loading', progress: 40 }])
    anna.send({ t: 'status', following: null })
    assert.equal((await host.next('person')).person.following, undefined)

    const hostColor = host.welcome.people[0].color
    anna.send({ t: 'profile', name: '<img src=x onerror=alert(1)>', color: hostColor })
    const changed = (await host.next('person')).person
    assert.equal(changed.name, '<img src=x onerror=alert')
    assert.notEqual(changed.color, hostColor)
  })

  test('an empty session stops its clock and is there again later', async () => {
    host.send({ t: 'source', source: demo({ kind: 'sample' }) })
    const { sourceRev } = await host.next('source')
    host.send({ t: 'playback', playback: { source: sourceRev, playing: true, speed: 2, tick: 100 } })
    await anna.next('playback')
    anna.put(stroke('a1'))
    await anna.next('op')
    anna.leave()
    host.leave()
    await host.ended()
    await new Promise(resolve => setTimeout(resolve, 100))
    const back = await enter({ name: 'Anna', token: anna.welcome.token })
    assert.equal(back.welcome.playback?.playing, false)
    assert.ok(back.welcome.playback!.tick >= 100 && back.welcome.playback!.tick < 400)
    assert.equal(back.welcome.elements.length, 1)
    assert.equal(back.welcome.room.driverId, anna.id, 'whoever is there alone can drive')
    const hostBack = await enter({ name: 'Host', token })
    assert.equal(hostBack.welcome.room.driverId, host.id, 'and the host takes over again')
  })
})

describe('demo files', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ maxDemoBytes: 3_000_000 })
  })
  after(() => server.end())

  const demoBytes = (size: number) => Buffer.concat([Buffer.from('HL2DEMO\0'), randomBytes(size - 8)])

  const offer = async (
    size: number,
    key = 'demo-1',
    given?: { session: string; host: TestClient; guest: TestClient }
  ) => {
    const { session, token } = given ? { session: given.session, token: '' } : await createSession(server)
    const host = given?.host ?? (await join(server, session, { name: 'Host', token }))
    const guest = given?.guest ?? (await join(server, session, { name: 'Guest' }))
    host.send({ t: 'source', source: demo({ kind: 'file', fileId: '', size, ready: false }, key) })
    const own = await host.next('source')
    const seen = await guest.next('source')
    const origin = seen.source.kind === 'demo' ? seen.source.origin : null
    const fileId = origin?.kind === 'file' ? origin.fileId : ''
    return { session, host, guest, own, seen, origin, url: `${server.base}/sessions/${session}/demos/${fileId}` }
  }
  const upload = (url: string, token: string, body: Buffer, headers = {}) =>
    fetch(url, { method: 'PUT', body, headers: { Authorization: `Bearer ${token}`, ...headers } })

  test('goes to the guests byte for byte, and only the driver gets the upload token', async () => {
    const bytes = demoBytes(1_500_000)
    const { host, guest, own, seen, url } = await offer(bytes.length)
    assert.ok(own.upload)
    assert.equal(seen.upload, undefined)
    assert.equal((await upload(url, own.upload!, bytes)).status, 200)
    const ready = await guest.next('source')
    assert.equal(ready.source.kind === 'demo' && ready.source.origin.kind === 'file' && ready.source.origin.ready, true)
    assert.equal(ready.sourceRev, seen.sourceRev, 'the same demo, so nobody loads it twice')
    const got = Buffer.from(await (await fetch(url)).arrayBuffer())
    assert.ok(got.equals(bytes))
    host.leave()
    guest.leave()
  })

  test('a download that starts before the upload has ended gets all of it', async () => {
    const bytes = demoBytes(2_000_000)
    const { host, guest, own, url } = await offer(bytes.length)
    const early = fetch(url).then(async response => Buffer.from(await response.arrayBuffer()))
    let sent = 0
    const slow = new ReadableStream({
      async pull(controller) {
        if (sent >= bytes.length) return controller.close()
        controller.enqueue(new Uint8Array(bytes.subarray(sent, (sent += 200_000))))
        await new Promise(resolve => setTimeout(resolve, 20))
      },
    })
    const answer = await fetch(url, {
      method: 'PUT',
      body: slow,
      duplex: 'half',
      headers: { Authorization: `Bearer ${own.upload}`, 'Content-Length': String(bytes.length) },
    } as RequestInit)
    // fetch may send a stream without a length, which the server refuses: that is the other half of this test
    if (answer.status === 200) assert.ok((await early).equals(bytes))
    else await assert.rejects(early.then(got => assert.ok(got.equals(bytes))))
    host.leave()
    guest.leave()
  })

  test('refuses other tokens, other files, other sizes and what is no demo', async () => {
    const bytes = demoBytes(50_000)
    const first = await offer(bytes.length)
    assert.equal((await upload(first.url, randomWord(40), bytes)).status, 403)
    assert.equal((await fetch(first.url, { method: 'PUT', body: bytes })).status, 403)
    const short = await upload(first.url, first.own.upload!, bytes.subarray(0, 40_000)).then(
      r => r.status,
      () => 0
    )
    assert.notEqual(short, 200)
    const failed = await first.guest.next('source')
    assert.deepEqual(failed.source.kind === 'demo' && failed.source.origin, { kind: 'none', reason: 'failed' })
    await first.host.next('source')
    assert.equal((await fetch(first.url)).status, 404)

    const second = await offer(1000, 'demo-2', first)
    const page = Buffer.alloc(1000, '<html>')
    assert.equal((await upload(second.url, second.own.upload!, page)).status, 415)
    assert.deepEqual(
      await readdir(path.join(server.dataDir, first.session)).then(names =>
        names.filter(name => name.endsWith('.dem'))
      ),
      []
    )
    first.host.leave()
    first.guest.leave()
  })

  test('says when a file is too large', async () => {
    const { host, guest, origin, own } = await offer(3_000_001)
    assert.deepEqual(origin, { kind: 'none', reason: 'tooLarge' })
    assert.equal(own.upload, undefined)
    host.leave()
    guest.leave()
  })

  test('the same demo again needs no second upload', async () => {
    const bytes = demoBytes(20_000)
    const first = await offer(bytes.length)
    await upload(first.url, first.own.upload!, bytes)
    await first.guest.next('source')
    await first.host.next('source')
    first.host.send({ t: 'source', source: { kind: 'map', map: 'cp_steel_f12' } })
    await first.guest.next('source')
    await first.host.next('source')
    const again = await offer(bytes.length, 'demo-1', first)
    assert.equal(again.origin?.kind === 'file' && again.origin.ready, true)
    assert.equal(again.own.upload, undefined)
    first.host.leave()
    first.guest.leave()
  })
})

describe('a server that restarts', () => {
  test('keeps boards, people and demo files', async () => {
    const first = await startServer()
    const { session, token } = await createSession(first)
    const host = await join(first, session, { name: 'Host', token })
    const bytes = Buffer.concat([Buffer.from('HL2DEMO\0'), randomBytes(5000)])
    host.send({ t: 'source', source: demo({ kind: 'file', fileId: '', size: bytes.length, ready: false }) })
    const { upload, source } = await host.next('source')
    const fileId = source.kind === 'demo' && source.origin.kind === 'file' ? source.origin.fileId : ''
    const file = (server: TestServer) => `${server.base}/sessions/${session}/demos/${fileId}`
    await fetch(file(first), { method: 'PUT', body: bytes, headers: { Authorization: `Bearer ${upload}` } })
    host.put(stroke('h1'))
    await host.next('op')
    await first.stop()
    assert.equal((await host.next('bye')).reason, 'shutdown')

    const stored = await readFile(path.join(first.dataDir, session, 'session.json'), 'utf8')
    assert.ok(!stored.includes(token), 'the token itself is not on the disk')

    const second = await startServer({ dataDir: first.dataDir })
    const back = await join(second, session, { name: 'Host', token })
    assert.equal(back.id, host.id)
    assert.equal(back.welcome.room.hostId, host.id)
    assert.deepEqual(
      back.welcome.elements.map(({ id }) => id),
      ['h1']
    )
    assert.ok(Buffer.from(await (await fetch(file(second))).arrayBuffer()).equals(bytes))
    back.leave()
    await second.end()
  })

  test('forgets sessions unused for longer than it keeps them, and survives broken files', async () => {
    const first = await startServer()
    const old = await createSession(first)
    const recent = await createSession(first)
    const broken = await createSession(first)
    const unused = await createSession(first)
    for (const { session, token } of [old, recent, broken]) await join(first, session, { token })
    await first.stop()
    assert.ok(!(await readdir(first.dataDir)).includes(unused.session), 'nobody came, so it takes no room')
    const file = (id: string) => path.join(first.dataDir, id, 'session.json')
    const eightDaysAgo = Date.now() / 1000 - 8 * 24 * 3600
    await utimes(file(old.session), eightDaysAgo, eightDaysAgo)
    await writeFile(file(broken.session), '{"version":1,"id":')

    const second = await startServer({ dataDir: first.dataDir })
    assert.equal((await fetch(`${second.base}/sessions/${old.session}`)).status, 404)
    assert.equal((await fetch(`${second.base}/sessions/${recent.session}`)).status, 200)
    assert.equal((await fetch(`${second.base}/sessions/${broken.session}`)).status, 404)
    assert.ok(!(await readdir(first.dataDir)).includes(old.session))
    await second.end()
  })
})

describe('who may use the server', () => {
  test('pages of its own host and of the listed sites', async () => {
    const server = await startServer({ allowedOrigins: ['https://dribble.tf'] })
    const ask = (origin?: string) =>
      fetch(`${server.base}/health`, origin ? { headers: { Origin: origin } } : {}).then(r => r.status)
    assert.equal(await ask(), 200)
    assert.equal(await ask('https://dribble.tf'), 200)
    assert.equal(await ask(server.base), 200)
    assert.equal(await ask('https://evil.example'), 403)
    assert.equal(await ask('null'), 403)
    // Without it the page could not read why it is refused
    const refused = await fetch(`${server.base}/sessions`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(refused.status, 403)
    assert.equal(refused.headers.get('access-control-allow-origin'), 'https://evil.example')
    await server.end()
  })

  test('starts only so many sessions for one address', async () => {
    const server = await startServer()
    const statuses: number[] = []
    for (let i = 0; i < 14; i++) statuses.push((await fetch(`${server.base}/sessions`, { method: 'POST' })).status)
    assert.equal(statuses.filter(status => status === 201).length, 12)
    assert.equal(statuses.at(-1), 429)
    await server.end()
  })
})
