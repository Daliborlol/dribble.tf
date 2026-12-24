import { Board, isId, isRecord, parseElement, type BoardElement } from '../../src/live/shared/board.ts'
import {
  isFileId,
  LIVE_LIMITS,
  parseName,
  parsePlayback,
  parseSource,
  PERSON_COLORS,
  POSE_INTERVAL_MS,
  type ByeReason,
  type ClientMessage,
  type DemoOrigin,
  type HostAction,
  type Person,
  type Playback,
  type Pose,
  type Room,
  type ServerMessage,
  type SessionSource,
} from '../../src/live/shared/protocol.ts'
import type { DemoFileInfo } from './demoFiles.ts'
import { hashToken, randomWord } from './random.ts'

//
// ─── A SESSION ──────────────────────────────────────────────────────────────────
//
// The people, the board and the playback of one link, and who may change what. It knows no
// sockets, files or clocks: those are handed in, so the tests can stand in for them.
//

/** Someone in the session right now. */
export type Connection = {
  send: (message: string) => void
  /** Skipped while the connection is behind. */
  sendVolatile: (message: string) => void
  isAlive: (ms: number) => Promise<boolean>
  end: (reason: ByeReason) => void
}

/** Someone who has been in the session. Their token lets them come back as the same person. */
type Member = {
  id: string
  tokenHash: string
  name: string
  color: string
  canDraw: boolean
  kicked: boolean
  /** The highest number of an op of theirs that was applied. */
  seen: number
  /** False for the host of a session that was started and not joined yet. */
  hasJoined: boolean
  lastSeenAt: number
}

/** A member who is there. */
type Presence = {
  member: Member
  connection: Connection
  /** The page load the connection belongs to. */
  page: string
  joinedAt: number
  person: Person
  pose: Pose | null
}

export type SessionHooks = {
  now: () => number
  /** Something changed that must be on disk. */
  save: () => void
  /** The driver has a file for the others. Resolves with why it cannot be taken, or with the slot for it. */
  openFile: (
    info: Omit<DemoFileInfo, 'id'>
  ) => Promise<{ fileId: string; ready: boolean; upload: string } | { refused: 'tooLarge' | 'full' }>
  /** Whoever was to send the demo file has gone. */
  uploaderGone: () => void
  /** No room on the disk: boards may shrink and small ones grow, but no more than that. */
  isDiskFull: () => boolean
  demoBytes: number
  keepDays: number
}

/** How long a second tab waits to hear whether the first one is still there. */
const ALIVE_MS = 1500
/** How long the playback waits for a driver who dropped out before someone else drives. */
export const DRIVER_GRACE_MS = 15_000
/** People remembered per session; those with nothing on the board go first. */
const MAX_MEMBERS = 400
/** What a board may always grow to, in the numbers of weightOf. */
const SMALL_BOARD = 50_000

export class Session {
  readonly id: string
  readonly createdAt: number
  readonly board: Board
  private readonly hooks: SessionHooks
  private readonly members = new Map<string, Member>()
  private readonly present = new Map<string, Presence>()
  private room: Room
  private source: SessionSource | null = null
  private sourceRev = 0
  /** Counts what the driver picks. sourceRev follows once the pick is what everyone sees. */
  private sourcePicks = 0
  private playback: Playback | null = null

  private dirtyPoses = new Set<string>()
  private poseTimer: ReturnType<typeof setTimeout> | undefined
  private driverTimer: ReturnType<typeof setTimeout> | undefined
  /** The driver only stands in for a host who dropped out. */
  private isStandIn = false
  /** Who drove before the first person came back after a break, and until when it is theirs again. */
  private displaced: { id: string; isStandIn: boolean; until: number } | null = null

  private constructor(id: string, createdAt: number, room: Room, board: Board, hooks: SessionHooks) {
    this.id = id
    this.createdAt = createdAt
    this.room = room
    this.board = board
    this.hooks = hooks
  }

  static create(id: string, hooks: SessionHooks): { session: Session; token: string } {
    const hostId = randomWord(10)
    const token = randomWord(40)
    const room: Room = { hostId, driverId: hostId, drawLocked: false, closed: false }
    const session = new Session(id, hooks.now(), room, new Board(), hooks)
    session.members.set(hostId, {
      id: hostId,
      tokenHash: hashToken(token),
      name: 'Host',
      color: PERSON_COLORS[0],
      canDraw: true,
      kicked: false,
      seen: 0,
      hasJoined: false,
      lastSeenAt: hooks.now(),
    })
    return { session, token }
  }

  //
  // ─── COMING AND GOING ───────────────────────────────────────────────────────────
  //

  get isEmpty() {
    return this.present.size === 0
  }

  /** What the page of an invitation shows before anyone has joined. */
  get summary() {
    const host = this.members.get(this.room.hostId)
    return {
      host: host?.name ?? null,
      people: this.present.size,
      closed: this.room.closed,
      full: this.present.size >= LIVE_LIMITS.people,
      source: this.source,
    }
  }

  /** Lets someone in, or says why not. The returned id is theirs. */
  async join(
    hello: Extract<ClientMessage, { t: 'hello' }>,
    connection: Connection
  ): Promise<{ id: string } | { refused: ByeReason }> {
    const hash = hello.token && hashToken(hello.token)
    let member = hash ? [...this.members.values()].find(({ tokenHash }) => tokenHash === hash) : undefined
    let token = hello.token ?? ''
    if (member?.kicked) return { refused: 'kicked' }

    // The same person twice: a lost connection that the server still believes in gives way. A second tab does not take
    // the place of the first, it joins as someone else.
    const before = member && this.present.get(member.id)
    if (member && before) {
      const isSecondTab = before.page !== hello.page && (await before.connection.isAlive(ALIVE_MS))
      if (member.kicked) return { refused: 'kicked' } // during the wait
      if (isSecondTab) member = undefined
      const still = member && this.present.get(member.id)
      if (still) {
        this.present.delete(still.member.id)
        still.connection.end('replaced')
      }
    }

    if (!member) {
      if (this.room.closed) return { refused: 'closed' }
      if (this.present.size >= LIVE_LIMITS.people) return { refused: 'full' }
      token = randomWord(40)
      member = {
        id: randomWord(10),
        tokenHash: hashToken(token),
        name: hello.name,
        color: hello.color ?? '',
        canDraw: true,
        kicked: false,
        seen: 0,
        hasJoined: true,
        lastSeenAt: this.hooks.now(),
      }
      this.members.set(member.id, member)
    } else if (this.present.size >= LIVE_LIMITS.people) {
      return { refused: 'full' }
    }

    member.name = hello.name
    member.color = this.freeColor(hello.color ?? member.color, member.id)
    member.lastSeenAt = this.hooks.now()
    member.hasJoined = true

    const person: Person = {
      id: member.id,
      name: member.name,
      color: member.color,
      canDraw: member.canDraw,
      load: { state: this.source ? 'loading' : 'ready' },
      synced: true,
    }
    const presence: Presence = {
      member,
      connection,
      page: hello.page,
      joinedAt: this.hooks.now(),
      person,
      pose: null,
    }
    this.present.set(member.id, presence)
    this.forgetMembers()

    this.settleDriver(member.id)
    this.sendTo(presence, {
      t: 'welcome',
      you: member.id,
      token,
      room: this.room,
      people: [...this.present.values()].map(({ person }) => person),
      source: this.source,
      sourceRev: this.sourceRev,
      playback: this.playback,
      elements: [...this.board.elements.values()],
      poses: this.posesFor(member.id),
      seen: member.seen,
      now: this.hooks.now(),
      demoBytes: this.hooks.demoBytes,
      keepDays: this.hooks.keepDays,
    })
    this.broadcast({ t: 'person', person }, member.id)
    this.hooks.save()
    return { id: member.id }
  }

  /** Someone's connection has ended. Nothing happens when a newer one of theirs has taken its place. */
  leave(id: string, connection: Connection) {
    const presence = this.present.get(id)
    if (!presence || presence.connection !== connection) return
    this.present.delete(id)
    this.dirtyPoses.delete(id)
    presence.member.lastSeenAt = this.hooks.now()
    this.broadcast({ t: 'left', id })

    if (this.isEmpty) {
      this.stopClock()
      clearTimeout(this.poseTimer)
      this.poseTimer = undefined
      clearTimeout(this.driverTimer)
      this.driverTimer = undefined
    } else if (id === this.room.driverId) {
      clearTimeout(this.driverTimer)
      this.driverTimer = setTimeout(() => this.replaceDriver(), DRIVER_GRACE_MS)
      this.driverTimer.unref?.()
    }
    this.hooks.save()
  }

  /** Nobody has ever been here: the link was asked for and not used. */
  get isUnused() {
    return [...this.members.values()].every(({ hasJoined }) => !hasJoined)
  }

  /** Ends the session for everyone. */
  end(reason: ByeReason) {
    clearTimeout(this.poseTimer)
    clearTimeout(this.driverTimer)
    for (const { connection } of [...this.present.values()]) connection.end(reason)
  }

  /** An empty session must not play on until someone comes back tomorrow. */
  private stopClock() {
    if (!this.playback?.playing) return
    this.playback = { ...this.playback, playing: false, tick: this.tickNow(), at: this.hooks.now() }
  }

  /** The tick everyone should be at. 0.015 s is the tick of TF2; the browsers know their demo's own. */
  private tickNow() {
    const { playback } = this
    if (!playback) return 0
    if (!playback.playing) return playback.tick
    const seconds = (this.hooks.now() - playback.at) / 1000
    return Math.max(0, playback.tick + (seconds * playback.speed) / 0.015)
  }

  /** Someone came in: they may be the one who drives. */
  private settleDriver(id: string) {
    const { hostId, driverId } = this.room
    if (id === driverId) {
      clearTimeout(this.driverTimer)
      this.driverTimer = undefined
      return
    }
    // After a restart of the server everyone comes back within seconds, in any order
    const { displaced } = this
    if (displaced?.id === id && this.hooks.now() < displaced.until) {
      return this.setDriver(id, displaced.isStandIn)
    }
    // The host takes back what a stand-in did for them
    const isHostBack = id === hostId && this.isStandIn
    const isAlone = this.present.size === 1
    if (!isHostBack && !isAlone) return
    const { isStandIn } = this
    this.setDriver(id, id !== hostId)
    // Not lost when the host was quicker than whoever they had handed over to
    this.displaced = isAlone ? { id: driverId, isStandIn, until: this.hooks.now() + DRIVER_GRACE_MS } : displaced
  }

  private replaceDriver() {
    this.driverTimer = undefined
    if (this.isEmpty || this.present.has(this.room.driverId)) return
    this.hooks.uploaderGone()
    const { hostId } = this.room
    const longest = [...this.present.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0]
    const next = this.present.has(hostId) ? hostId : longest.member.id
    this.setDriver(next, next !== hostId)
  }

  private setDriver(id: string, isStandIn: boolean) {
    clearTimeout(this.driverTimer)
    this.driverTimer = undefined
    this.displaced = null
    this.isStandIn = isStandIn
    this.room = { ...this.room, driverId: id }
    this.broadcast({ t: 'room', room: this.room })
    this.hooks.save()
  }

  private freeColor(wanted: string, id: string) {
    const taken = new Set(
      [...this.present.values()].filter(({ member }) => member.id !== id).map(({ member }) => member.color)
    )
    if (wanted && !taken.has(wanted)) return wanted
    return PERSON_COLORS.find(color => !taken.has(color)) ?? (wanted || PERSON_COLORS[0])
  }

  /** Forgets the people who left the longest ago, first those who drew nothing that is still there. */
  private forgetMembers() {
    if (this.members.size <= MAX_MEMBERS) return
    const authors = new Set([...this.board.elements.values()].map(({ by }) => by))
    const away = [...this.members.values()]
      .filter(({ id }) => id !== this.room.hostId && !this.present.has(id))
      .sort((a, b) => Number(authors.has(a.id)) - Number(authors.has(b.id)) || a.lastSeenAt - b.lastSeenAt)
    for (const { id } of away.slice(0, this.members.size - MAX_MEMBERS)) this.members.delete(id)
  }

  //
  // ─── MESSAGES ───────────────────────────────────────────────────────────────────
  //

  private mayDraw({ member }: Presence) {
    if (member.id === this.room.hostId) return true
    return member.canDraw && !this.room.drawLocked
  }

  /**
   * A checked message from someone who is in. Returns how many bytes it makes the server send to each of the others
   * beyond its own size: a few ids can bring back a whole board.
   */
  handle(id: string, message: ClientMessage): number {
    const from = this.present.get(id)
    if (!from) return 0
    if (message.t === 'op') return this.applyOp(from, message)
    this.answer(from, message)
    return 0
  }

  private applyOp(from: Presence, { op: wanted, n }: Extract<ClientMessage, { t: 'op' }>): number {
    const { id } = from.member
    const isHost = id === this.room.hostId
    const isFull = wanted.do !== 'remove' && this.board.size > SMALL_BOARD && this.hooks.isDiskFull()
    const op = isFull ? null : this.board.apply(wanted, { id, isHost, canDraw: this.mayDraw(from) })
    from.member.seen = Math.max(from.member.seen, n)
    // Everyone hears of a change in the same order, its author too, who also learns what was refused
    let size = 0
    if (op) {
      const text = JSON.stringify({ t: 'op', by: id, op } satisfies ServerMessage)
      if (wanted.do === 'restore') size = text.length
      for (const [other, { connection }] of this.present) if (other !== id) connection.send(text)
      this.hooks.save()
    }
    this.sendTo(from, { t: 'op', by: id, op, n })
    return size
  }

  private answer(from: Presence, message: Exclude<ClientMessage, { t: 'op' }>) {
    const { id } = from.member
    const isHost = id === this.room.hostId
    const isDriver = id === this.room.driverId

    switch (message.t) {
      case 'hello':
        return // once is enough

      case 'time':
        return this.sendTo(from, { t: 'time', c: message.c, s: this.hooks.now() })

      case 'pose':
        from.pose = message.pose
        this.dirtyPoses.add(id)
        this.schedulePoses()
        return

      case 'draft':
        if (!this.mayDraw(from)) return
        return this.broadcast({ t: 'draft', by: id, draft: message.draft }, id)

      case 'draftEnd':
        return this.broadcast({ t: 'draftEnd', by: id, id: message.id }, id)

      case 'ping':
        return this.broadcast({ t: 'ping', by: id, position: message.position, map: message.map }, id)

      case 'source':
        if (isDriver) {
          this.setSource(id, message.source).catch(error => console.error('[live] a demo was not set', error))
        }
        return

      case 'playback': {
        // Someone who has just lost the playback waits for the answer to their last seek: it is where everyone is
        if (!isDriver && this.playback) return this.sendTo(from, { t: 'playback', playback: this.playback, by: id })
        if (!isDriver || message.playback.source !== this.sourceRev) return
        this.playback = { ...message.playback, at: this.hooks.now() }
        this.broadcast({ t: 'playback', playback: this.playback, by: id })
        this.hooks.save()
        return
      }

      case 'status': {
        const { load, synced, following } = message
        const person = { ...from.person }
        if (load) person.load = load
        if (synced !== undefined) person.synced = synced
        if (following === null) delete person.following
        else if (following !== undefined && following !== id) person.following = following
        from.person = person
        return this.broadcast({ t: 'person', person })
      }

      case 'profile': {
        const { member } = from
        member.name = message.name
        member.color = this.freeColor(message.color, id)
        from.person = { ...from.person, name: member.name, color: member.color }
        this.broadcast({ t: 'person', person: from.person })
        this.hooks.save()
        return
      }

      case 'drive':
        // The driver hands over, and the host can take it back at any time
        if (!this.present.has(message.id) || message.id === this.room.driverId) return
        if (isDriver || isHost) this.setDriver(message.id, false)
        return

      case 'gather':
        if (isDriver || isHost) this.broadcast({ t: 'gather', by: id }, id)
        return

      case 'host':
        if (isHost) this.applyHostAction(message.action)
        return

      case 'leave':
        return // the connection closes right after
    }
  }

  private applyHostAction(action: HostAction) {
    if (action.do === 'lock' || action.do === 'close') {
      const change = action.do === 'lock' ? { drawLocked: action.on } : { closed: action.on }
      this.room = { ...this.room, ...change }
      this.broadcast({ t: 'room', room: this.room })
      this.hooks.save()
      return
    }

    if (action.id === this.room.hostId) return
    const member = this.members.get(action.id)
    const presence = this.present.get(action.id)
    if (!member) return

    if (action.do === 'mute') {
      member.canDraw = !action.on
      if (presence) {
        presence.person = { ...presence.person, canDraw: member.canDraw }
        this.broadcast({ t: 'person', person: presence.person })
      }
    } else {
      member.kicked = true
      if (presence) {
        // Gone at once: nothing they still send counts
        this.leave(action.id, presence.connection)
        presence.connection.end('kicked')
        if (action.id === this.room.driverId) this.replaceDriver()
      }
    }
    this.hooks.save()
  }

  //
  // ─── DEMO AND MAP ───────────────────────────────────────────────────────────────
  //

  private async setSource(by: string, source: SessionSource) {
    const pick = ++this.sourcePicks
    let upload: string | undefined
    let shown = source

    if (source.kind === 'demo' && source.origin.kind === 'file') {
      const slot = await this.hooks.openFile({ demo: source.demo, size: source.origin.size })
      if (pick !== this.sourcePicks) return // the driver has moved on
      let origin: DemoOrigin
      if ('refused' in slot) {
        origin = { kind: 'none', reason: slot.refused }
      } else {
        origin = { kind: 'file', fileId: slot.fileId, size: source.origin.size, ready: slot.ready }
        if (!slot.ready) upload = slot.upload
      }
      shown = { ...source, origin }
    }

    // Not before: whoever comes in during the wait must not get the old demo under the new number
    const sourceRev = ++this.sourceRev
    this.source = shown
    // It starts paused: the others still have to load it
    this.playback =
      source.kind === 'demo' ? { source: sourceRev, playing: false, speed: 1, tick: 0, at: this.hooks.now() } : null
    for (const presence of this.present.values()) {
      const load: Person['load'] = { state: presence.member.id === by ? 'ready' : 'loading' }
      presence.person = { ...presence.person, load, synced: true }
    }

    for (const presence of this.present.values()) {
      const isDriver = presence.member.id === by
      this.sendTo(presence, {
        t: 'source',
        source: shown,
        sourceRev,
        by,
        ...(isDriver && upload ? { upload } : {}),
      })
    }
    for (const { person } of this.present.values()) this.broadcast({ t: 'person', person })
    this.hooks.save()
  }

  /** The upload of a demo file has ended. */
  fileDone(fileId: string, isReady: boolean) {
    const { source } = this
    if (source?.kind !== 'demo' || source.origin.kind !== 'file') return
    if (source.origin.fileId !== fileId) return
    const origin: DemoOrigin = isReady ? { ...source.origin, ready: true } : { kind: 'none', reason: 'failed' }
    this.source = { ...source, origin }
    this.broadcast({
      t: 'source',
      source: this.source,
      sourceRev: this.sourceRev,
      by: this.room.driverId,
    })
    this.hooks.save()
  }

  /** The file of the current demo, when it came from someone's disk. */
  get currentFile(): DemoFileInfo | null {
    const { source } = this
    if (source?.kind !== 'demo' || source.origin.kind !== 'file') return null
    return { id: source.origin.fileId, demo: source.demo, size: source.origin.size }
  }

  //
  // ─── SENDING ────────────────────────────────────────────────────────────────────
  //

  private sendTo({ connection }: Presence, message: ServerMessage) {
    connection.send(JSON.stringify(message))
  }

  private broadcast(message: ServerMessage, exceptId?: string) {
    const text = JSON.stringify(message)
    for (const [id, { connection }] of this.present) if (id !== exceptId) connection.send(text)
  }

  private posesFor(id: string): [string, Pose][] {
    const poses: [string, Pose][] = []
    for (const [other, { pose }] of this.present) if (pose && other !== id) poses.push([other, pose])
    return poses
  }

  /** Everyone's cameras go out together, so that 24 people cost 20 messages a second each and not 460. */
  private schedulePoses() {
    if (this.poseTimer || this.present.size < 2) return
    this.poseTimer = setTimeout(() => {
      this.poseTimer = undefined
      const parts: [string, string][] = []
      for (const id of this.dirtyPoses) {
        const pose = this.present.get(id)?.pose
        if (pose) parts.push([id, JSON.stringify([id, pose])])
      }
      this.dirtyPoses.clear()
      for (const [id, { connection }] of this.present) {
        const others = parts.filter(([from]) => from !== id)
        if (others.length === 0) continue
        connection.sendVolatile(`{"t":"poses","poses":[${others.map(([, part]) => part).join(',')}]}`)
      }
    }, POSE_INTERVAL_MS)
    this.poseTimer.unref?.()
  }

  //
  // ─── STORING ────────────────────────────────────────────────────────────────────
  //

  toJSON() {
    return {
      version: 1,
      id: this.id,
      createdAt: this.createdAt,
      room: this.room,
      isStandIn: this.isStandIn,
      members: [...this.members.values()],
      source: this.source,
      sourceRev: this.sourceRev,
      playback: this.playback && { ...this.playback, playing: false, tick: this.tickNow() },
      elements: [...this.board.elements.values()],
    }
  }

  /** A stored session, or null when the file does not hold one. */
  static restore(value: unknown, hooks: SessionHooks): Session | null {
    if (!isRecord(value) || value.version !== 1 || typeof value.id !== 'string') return null
    const { room, members, elements } = value
    if (!isRecord(room) || !isId(room.hostId) || !Array.isArray(members)) return null

    const board = new Board(
      (Array.isArray(elements) ? elements : [])
        .map(parseElement)
        .filter((element): element is BoardElement => element !== null)
    )
    const session = new Session(
      value.id,
      typeof value.createdAt === 'number' ? value.createdAt : hooks.now(),
      {
        hostId: room.hostId,
        driverId: isId(room.driverId) ? room.driverId : room.hostId,
        drawLocked: room.drawLocked === true,
        closed: room.closed === true,
      },
      board,
      hooks
    )
    session.isStandIn = value.isStandIn === true

    for (const raw of members) {
      const name = isRecord(raw) ? parseName(raw.name) : null
      if (!isRecord(raw) || !isId(raw.id) || typeof raw.tokenHash !== 'string' || !name) continue
      session.members.set(raw.id, {
        id: raw.id,
        tokenHash: raw.tokenHash,
        name,
        color: typeof raw.color === 'string' ? raw.color : '',
        canDraw: raw.canDraw !== false,
        kicked: raw.kicked === true,
        seen: Number.isSafeInteger(raw.seen) ? (raw.seen as number) : 0,
        hasJoined: true,
        lastSeenAt: typeof raw.lastSeenAt === 'number' ? raw.lastSeenAt : 0,
      })
    }

    session.source = parseSource(value.source)
    // An upload that the restart cut off never ends
    const origin = session.source?.kind === 'demo' ? session.source.origin : null
    if (session.source?.kind === 'demo' && origin?.kind === 'file' && !(origin.ready && isFileId(origin.fileId))) {
      session.source = { ...session.source, origin: { kind: 'none', reason: 'failed' } }
    }
    session.sourceRev = Number.isSafeInteger(value.sourceRev) ? (value.sourceRev as number) : 0
    session.playback = parsePlayback(value.playback)
    if (session.playback) session.playback.at = hooks.now()
    return session
  }
}
