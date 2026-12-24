import {
  SavedSetup,
  SavedSetupCamera,
  SETUP_STORAGE_VERSION,
  SetupDrawing,
  StickerAnnotation,
  StickerDefinition,
  StickerSymbol,
  StickerTeam,
} from '@constants/types'
import { getStickerColor, STICKER_CLASS_IDS } from '@constants/stickers'
import {
  BOARD_LIMITS,
  isRecord,
  parseElement,
  SOLO_AUTHOR,
  type BoardElement,
  type ElementBase,
  type Point,
} from '@live/shared/board'
import { decodeDrawings, encodeDrawings, type DrawingWire } from './drawingCodec'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'

const SETUP_HASH_PARAM = 's'

// A link is opened without a click, and a few KB of it can expand to hundreds of thousands of stickers or to a name of
// millions of characters. A setup of 1000 stickers is a token of 16 KB and 35 KB of JSON.
const MAX_SHARED_STICKERS = 1000
const MAX_SHARED_TOKEN = 64 * 1024
const MAX_SHARED_JSON = 256 * 1024
const MAX_SHARED_NAME = 100

type CameraWire =
  | ['r', [number, number, number], [number, number, number]]
  | ['s', [number, number, number], [number, number, number, number]]

type StickerWire =
  | ['c', number, 'r' | 'b', [number, number, number]]
  | ['s', string, [number, number, number]]

type SharedSetupPayload = {
  v: typeof SETUP_STORAGE_VERSION
  n: string
  m: string
  c: CameraWire
  s: StickerWire[]
  o?: [number, number, number]
  d?: DrawingWire[]
}

type SupportedStickerSymbol = typeof StickerSymbol[keyof typeof StickerSymbol]

const TEAM_TO_CODE: Record<StickerTeam, 'r' | 'b'> = {
  red: 'r',
  blue: 'b',
}

const CODE_TO_TEAM: Record<'r' | 'b', StickerTeam> = {
  r: 'red',
  b: 'blue',
}

const SYMBOL_TO_CODE: Record<string, string> = {
  [StickerSymbol.A]: 'a',
  [StickerSymbol.B]: 'b',
  [StickerSymbol.C]: 'c',
  [StickerSymbol.GREEN_TICK]: 'g',
  [StickerSymbol.RED_X]: 'x',
}

// A Map: in a plain object 'constructor' and the like would be found too
const CODE_TO_SYMBOL = new Map<unknown, SupportedStickerSymbol>([
  ['a', StickerSymbol.A],
  ['b', StickerSymbol.B],
  ['c', StickerSymbol.C],
  ['g', StickerSymbol.GREEN_TICK],
  ['x', StickerSymbol.RED_X],
])

export function createSetupId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return `setup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function cloneSetupCamera(camera: SavedSetupCamera): SavedSetupCamera {
  if (camera.mode === 'rts') {
    return {
      mode: 'rts',
      position: [...camera.position] as [number, number, number],
      target: [...camera.target] as [number, number, number],
    }
  }

  return {
    mode: 'spectator',
    position: [...camera.position] as [number, number, number],
    quaternion: [...camera.quaternion] as [number, number, number, number],
  }
}

type Vector = { x: number; y: number; z: number }

/** The camera of a setup in a scene whose origin is `sceneOrigin`. */
export function getSetupCamera(setup: SavedSetup, sceneOrigin: Vector): SavedSetupCamera {
  const camera = cloneSetupCamera(setup.camera)
  if (!setup.origin) return camera

  const [x, y, z] = setup.origin
  const offset = [x - sceneOrigin.x, y - sceneOrigin.y, z - sceneOrigin.z]
  const move = (point: Point) => point.map((value, axis) => value + offset[axis]) as Point

  camera.position = move(camera.position)
  if (camera.mode === 'rts') camera.target = move(camera.target)
  return camera
}

/**
 * What a setup puts on the board. `createBase` gives each its id, author and map. The stickers of a setup without an
 * origin are relative to that of the empty map, which is on screen then: `sceneOrigin`.
 */
export function getSetupElements(
  setup: SavedSetup,
  sceneOrigin: Vector,
  createBase: () => Pick<ElementBase, 'id' | 'by' | 'map'>
): BoardElement[] {
  const [x, y, z] = setup.origin ?? [sceneOrigin.x, sceneOrigin.y, sceneOrigin.z]
  const stickers = setup.stickers.map(({ position, ...sticker }): BoardElement => {
    return {
      ...createBase(),
      kind: 'sticker',
      color: getStickerColor(sticker),
      position: [position[0] + x, position[1] + y, position[2] + z],
      sticker: toStickerDefinition(sticker),
    }
  })
  const drawings = (setup.drawings ?? []).map(drawing => ({ ...drawing, ...createBase() }))
  return [...stickers, ...drawings]
}

/** The other way round: elements of the board as a setup keeps them, without their moments and who drew them. */
export function getSetupFromBoard(
  elements: BoardElement[],
  sceneOrigin: Vector
): Pick<SavedSetup, 'stickers' | 'drawings'> {
  const { x, y, z } = sceneOrigin
  const stickers: StickerAnnotation[] = []
  const drawings: SetupDrawing[] = []
  for (const element of elements) {
    if (element.kind === 'sticker') {
      const [px, py, pz] = element.position
      const sticker = normalizeSticker(element.sticker)
      if (sticker) stickers.push({ ...sticker, id: element.id, position: [px - x, py - y, pz - z] })
    } else {
      const { moment: _, ...drawing } = element
      drawings.push({ ...drawing, by: SOLO_AUTHOR })
    }
  }
  return { stickers, drawings: drawings.length > 0 ? drawings : undefined }
}

const toStickerDefinition = (sticker: StickerDefinition): StickerDefinition =>
  sticker.kind === 'class'
    ? { kind: 'class', classId: sticker.classId, team: sticker.team }
    : { kind: 'symbol', symbol: sticker.symbol }

//
// ─── CHANGES TO A LIST OF SETUPS ────────────────────────────────────────────────
//

export const upsertSetup = (setups: SavedSetup[], setup: SavedSetup): SavedSetup[] => [
  setup,
  ...setups.filter(({ id }) => id !== setup.id),
]

export const renameSetup = (
  setups: SavedSetup[],
  { id, name, updatedAt }: Pick<SavedSetup, 'id' | 'name' | 'updatedAt'>
): SavedSetup[] => setups.map(setup => (setup.id === id ? { ...setup, name, updatedAt } : setup))

export const removeSetup = (setups: SavedSetup[], id: string): SavedSetup[] =>
  setups.filter(setup => setup.id !== id)

export function parseSetupHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const token = params.get(SETUP_HASH_PARAM)
  return token && token.length > 0 ? token : null
}

/** The link to a setup. Its drawings are left out when the link would be too long to be opened again. */
export function buildSetupShareUrl(setup: SavedSetup): { url: string; hasAllDrawings: boolean } {
  const hasDrawings = !!setup.drawings?.length
  const fullToken = hasDrawings ? serializeSetupToShareToken(setup) : null
  const token = fullToken ?? serializeSetupToShareToken({ ...setup, drawings: undefined })!
  const url = new URL(window.location.origin + window.location.pathname)
  url.hash = `${SETUP_HASH_PARAM}=${token}`
  return { url: url.toString(), hasAllDrawings: !hasDrawings || fullToken !== null }
}

/** Null when the drawings make it larger than a link may be. */
export function serializeSetupToShareToken(setup: SavedSetup): string | null {
  const payload: SharedSetupPayload = {
    v: SETUP_STORAGE_VERSION,
    n: setup.name,
    m: setup.map,
    c: encodeCamera(setup.camera),
    s: setup.stickers.map(encodeSticker),
    ...(setup.origin ? { o: roundTuple(setup.origin, 1, 3) as [number, number, number] } : {}),
    ...(setup.drawings?.length ? { d: encodeDrawings(setup.drawings) } : {}),
  }

  const json = JSON.stringify(payload)
  if (payload.d && json.length > MAX_SHARED_JSON) return null
  const token = compressToEncodedURIComponent(json)
  return payload.d && token.length > MAX_SHARED_TOKEN ? null : token
}

export function deserializeSetupFromShareToken(token: string): SavedSetup | null {
  try {
    if (token.length > MAX_SHARED_TOKEN) return null
    const json = decompressFromEncodedURIComponent(token)
    if (!json || json.length > MAX_SHARED_JSON) return null

    const payload = JSON.parse(json) as SharedSetupPayload

    if (payload?.v !== SETUP_STORAGE_VERSION) {
      return null
    }

    if (!isNonEmptyString(payload.n) || !isNonEmptyString(payload.m) || !Array.isArray(payload.s)) {
      return null
    }
    if (payload.m.length > MAX_SHARED_NAME) return null

    const camera = decodeCamera(payload.c)
    if (!camera) return null

    const stickers = payload.s
      .slice(0, MAX_SHARED_STICKERS)
      .map(decodeSticker)
      .filter((sticker): sticker is StickerAnnotation => sticker !== null)

    const drawings = parseDrawings(decodeDrawings(payload.d))
    const timestamp = Date.now()

    return {
      id: createSetupId(),
      version: SETUP_STORAGE_VERSION,
      name: payload.n.trim().slice(0, MAX_SHARED_NAME),
      map: payload.m,
      ...(isNumberTuple(payload.o, 3) ? { origin: payload.o as [number, number, number] } : {}),
      camera,
      stickers,
      ...(drawings.length > 0 ? { drawings } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    }
  } catch (error) {
    console.warn('Failed to decode shared setup from URL hash.', error)
    return null
  }
}

export function normalizeStoredSetups(rawValue: unknown): SavedSetup[] {
  if (!Array.isArray(rawValue)) {
    return []
  }

  return rawValue
    .map(normalizeStoredSetup)
    .filter((setup): setup is SavedSetup => setup !== null)
}

function normalizeStoredSetup(rawValue: unknown): SavedSetup | null {
  if (!rawValue || typeof rawValue !== 'object') {
    return null
  }

  const candidate = rawValue as Partial<SavedSetup>
  const camera = normalizeStoredCamera(candidate.camera)

  if (
    candidate.version !== SETUP_STORAGE_VERSION ||
    !isNonEmptyString(candidate.id) ||
    !isNonEmptyString(candidate.name) ||
    !isNonEmptyString(candidate.map) ||
    !camera ||
    !Array.isArray(candidate.stickers) ||
    typeof candidate.createdAt !== 'number' ||
    typeof candidate.updatedAt !== 'number'
  ) {
    return null
  }

  const stickers = candidate.stickers
    .map(normalizeStoredSticker)
    .filter((sticker): sticker is StickerAnnotation => sticker !== null)

  const drawings = parseDrawings(candidate.drawings)

  return {
    id: candidate.id,
    version: SETUP_STORAGE_VERSION,
    name: candidate.name,
    map: candidate.map,
    ...(isNumberTuple(candidate.origin, 3)
      ? { origin: candidate.origin as [number, number, number] }
      : {}),
    camera,
    stickers,
    ...(drawings.length > 0 ? { drawings } : {}),
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  }
}

function normalizeStoredCamera(rawValue: unknown): SavedSetupCamera | null {
  if (!rawValue || typeof rawValue !== 'object') {
    return null
  }

  const candidate = rawValue as SavedSetupCamera

  if (candidate.mode === 'rts') {
    return isNumberTuple(candidate.position, 3) && isNumberTuple(candidate.target, 3)
      ? {
          mode: 'rts',
          position: [...candidate.position] as [number, number, number],
          target: [...candidate.target] as [number, number, number],
        }
      : null
  }

  if (candidate.mode === 'spectator') {
    return isNumberTuple(candidate.position, 3) && isNumberTuple(candidate.quaternion, 4)
      ? {
          mode: 'spectator',
          position: [...candidate.position] as [number, number, number],
          quaternion: [...candidate.quaternion] as [number, number, number, number],
        }
      : null
  }

  return null
}

function normalizeStoredSticker(rawValue: unknown): StickerAnnotation | null {
  if (!isRecord(rawValue) || !isNumberTuple(rawValue.position, 3)) return null
  const sticker = normalizeSticker(rawValue)
  if (!sticker) return null

  return {
    ...sticker,
    id: isNonEmptyString(rawValue.id) ? rawValue.id : createSetupId(),
    position: [...rawValue.position] as [number, number, number],
  }
}

function normalizeSticker({
  kind,
  classId,
  team,
  symbol,
}: {
  kind?: unknown
  classId?: unknown
  team?: unknown
  symbol?: unknown
}): StickerDefinition | null {
  if (kind === 'class') {
    return isStickerClass(classId) && (team === 'red' || team === 'blue')
      ? { kind, classId, team }
      : null
  }
  if (kind === 'symbol') return isStickerSymbol(symbol) ? { kind, symbol } : null
  return null
}

/** Drawings from a link or the storage, one by one through the check of everything that gets on the board. */
function parseDrawings(rawValue: unknown): SetupDrawing[] {
  if (!Array.isArray(rawValue)) return []
  return rawValue
    .slice(0, BOARD_LIMITS.elements)
    .map(parseElement)
    .filter((element): element is SetupDrawing => element !== null && element.kind !== 'sticker')
}

function encodeCamera(camera: SavedSetupCamera): CameraWire {
  if (camera.mode === 'rts') {
    return [
      'r',
      // Seen from almost straight above, the few units between these two hold the heading
      roundTuple(camera.position, 2, 3) as [number, number, number],
      roundTuple(camera.target, 2, 3) as [number, number, number],
    ]
  }

  return [
    's',
    roundTuple(camera.position, 1, 3) as [number, number, number],
    roundTuple(camera.quaternion, 4, 4) as [number, number, number, number],
  ]
}

function decodeCamera(rawValue: unknown): SavedSetupCamera | null {
  if (!Array.isArray(rawValue) || rawValue.length !== 3) {
    return null
  }

  const [mode, position, extra] = rawValue

  if (mode === 'r' && isNumberTuple(position, 3) && isNumberTuple(extra, 3)) {
    return {
      mode: 'rts',
      position: [...position] as [number, number, number],
      target: [...extra] as [number, number, number],
    }
  }

  if (mode === 's' && isNumberTuple(position, 3) && isNumberTuple(extra, 4)) {
    return {
      mode: 'spectator',
      position: [...position] as [number, number, number],
      quaternion: [...extra] as [number, number, number, number],
    }
  }

  return null
}

function encodeSticker(sticker: StickerAnnotation): StickerWire {
  if (sticker.kind === 'class') {
    return [
      'c',
      sticker.classId,
      TEAM_TO_CODE[sticker.team],
      roundTuple(sticker.position, 1, 3) as [number, number, number],
    ]
  }

  return [
    's',
    SYMBOL_TO_CODE[sticker.symbol] ?? sticker.symbol,
    roundTuple(sticker.position, 1, 3) as [number, number, number],
  ]
}

function decodeSticker(rawValue: unknown): StickerAnnotation | null {
  if (!Array.isArray(rawValue)) return null

  if (rawValue[0] === 'c' && (rawValue[2] === 'r' || rawValue[2] === 'b')) {
    const [, classId, team, position] = rawValue
    return normalizeStoredSticker({ kind: 'class', classId, team: CODE_TO_TEAM[team as 'r' | 'b'], position })
  }
  if (rawValue[0] === 's') {
    const [, code, position] = rawValue
    return normalizeStoredSticker({ kind: 'symbol', symbol: CODE_TO_SYMBOL.get(code), position })
  }
  return null
}

function roundTuple(values: number[], decimals: number, size: number): number[] {
  return values.slice(0, size).map(value => roundNumber(value, decimals))
}

function roundNumber(value: number, decimals: number): number {
  const multiplier = 10 ** decimals
  return Math.round(value * multiplier) / multiplier
}

function isNumberTuple(value: unknown, size: number): value is number[] {
  // Not Infinity, which is what JSON.parse makes of 1e999
  return Array.isArray(value) && value.length === size && value.every(Number.isFinite)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isStickerSymbol(value: unknown): value is SupportedStickerSymbol {
  return Object.values(StickerSymbol).includes(value as SupportedStickerSymbol)
}

function isStickerClass(value: unknown): value is number {
  return STICKER_CLASS_IDS.includes(value as number)
}
