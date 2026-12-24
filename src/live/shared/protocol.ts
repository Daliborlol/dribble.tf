import {
  BOARD_LIMITS,
  isCoordinate,
  isId,
  isRecord,
  parseOp,
  parsePoint,
  parseText,
  STROKE_SHAPES,
  type BoardElement,
  type BoardOp,
  type Point,
  type StrokeShape,
  type StrokeWidth,
} from './board.ts'

//
// ─── THE LIVE SESSION PROTOCOL ──────────────────────────────────────────────────
//
// What the browser and the session server say to each other: JSON text messages over one
// WebSocket, and the demo file over plain HTTP. specs/live-sessions.md explains it. The same
// rules as in board.ts apply here, because the server runs this file as it is.
//
// The server checks every message with parseClientMessage and trusts nothing else. The browser
// checks what it gets from the server too: a session server is whatever the site was built with,
// but the drawings, names and links in its messages come from other people.
//

export const PROTOCOL_VERSION = 1

export const LIVE_LIMITS = {
  people: 24,
  nameLength: 24,
  /** Bytes of one message, both ways except for the welcome, which holds the whole board. */
  messageBytes: 512 * 1024,
  /** Points of a stroke in progress in one message; a long pause in the network sends more messages. */
  draftPoints: 200,
  /** The largest demo the server takes, in bytes. The server may be set to less. */
  demoBytes: 300 * 1024 * 1024,
  urlLength: 2000,
  fileNameLength: 120,
} as const

/** How often a browser sends its camera at most, and how often the server passes them on. */
export const POSE_INTERVAL_MS = 50
/** The speeds of the playback bar (PLAYBACK_SPEED_OPTIONS). */
export const PLAYBACK_SPEEDS = [3, 2, 1, 0.5, 0.1] as const
/** Colours a person can have. No red or blue: those are the teams. */
export const PERSON_COLORS = [
  '#f8a300',
  '#40db14',
  '#f800d7',
  '#9671d8',
  '#19d3c5',
  '#ffe14d',
  '#ff8f6b',
  '#b6ff5c',
  '#ffffff',
  '#c79a6b',
] as const

const SESSION_ID = /^[A-Za-z0-9]{16}$/
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/
const FILE_ID = /^[A-Za-z0-9]{16}$/

export const isSessionId = (value: unknown): value is string => typeof value === 'string' && SESSION_ID.test(value)
export const isToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value)
export const isFileId = (value: unknown): value is string => typeof value === 'string' && FILE_ID.test(value)

//
// ─── STATE ──────────────────────────────────────────────────────────────────────
//

/** What a person's viewer is doing with the session's demo or map. */
export type LoadState = {
  state: 'loading' | 'ready' | 'failed'
  /** Percent of the download, while there is one. */
  progress?: number
}

export type Person = {
  id: string
  name: string
  color: string
  /** The host can take this away. */
  canDraw: boolean
  load: LoadState
  /** On the session's playback; false after someone paused or searched the demo on their own. */
  synced: boolean
  /** The id of the person whose view they watch. */
  following?: string
}

export type Room = {
  hostId: string
  /** Who drives the playback and picks the demo. The host, until handed over. */
  driverId: string
  /** Only the host draws. */
  drawLocked: boolean
  /** Nobody new gets in. */
  closed: boolean
}

/** Where guests get the demo from. */
export type DemoOrigin =
  | { kind: 'demosTf'; id: string }
  | { kind: 'link'; url: string }
  | { kind: 'sample' }
  /** Sent through the server. `ready` once all of it is there; a download can start before. */
  | { kind: 'file'; fileId: string; size: number; ready: boolean }
  /** The driver has a demo nobody else can get, for example because the server refused the file. */
  | { kind: 'none'; reason: 'tooLarge' | 'full' | 'failed' | 'unknown' }

/** What the driver has on screen. */
export type SessionSource =
  | { kind: 'map'; map: string }
  | {
      kind: 'demo'
      map: string
      name: string
      /** getDemoBookmarksKey: tells whether two people have the same demo. */
      demo: string
      origin: DemoOrigin
    }

/**
 * The shared playback. It is a point on a clock, not a live position: at the server time `at` the demo was at `tick`, and
 * it has gone on from there at `speed` since. Everyone, the driver too, works out the tick from it, so nobody stalls
 * when the driver's tab is in the background.
 */
export type Playback = {
  /** The source this belongs to, see `sourceRev`. */
  source: number
  playing: boolean
  speed: number
  /** A demo tick: playback tick + startDemoTick. Two parsers can start the timeline at different ticks. */
  tick: number
  at: number
}

/** The playback as the driver sends it: the server adds the time. */
export type PlaybackChange = Pick<Playback, 'source' | 'playing' | 'speed' | 'tick'>

/**
 * A hole in the map: what is higher than `z` in the square of `r` units to each side of x, y is cut away, so that one can
 * look and draw into a building. Only there: elsewhere the roofs stay.
 */
export type Cut = { x: number; y: number; z: number; r: number }

export const CAMERA_MODES = ['rts', 'spectator', 'pov'] as const
export type CameraMode = (typeof CAMERA_MODES)[number]

/** A person's camera, cursor and laser, up to 20 times a second. Positions are in Source map units. */
export type Pose = {
  mode: CameraMode
  position: Point
  quaternion: [number, number, number, number]
  /** Vertical field of view in degrees, and width / height of the view. */
  fov: number
  aspect: number
  /** RTS: what the camera orbits, and its heading, which a rounded position from straight above would lose. */
  target?: Point
  theta?: number
  /** POV: the player being watched, by entity id, and whether from behind (the chase camera). */
  entityId?: number
  chase?: boolean
  /** The hole this person has cut into the map. */
  cut?: Cut
  /** Where the pointer is on the map, while it is on the map. */
  cursor?: Point
  /** The laser pointer is on, at the cursor. */
  laser?: boolean
}

/** A stroke while it is being drawn. `points` are the ones from index `from` on; the ones before stay. */
export type Draft = {
  id: string
  shape: StrokeShape
  color: string
  width: StrokeWidth
  map: string
  from: number
  points: number[]
  normals?: number[]
  breaks?: number[]
}

export type HostAction =
  | { do: 'lock'; on: boolean }
  | { do: 'close'; on: boolean }
  | { do: 'mute'; id: string; on: boolean }
  | { do: 'kick'; id: string }

//
// ─── MESSAGES ───────────────────────────────────────────────────────────────────
//

export type ClientMessage =
  | {
      t: 'hello'
      version: number
      session: string
      name: string
      color?: string
      /** Proves who this is after a reload or a lost connection. */
      token?: string
      /** Random, one per page load: tells a reconnect from a second tab. */
      page: string
    }
  | { t: 'time'; c: number }
  | { t: 'pose'; pose: Pose }
  | { t: 'draft'; draft: Draft }
  | { t: 'draftEnd'; id: string }
  | { t: 'ping'; position: Point; map: string }
  | { t: 'op'; n: number; op: BoardOp }
  | { t: 'source'; source: SessionSource }
  | { t: 'playback'; playback: PlaybackChange }
  | { t: 'status'; load?: LoadState; synced?: boolean; following?: string | null }
  | { t: 'profile'; name: string; color: string }
  /** The driver hands over, or the host takes it back. */
  | { t: 'drive'; id: string }
  /** The driver asks everyone to follow them. */
  | { t: 'gather' }
  | { t: 'host'; action: HostAction }
  | { t: 'leave' }

/** Why the server ended or refused a session, in the close reason and in `bye`. */
export const BYE_REASONS = [
  'notFound',
  'version',
  'full',
  'closed',
  'kicked',
  'replaced',
  'tooFast',
  'badMessage',
  'shutdown',
] as const
export type ByeReason = (typeof BYE_REASONS)[number]

export type ServerMessage =
  | {
      t: 'welcome'
      you: string
      token: string
      room: Room
      people: Person[]
      source: SessionSource | null
      sourceRev: number
      playback: Playback | null
      elements: BoardElement[]
      poses: [string, Pose][]
      /** The highest number of an op of yours that the server has seen. */
      seen: number
      now: number
      /** Bytes of a demo this server takes. */
      demoBytes: number
      /** Days a session is kept after the last visitor. */
      keepDays: number
    }
  | { t: 'time'; c: number; s: number }
  | { t: 'person'; person: Person }
  | { t: 'left'; id: string }
  | { t: 'room'; room: Room }
  | { t: 'poses'; poses: [string, Pose][] }
  | { t: 'draft'; by: string; draft: Draft }
  | { t: 'draftEnd'; by: string; id: string }
  | { t: 'ping'; by: string; position: Point; map: string }
  /** A change to the board, to everyone. `n` is there for its author: op `n` is done, `op` is what was allowed of it. */
  | { t: 'op'; by: string; op: BoardOp | null; n?: number }
  | { t: 'source'; source: SessionSource; sourceRev: number; by: string; upload?: string }
  | { t: 'playback'; playback: Playback; by: string }
  | { t: 'gather'; by: string }
  | { t: 'bye'; reason: ByeReason }

//
// ─── READING UNTRUSTED VALUES ───────────────────────────────────────────────────
//

const isFiniteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && value >= min && value <= max

const isIntegerIn = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max

const isMap = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= BOARD_LIMITS.mapLength

/** A colour a person can choose: any of ours, or their own in the same notation. */
const isPersonColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value)

export const parseName = (value: unknown): string | null => parseText(value, LIVE_LIMITS.nameLength)

/** A web link without a password in it, as the ?demoUrl= links are checked. */
export const parseWebUrl = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > LIVE_LIMITS.urlLength) return null
  try {
    const url = new URL(value)
    const isWeb = url.protocol === 'https:' || url.protocol === 'http:'
    return isWeb && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

export const parseLoadState = (value: unknown): LoadState | null => {
  if (!isRecord(value)) return null
  const state = (['loading', 'ready', 'failed'] as const).find(name => name === value.state)
  if (!state) return null
  return isFiniteIn(value.progress, 0, 100) ? { state, progress: Math.round(value.progress) } : { state }
}

const parseOrigin = (value: unknown): DemoOrigin | null => {
  if (!isRecord(value)) return null
  switch (value.kind) {
    case 'demosTf':
      return typeof value.id === 'string' && /^\d{1,12}$/.test(value.id) ? { kind: 'demosTf', id: value.id } : null
    case 'link': {
      const url = parseWebUrl(value.url)
      return url ? { kind: 'link', url } : null
    }
    case 'sample':
      return { kind: 'sample' }
    case 'file':
      // The server says what is too large
      if (!isIntegerIn(value.size, 1, Number.MAX_SAFE_INTEGER)) return null
      // The server gives out the id; the driver only says that there is a file and how large it is
      return {
        kind: 'file',
        fileId: isFileId(value.fileId) ? value.fileId : '',
        size: value.size,
        ready: value.ready === true,
      }
    case 'none': {
      const reason = (['tooLarge', 'full', 'failed', 'unknown'] as const).find(name => name === value.reason)
      return { kind: 'none', reason: reason ?? 'unknown' }
    }
    default:
      return null
  }
}

export const parseSource = (value: unknown): SessionSource | null => {
  if (!isRecord(value) || !isMap(value.map)) return null
  if (value.kind === 'map') return { kind: 'map', map: value.map }
  if (value.kind !== 'demo') return null

  const { demo } = value
  if (typeof demo !== 'string' || !demo || demo.length > BOARD_LIMITS.demoLength) return null
  const origin = parseOrigin(value.origin)
  if (!origin) return null
  const name = parseText(value.name, LIVE_LIMITS.fileNameLength) ?? 'demo.dem'
  return { kind: 'demo', map: value.map, name, demo, origin }
}

export const parsePlaybackChange = (value: unknown): PlaybackChange | null => {
  if (!isRecord(value)) return null
  const { source, playing, speed, tick } = value
  if (!isIntegerIn(source, 0, Number.MAX_SAFE_INTEGER) || typeof playing !== 'boolean') return null
  if (!PLAYBACK_SPEEDS.some(option => option === speed)) return null
  if (!isFiniteIn(tick, 0, BOARD_LIMITS.tick)) return null
  return { source, playing, speed: speed as number, tick }
}

export const parsePlayback = (value: unknown): Playback | null => {
  const change = parsePlaybackChange(value)
  if (!change || !isRecord(value)) return null
  return isFiniteIn(value.at, 0, Number.MAX_SAFE_INTEGER) ? { ...change, at: value.at } : null
}

const parseCut = (value: unknown): Cut | null => {
  if (!isRecord(value)) return null
  const { x, y, z, r } = value
  if (!isCoordinate(x) || !isCoordinate(y) || !isCoordinate(z)) return null
  if (!isFiniteIn(r, 1, 20_000)) return null
  return { x: Math.round(x), y: Math.round(y), z: Math.round(z), r: Math.round(r) }
}

export const parsePose = (value: unknown): Pose | null => {
  if (!isRecord(value)) return null
  const mode = CAMERA_MODES.find(name => name === value.mode)
  const position = parsePoint(value.position)
  const { quaternion } = value
  if (!mode || !position) return null
  if (!Array.isArray(quaternion) || quaternion.length !== 4) return null
  if (!quaternion.every(part => isFiniteIn(part, -1.01, 1.01))) return null
  // Close to zero it would not be a direction
  if (Math.hypot(...(quaternion as number[])) < 0.5) return null
  if (!isFiniteIn(value.fov, 1, 170) || !isFiniteIn(value.aspect, 0.05, 20)) return null

  const pose: Pose = {
    mode,
    position,
    quaternion: quaternion.map(part => Math.round(part * 1e4) / 1e4) as Pose['quaternion'],
    fov: Math.round(value.fov * 100) / 100,
    aspect: Math.round(value.aspect * 1000) / 1000,
  }
  const target = parsePoint(value.target)
  if (target) pose.target = target
  if (isFiniteIn(value.theta, -1000, 1000)) pose.theta = Math.round(value.theta * 1e4) / 1e4
  if (isIntegerIn(value.entityId, 0, 65_535)) pose.entityId = value.entityId
  if (value.chase === true) pose.chase = true
  const cut = parseCut(value.cut)
  if (cut) pose.cut = cut
  const cursor = parsePoint(value.cursor)
  if (cursor) {
    pose.cursor = cursor
    if (value.laser === true) pose.laser = true
  }
  return pose
}

export const parseDraft = (value: unknown): Draft | null => {
  if (!isRecord(value) || !isId(value.id) || !isMap(value.map)) return null
  const { color, width, points, normals, breaks } = value
  const shape = STROKE_SHAPES.find(name => name === value.shape)
  if (!shape || !isPersonColor(color) || !isIntegerIn(width, 0, 2)) return null
  if (!isIntegerIn(value.from, 0, BOARD_LIMITS.points)) return null
  if (!Array.isArray(points) || points.length % 3 !== 0) return null
  if (points.length > LIVE_LIMITS.draftPoints * 3 || !points.every(isCoordinate)) return null
  if (value.from + points.length / 3 > BOARD_LIMITS.points) return null

  const draft: Draft = {
    id: value.id,
    shape,
    color,
    width: width as StrokeWidth,
    map: value.map,
    from: value.from,
    points: [...points],
  }
  if (normals !== undefined) {
    if (!Array.isArray(normals) || normals.length !== points.length / 3) return null
    if (!normals.every(item => isIntegerIn(item, 0, 65_535))) return null
    draft.normals = [...normals]
  }
  if (breaks !== undefined) {
    if (!Array.isArray(breaks) || breaks.length > BOARD_LIMITS.points) return null
    if (!breaks.every(item => isIntegerIn(item, 1, BOARD_LIMITS.points))) return null
    draft.breaks = [...breaks]
  }
  return draft
}

const parseHostAction = (value: unknown): HostAction | null => {
  if (!isRecord(value)) return null
  const on = value.on === true
  if (value.do === 'lock' || value.do === 'close') return { do: value.do, on }
  if (!isId(value.id)) return null
  if (value.do === 'mute') return { do: 'mute', id: value.id, on }
  if (value.do === 'kick') return { do: 'kick', id: value.id }
  return null
}

const parseJson = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

/** A message from a browser as a new, valid object, or null. */
export const parseClientMessage = (text: string): ClientMessage | null => {
  const raw = parseJson(text)
  if (!raw) return null

  switch (raw.t) {
    case 'hello': {
      const name = parseName(raw.name)
      if (!name || !isSessionId(raw.session) || !isToken(raw.page)) return null
      if (!isIntegerIn(raw.version, 0, 1e6)) return null
      return {
        t: 'hello',
        version: raw.version,
        session: raw.session,
        name,
        page: raw.page,
        ...(isPersonColor(raw.color) ? { color: raw.color } : {}),
        ...(isToken(raw.token) ? { token: raw.token } : {}),
      }
    }
    case 'time':
      return isFiniteIn(raw.c, 0, Number.MAX_SAFE_INTEGER) ? { t: 'time', c: raw.c } : null
    case 'pose': {
      const pose = parsePose(raw.pose)
      return pose && { t: 'pose', pose }
    }
    case 'draft': {
      const draft = parseDraft(raw.draft)
      return draft && { t: 'draft', draft }
    }
    case 'draftEnd':
      return isId(raw.id) ? { t: 'draftEnd', id: raw.id } : null
    case 'ping': {
      const position = parsePoint(raw.position)
      return position && isMap(raw.map) ? { t: 'ping', position, map: raw.map } : null
    }
    case 'op': {
      const op = parseOp(raw.op)
      return op && isIntegerIn(raw.n, 1, Number.MAX_SAFE_INTEGER) ? { t: 'op', n: raw.n, op } : null
    }
    case 'source': {
      const source = parseSource(raw.source)
      return source && { t: 'source', source }
    }
    case 'playback': {
      const playback = parsePlaybackChange(raw.playback)
      return playback && { t: 'playback', playback }
    }
    case 'status': {
      const load = parseLoadState(raw.load)
      return {
        t: 'status',
        ...(load ? { load } : {}),
        ...(typeof raw.synced === 'boolean' ? { synced: raw.synced } : {}),
        ...(raw.following === null || isId(raw.following) ? { following: raw.following } : {}),
      }
    }
    case 'profile': {
      const name = parseName(raw.name)
      return name && isPersonColor(raw.color) ? { t: 'profile', name, color: raw.color } : null
    }
    case 'drive':
      return isId(raw.id) ? { t: 'drive', id: raw.id } : null
    case 'gather':
    case 'leave':
      return { t: raw.t }
    case 'host': {
      const action = parseHostAction(raw.action)
      return action && { t: 'host', action }
    }
    default:
      return null
  }
}

const parsePerson = (value: unknown): Person | null => {
  if (!isRecord(value) || !isId(value.id) || !isPersonColor(value.color)) return null
  const name = parseName(value.name)
  const load = parseLoadState(value.load)
  if (!name || !load) return null
  return {
    id: value.id,
    name,
    color: value.color,
    canDraw: value.canDraw === true,
    load,
    synced: value.synced === true,
    ...(isId(value.following) ? { following: value.following } : {}),
  }
}

const parseRoom = (value: unknown): Room | null =>
  isRecord(value) && isId(value.hostId) && isId(value.driverId)
    ? {
        hostId: value.hostId,
        driverId: value.driverId,
        drawLocked: value.drawLocked === true,
        closed: value.closed === true,
      }
    : null

const parsePoses = (value: unknown): [string, Pose][] => {
  if (!Array.isArray(value)) return []
  const poses: [string, Pose][] = []
  for (const entry of value.slice(0, LIVE_LIMITS.people)) {
    const pose = Array.isArray(entry) && isId(entry[0]) ? parsePose(entry[1]) : null
    if (pose) poses.push([entry[0], pose])
  }
  return poses
}

const parseAcceptedOp = (value: unknown): BoardOp | null | undefined =>
  value === null ? null : (parseOp(value) ?? undefined)

/** A message from the server as a new, valid object, or null. */
export const parseServerMessage = (text: string): ServerMessage | null => {
  const raw = parseJson(text)
  if (!raw) return null

  switch (raw.t) {
    case 'welcome': {
      const room = parseRoom(raw.room)
      if (!room || !isId(raw.you) || !isToken(raw.token)) return null
      if (!isFiniteIn(raw.now, 0, Number.MAX_SAFE_INTEGER)) return null
      const people = Array.isArray(raw.people)
        ? raw.people.map(parsePerson).filter((person): person is Person => person !== null)
        : []
      // One op with everything, so the same checks run; an element that does not pass is left out
      const elements = (Array.isArray(raw.elements) ? raw.elements : [])
        .slice(0, BOARD_LIMITS.elements)
        .flatMap(element => {
          const op = parseOp({ do: 'put', elements: [element] })
          return op?.do === 'put' ? op.elements : []
        })
      return {
        t: 'welcome',
        you: raw.you,
        token: raw.token,
        room,
        people,
        source: parseSource(raw.source),
        sourceRev: isIntegerIn(raw.sourceRev, 0, Number.MAX_SAFE_INTEGER) ? raw.sourceRev : 0,
        playback: parsePlayback(raw.playback),
        elements,
        poses: parsePoses(raw.poses),
        seen: isIntegerIn(raw.seen, 0, Number.MAX_SAFE_INTEGER) ? raw.seen : 0,
        now: raw.now,
        demoBytes: isIntegerIn(raw.demoBytes, 0, Number.MAX_SAFE_INTEGER) ? raw.demoBytes : 0,
        keepDays: isFiniteIn(raw.keepDays, 0, Number.MAX_SAFE_INTEGER) ? raw.keepDays : 0,
      }
    }
    case 'time':
      return isFiniteIn(raw.c, 0, Number.MAX_SAFE_INTEGER) && isFiniteIn(raw.s, 0, Number.MAX_SAFE_INTEGER)
        ? { t: 'time', c: raw.c, s: raw.s }
        : null
    case 'person': {
      const person = parsePerson(raw.person)
      return person && { t: 'person', person }
    }
    case 'left':
      return isId(raw.id) ? { t: 'left', id: raw.id } : null
    case 'room': {
      const room = parseRoom(raw.room)
      return room && { t: 'room', room }
    }
    case 'poses':
      return { t: 'poses', poses: parsePoses(raw.poses) }
    case 'draft': {
      const draft = parseDraft(raw.draft)
      return draft && isId(raw.by) ? { t: 'draft', by: raw.by, draft } : null
    }
    case 'draftEnd':
      return isId(raw.by) && isId(raw.id) ? { t: 'draftEnd', by: raw.by, id: raw.id } : null
    case 'ping': {
      const position = parsePoint(raw.position)
      return position && isId(raw.by) && isMap(raw.map) ? { t: 'ping', by: raw.by, position, map: raw.map } : null
    }
    case 'op': {
      const op = parseAcceptedOp(raw.op)
      if (op === undefined || !isId(raw.by)) return null
      const n = isIntegerIn(raw.n, 1, Number.MAX_SAFE_INTEGER) ? { n: raw.n } : {}
      return { t: 'op', by: raw.by, op, ...n }
    }
    case 'source': {
      const source = parseSource(raw.source)
      if (!source || !isId(raw.by)) return null
      if (!isIntegerIn(raw.sourceRev, 0, Number.MAX_SAFE_INTEGER)) return null
      const upload = isToken(raw.upload) ? { upload: raw.upload } : {}
      return { t: 'source', source, sourceRev: raw.sourceRev, by: raw.by, ...upload }
    }
    case 'playback': {
      const playback = parsePlayback(raw.playback)
      return playback && isId(raw.by) ? { t: 'playback', playback, by: raw.by } : null
    }
    case 'gather':
      return isId(raw.by) ? { t: 'gather', by: raw.by } : null
    case 'bye': {
      const reason = BYE_REASONS.find(name => name === raw.reason)
      return reason ? { t: 'bye', reason } : null
    }
    default:
      return null
  }
}

/** The path of a session's demo file, under the server's base URL. */
export const demoFilePath = (sessionId: string, fileId: string) => `/sessions/${sessionId}/demos/${fileId}`
