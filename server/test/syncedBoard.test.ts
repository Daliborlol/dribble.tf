import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { Board, type BoardActor, type BoardElement, type BoardOp } from '../../src/live/shared/board.ts'
import { opsBetween, stepOf, SyncedBoard, type BoardStep } from '../../src/live/shared/syncedBoard.ts'
import { stroke } from './helpers.ts'

const actorOf = (id: string, isHost = false): BoardActor => ({ id, isHost, canDraw: true })

/** Several browsers and the server in one process, with messages that take their time. */
class Room {
  server = new Board()
  clients: Client[] = []

  join(id: string, isHost = false) {
    const client = new Client(this, actorOf(id, isHost))
    this.clients.push(client)
    client.board.reset(this.server.elements.values(), 0)
    return client
  }

  /** The server gets one message and tells everyone. */
  receive(from: Client, n: number, op: BoardOp) {
    from.seen = Math.max(from.seen, n)
    const accepted = this.server.apply(op, from.actor)
    for (const client of this.clients) {
      if (!client.isOnline) continue
      if (client === from) client.inbox.push(() => client.board.confirm(accepted, from.actor.id, n))
      else if (accepted) client.inbox.push(() => client.board.confirm(accepted, from.actor.id))
    }
  }
}

class Client {
  board: SyncedBoard
  outbox: { n: number; op: BoardOp }[] = []
  inbox: (() => void)[] = []
  isOnline = true
  n = 0
  seen = 0
  undoSteps: BoardStep[] = []
  redoSteps: BoardStep[] = []
  room: Room
  actor: BoardActor

  constructor(room: Room, actor: BoardActor) {
    this.room = room
    this.actor = actor
    this.board = new SyncedBoard(actor)
  }

  run(op: BoardOp) {
    this.n++
    this.board.propose(this.n, op)
    if (this.isOnline) this.outbox.push({ n: this.n, op })
  }

  change(op: BoardOp) {
    const step = stepOf(op, this.board.elements, this.actor)
    if (!step) return
    this.run(op)
    this.undoSteps.push(step)
    this.redoSteps = []
  }

  undo() {
    const step = this.undoSteps.pop()
    if (!step) return
    opsBetween(step.after, step.before, this.board.elements, this.actor).forEach(op => this.run(op))
    this.redoSteps.push(step)
  }

  redo() {
    const step = this.redoSteps.pop()
    if (!step) return
    opsBetween(step.before, step.after, this.board.elements, this.actor).forEach(op => this.run(op))
    this.undoSteps.push(step)
  }

  sendOne() {
    const message = this.outbox.shift()
    if (message) this.room.receive(this, message.n, message.op)
  }

  readOne() {
    this.inbox.shift()?.()
  }

  /** The connection breaks: whatever was on its way, in both directions, may be lost. */
  drop() {
    this.isOnline = false
    this.outbox = []
    this.inbox = []
  }

  comeBack() {
    if (this.isOnline) return
    this.isOnline = true
    const missed = this.board.reset(this.room.server.elements.values(), this.seen)
    this.outbox = missed.map(({ n, op }) => ({ n, op }))
  }
}

const sorted = (elements: ReadonlyMap<string, BoardElement>) =>
  [...elements.values()].sort((a, b) => a.id.localeCompare(b.id))

/** The same numbers every time. */
const randomFrom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

describe('the board in several browsers', () => {
  test('shows a change at once and drops it when the server refuses', () => {
    const room = new Room()
    const host = room.join('host', true)
    const anna = room.join('anna')
    host.change({ do: 'put', elements: [stroke('h1')] })
    host.sendOne()
    anna.readOne()
    host.readOne()
    assert.ok(anna.board.elements.has('h1'))

    // Believes she may, but the server knows better
    anna.actor = actorOf('anna', true)
    anna.board.setActor(anna.actor)
    anna.change({ do: 'remove', ids: ['h1'] })
    assert.ok(!anna.board.elements.has('h1'))
    room.clients[1].actor = actorOf('anna')
    anna.sendOne()
    anna.readOne()
    assert.ok(anna.board.elements.has('h1'), 'it is back')
  })

  test('undo takes back only what is still one’s own doing', () => {
    const room = new Room()
    const host = room.join('host', true)
    const anna = room.join('anna')
    const settle = () => {
      for (const client of room.clients) while (client.outbox.length) client.sendOne()
      for (const client of room.clients) while (client.inbox.length) client.readOne()
    }
    anna.change({ do: 'put', elements: [stroke('a1')] })
    settle()
    anna.change({ do: 'put', elements: [stroke('a1', { color: '#000000' })] })
    settle()
    host.change({ do: 'remove', ids: ['a1'] })
    settle()
    anna.undo() // the colour of something that is gone
    settle()
    assert.equal(room.server.elements.size, 0, 'the undo of a colour does not bring back what the host erased')

    host.undo()
    settle()
    assert.equal(room.server.elements.get('a1')?.by, 'anna', 'the host’s undo does, in her name')
    assert.deepEqual(sorted(anna.board.elements), sorted(room.server.elements))
  })

  for (let seed = 1; seed <= 60; seed++) {
    test(`everyone ends up with the same board, whatever is lost on the way (${seed})`, () => {
      const random = randomFrom(seed)
      const pick = <T>(items: T[]): T | undefined => items[Math.floor(random() * items.length)]
      const room = new Room()
      room.join('host', true)
      room.join('anna')
      room.join('ben')
      let ids = 0

      for (let i = 0; i < 400; i++) {
        const client = pick(room.clients)!
        const what = random()
        const known = [...client.board.elements.keys()]
        if (what < 0.16) client.change({ do: 'put', elements: [stroke(`e${ids++}`, { by: client.actor.id })] })
        else if (what < 0.22) {
          const id = pick(known)
          const element = id && client.board.elements.get(id)
          if (element) client.change({ do: 'put', elements: [{ ...element, color: `#${String(100000 + i)}` }] })
        } else if (what < 0.3) {
          const some = known.filter(() => random() < 0.3)
          if (some.length > 0) client.change({ do: 'remove', ids: some })
        } else if (what < 0.38) client.undo()
        else if (what < 0.42) client.redo()
        else if (what < 0.44) client.drop()
        else if (what < 0.5) client.comeBack()
        else if (what < 0.75) client.sendOne()
        else client.readOne()
      }

      room.clients.forEach(client => client.comeBack())
      for (const client of room.clients) while (client.outbox.length) client.sendOne()
      for (const client of room.clients) while (client.inbox.length) client.readOne()
      const truth = sorted(room.server.elements)
      for (const client of room.clients) {
        assert.equal(client.board.unconfirmed.length, 0)
        assert.deepEqual(sorted(client.board.elements), truth, client.actor.id)
      }
    })
  }
})
