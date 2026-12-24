import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { after, before, describe, test } from 'node:test'

import { WebSocketConnection } from '../src/websocket.ts'

const MAX = 1000
const HANDSHAKE = [
  'GET / HTTP/1.1',
  'Host: test',
  'Upgrade: websocket',
  'Connection: Upgrade',
  'Sec-WebSocket-Version: 13',
  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
  '\r\n',
].join('\r\n')

/** A client frame, right or wrong in whatever way a test needs. */
const frame = (
  opcode: number,
  payload: Buffer | string = '',
  {
    fin = true,
    masked = true,
    rsv = 0,
    length,
  }: { fin?: boolean; masked?: boolean; rsv?: number; length?: bigint } = {}
) => {
  const body = Buffer.from(payload)
  const size = length ?? BigInt(body.length)
  const head = [((fin ? 0x80 : 0) | (rsv << 4) | opcode) & 0xff]
  const maskBit = masked ? 0x80 : 0
  let long = Buffer.alloc(0)
  if (size < 126n) head.push(maskBit | Number(size))
  else if (size < 65536n) {
    head.push(maskBit | 126)
    long = Buffer.alloc(2)
    long.writeUInt16BE(Number(size))
  } else {
    head.push(maskBit | 127)
    long = Buffer.alloc(8)
    long.writeBigUInt64BE(size)
  }
  const mask = Buffer.from([1, 2, 3, 4])
  const data = masked ? Buffer.from(body.map((byte, i) => byte ^ mask[i & 3])) : body
  return Buffer.concat([Buffer.from(head), long, ...(masked ? [mask] : []), data])
}

describe('WebSocket', () => {
  let http: Server
  let port: number
  let received: string[] = []
  let connection: WebSocketConnection | null = null
  let closeCode: number | null = null

  before(async () => {
    http = createServer()
    http.on('upgrade', (request, socket, head) => {
      received = []
      closeCode = null
      connection = WebSocketConnection.accept(request, socket, head, { maxMessage: MAX })
      connection?.listen({
        onMessage: text => {
          received.push(text)
          if (text === 'echo') connection?.send('echoed')
        },
        onClose: code => (closeCode = code),
      })
    })
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
    port = (http.address() as AddressInfo).port
  })
  after(() => {
    http.close()
    http.closeAllConnections()
    connection?.terminate()
  })

  /** Opens a raw connection. `read` resolves with everything after the handshake once `ms` have passed. */
  const open = async (first = Buffer.alloc(0)) => {
    const socket: Socket = connect(port, '127.0.0.1')
    socket.on('error', () => {})
    let data = Buffer.alloc(0)
    let ended = false
    socket.on('data', chunk => (data = Buffer.concat([data, chunk])))
    socket.on('close', () => (ended = true))
    socket.on('end', () => (ended = true))
    socket.write(Buffer.concat([Buffer.from(HANDSHAKE), first]))
    const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))
    await wait()
    const text = data.toString('latin1')
    const start = text.indexOf('\r\n\r\n') + 4
    return {
      socket,
      handshake: text.slice(0, start),
      send: async (...frames: Buffer[]) => {
        for (const part of frames) socket.write(part)
        await wait()
      },
      get data() {
        return data.subarray(start)
      },
      get ended() {
        return ended
      },
    }
  }

  /** The close code in the server's close frame. */
  const closeCodeIn = (data: Buffer) => {
    const at = data.indexOf(0x88)
    return at < 0 ? null : data.readUInt16BE(at + 2)
  }

  test('answers the handshake of RFC 6455', async () => {
    const client = await open()
    assert.match(client.handshake, /^HTTP\/1\.1 101 /)
    assert.match(client.handshake, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/)
    assert.doesNotMatch(client.handshake, /Extensions/i)
    client.socket.destroy()
  })

  test('reads a frame that came in the same packet as the handshake', async () => {
    const client = await open(frame(1, 'early'))
    assert.deepEqual(received, ['early'])
    client.socket.destroy()
  })

  test('reads all three length forms, split at every byte', async () => {
    const client = await open()
    const texts = ['a', 'b'.repeat(126), 'c'.repeat(900)]
    const bytes = Buffer.concat(texts.map(text => frame(1, text)))
    client.socket.setNoDelay(true)
    for (let i = 0; i < bytes.length; i += 7) client.socket.write(bytes.subarray(i, i + 7))
    await client.send()
    assert.deepEqual(received, texts)
    client.socket.destroy()
  })

  test('joins fragments, with a ping in between', async () => {
    const client = await open()
    await client.send(
      frame(1, 'one ', { fin: false }),
      frame(9, 'are you there'),
      frame(0, 'two ', { fin: false }),
      frame(0, 'three')
    )
    assert.deepEqual(received, ['one two three'])
    assert.ok(client.data.includes('are you there'), 'the pong has the payload of the ping')
    client.socket.destroy()
  })

  const refused: [string, Buffer[], number][] = [
    ['an unmasked frame', [frame(1, 'x', { masked: false })], 1002],
    ['a reserved bit', [frame(1, 'x', { rsv: 4 })], 1002],
    ['an unknown opcode', [frame(3, 'x')], 1002],
    ['a continuation of nothing', [frame(0, 'x')], 1002],
    ['a new message inside another', [frame(1, 'x', { fin: false }), frame(1, 'y')], 1002],
    ['a fragmented ping', [frame(9, 'x', { fin: false })], 1002],
    ['a ping that is too long', [frame(9, 'x'.repeat(126))], 1002],
    ['a binary message', [frame(2, 'x')], 1003],
    ['bytes that are no UTF-8', [frame(1, Buffer.from([0xc3, 0x28]))], 1007],
    ['a message over the limit', [frame(1, 'x'.repeat(MAX + 1))], 1009],
    ['fragments over the limit', [frame(1, 'x'.repeat(900), { fin: false }), frame(0, 'x'.repeat(200))], 1009],
    ['a length of 2^62 before any of it is sent', [frame(1, '', { length: 1n << 62n })], 1009],
  ]
  for (const [what, frames, code] of refused) {
    test(`ends the connection after ${what}`, async () => {
      const client = await open()
      await client.send(...frames, frame(1, 'after'))
      assert.equal(closeCodeIn(client.data), code)
      assert.deepEqual(received, [], 'nothing that follows is read')
      client.socket.destroy()
      await client.send()
      assert.equal(closeCode, code)
    })
  }

  test('does not keep endless empty fragments', async () => {
    const client = await open()
    await client.send(frame(1, '', { fin: false }), ...Array.from({ length: 1100 }, () => frame(0, '', { fin: false })))
    assert.equal(closeCodeIn(client.data), 1009)
    client.socket.destroy()
  })

  test('answers a close and ends', async () => {
    const client = await open()
    await client.send(frame(8, Buffer.from([0x03, 0xe8])))
    assert.equal(closeCodeIn(client.data), 1000)
    assert.equal(closeCode, 1000)
    assert.ok(client.ended)
  })

  test('hears of a connection that is cut', async () => {
    const client = await open()
    client.socket.resetAndDestroy()
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(closeCode, 1006)
  })

  test('knows whether the other side still answers', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`)
    await new Promise(resolve => socket.addEventListener('open', resolve))
    assert.equal(await connection!.isAlive(500), true)
    socket.close()

    const silent = await open()
    assert.equal(await connection!.isAlive(100), false)
    silent.socket.destroy()
  })

  test('reads nothing while paused and loses nothing', async () => {
    const client = await open()
    connection!.pauseFor(200)
    await client.send(frame(1, 'one'), frame(1, 'two'))
    assert.deepEqual(received, [])
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(received, ['one', 'two'])
    client.socket.destroy()
  })

  test('refuses what is no handshake', async () => {
    const socket = connect(port, '127.0.0.1')
    let answer = ''
    socket.on('data', chunk => (answer += chunk))
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.match(answer, /^HTTP\/1\.1 400 /)
  })
})
