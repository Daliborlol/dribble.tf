import * as THREE from 'three'

//
// ─── VERTICES OF THE INK ────────────────────────────────────────────────────────
//
// Two vertices for every point of a stroke, both on its middle line. The shader (inkMaterial.ts)
// moves them apart, because how wide a stroke is depends on how far away it is and at what angle it
// is seen.
//

/** What a vertex is for. The shader has the same numbers. */
export const ROLE = {
  body: 0,
  startCap: 1,
  endCap: 2,
  headFront: 3,
  headBack: 4,
  crossTop: 5,
  crossBottom: 6,
  fill: 7,
} as const
type Role = (typeof ROLE)[keyof typeof ROLE]

/** The attributes: numbers per vertex, and how they are stored. */
const LAYOUT = {
  /** The middle line, Source units. */
  position: { size: 3, type: Float32Array, isNormalized: false },
  /** The direction of the stroke, and the role / 8. */
  aDirection: { size: 4, type: Int16Array, isNormalized: true },
  /** The normal of the surface it lies on, zero in the air, and which edge this is: -1 or 1. */
  aSurface: { size: 4, type: Int16Array, isNormalized: true },
  /** Half its width, negative for a dashed one; how far along it this is; its whole length if it has a head, else 0. */
  aLine: { size: 3, type: Float32Array, isNormalized: false },
  /** sRGB and opacity. */
  aColor: { size: 4, type: Uint8Array, isNormalized: true },
} as const

type AttributeName = keyof typeof LAYOUT
const NAMES = Object.keys(LAYOUT) as AttributeName[]
type InkArray = Float32Array | Int16Array | Uint8Array
type InkArrays = Record<AttributeName, InkArray>

const INT16 = 32767

/** The shader leaves out what is at 0, so a stroke that fades along its way must not get there. */
const opacityByte = (value: number) => Math.max(1, Math.round(value))

const createArrays = (vertices: number) =>
  Object.fromEntries(NAMES.map(name => [name, new LAYOUT[name].type(vertices * LAYOUT[name].size)])) as InkArrays

export type Ink = {
  /** Half the width, in units. */
  half: number
  isDashed: boolean
  /** The length up to the tip of the arrow, or 0 for a stroke without a head. */
  length: number
  r: number
  g: number
  b: number
}

/** Vertices put together on the CPU, to be copied into a page. One is used over and over. */
export class InkBuffer {
  arrays: InkArrays
  indexes: Uint32Array
  vertexCount = 0
  indexCount = 0
  private capacity: number

  constructor(capacity = 1024) {
    this.capacity = capacity
    this.arrays = createArrays(capacity)
    this.indexes = new Uint32Array(capacity * 3)
  }

  clear() {
    this.vertexCount = 0
    this.indexCount = 0
  }

  vertex(
    ink: Ink,
    { x, y, z }: THREE.Vector3Like,
    direction: THREE.Vector3Like,
    normal: THREE.Vector3Like,
    role: Role,
    edge: number,
    along: number,
    opacity: number
  ): number {
    if (this.vertexCount === this.capacity) this.grow()
    const i = this.vertexCount++
    const { position, aDirection, aSurface, aLine, aColor } = this.arrays
    position[i * 3] = x
    position[i * 3 + 1] = y
    position[i * 3 + 2] = z
    aDirection[i * 4] = direction.x * INT16
    aDirection[i * 4 + 1] = direction.y * INT16
    aDirection[i * 4 + 2] = direction.z * INT16
    aDirection[i * 4 + 3] = (role / 8) * INT16
    aSurface[i * 4] = normal.x * INT16
    aSurface[i * 4 + 1] = normal.y * INT16
    aSurface[i * 4 + 2] = normal.z * INT16
    aSurface[i * 4 + 3] = edge * INT16
    aLine[i * 3] = ink.isDashed ? -ink.half : ink.half
    aLine[i * 3 + 1] = along
    aLine[i * 3 + 2] = ink.length
    aColor[i * 4] = ink.r
    aColor[i * 4 + 1] = ink.g
    aColor[i * 4 + 2] = ink.b
    aColor[i * 4 + 3] = opacityByte(opacity * 255)
    return i
  }

  triangle(a: number, b: number, c: number) {
    if (this.indexCount + 3 > this.indexes.length) {
      const indexes = new Uint32Array(this.indexes.length * 2)
      indexes.set(this.indexes)
      this.indexes = indexes
    }
    this.indexes[this.indexCount++] = a
    this.indexes[this.indexCount++] = b
    this.indexes[this.indexCount++] = c
  }

  private grow() {
    this.capacity *= 2
    const arrays = createArrays(this.capacity)
    for (const name of NAMES) arrays[name].set(this.arrays[name])
    this.arrays = arrays
  }
}

/** Where a stroke is in a page. */
type Slot = {
  vertexStart: number
  vertexCount: number
  indexStart: number
  indexCount: number
  /** The opacity of every vertex as it was drawn, only for strokes that change it. */
  opacity: number
  ownOpacity?: Uint8Array
}

/** Marks a range for the next upload, together with what has not been uploaded yet. */
const touch = (attribute: THREE.BufferAttribute, start: number, count: number) => {
  if (count === 0) return
  const pending = attribute.updateRanges[0]
  if (pending) {
    const end = Math.max(pending.start + pending.count, start + count)
    pending.start = Math.min(pending.start, start)
    pending.count = end - pending.start
  } else {
    attribute.addUpdateRange(start, count)
  }
  attribute.needsUpdate = true
}

/** Many strokes in one geometry. A single one can be added or taken out without touching the others. */
export class InkPage {
  readonly geometry = new THREE.BufferGeometry()
  readonly capacity: number
  private arrays: InkArrays
  private indexes: Uint32Array
  private slots = new Map<string, Slot>()
  private vertexEnd = 0
  private indexEnd = 0
  /** Vertices of strokes that were taken out from between others. */
  private deadVertices = 0

  constructor(capacity: number) {
    this.capacity = capacity
    this.arrays = createArrays(capacity)
    this.indexes = new Uint32Array(capacity * 3)
    for (const name of NAMES) {
      const { size, isNormalized } = LAYOUT[name]
      const attribute = new THREE.BufferAttribute(this.arrays[name], size, isNormalized)
      this.geometry.setAttribute(name, attribute.setUsage(THREE.DynamicDrawUsage))
    }
    this.geometry.setIndex(new THREE.BufferAttribute(this.indexes, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setDrawRange(0, 0)
    // three works out the middle of a mesh to sort it, from every vertex there is room for
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
  }

  get isEmpty() {
    return this.slots.size === 0
  }

  /** False when there is no room. */
  add(id: string, ink: InkBuffer): boolean {
    const fits = () =>
      this.vertexEnd + ink.vertexCount <= this.capacity && this.indexEnd + ink.indexCount <= this.indexes.length
    if (!fits()) {
      if (this.vertexEnd - this.deadVertices + ink.vertexCount > this.capacity) return false
      this.compact()
      if (!fits()) return false
    }

    const slot: Slot = {
      vertexStart: this.vertexEnd,
      vertexCount: ink.vertexCount,
      indexStart: this.indexEnd,
      indexCount: ink.indexCount,
      opacity: 1,
    }
    this.write(slot, ink)
    this.vertexEnd += ink.vertexCount
    this.indexEnd += ink.indexCount
    this.slots.set(id, slot)
    this.geometry.setDrawRange(0, this.indexEnd)
    return true
  }

  /** Puts new ink in the place of a stroke's old one. False when it does not fit exactly. */
  replace(id: string, ink: InkBuffer): boolean {
    const slot = this.slots.get(id)
    if (!slot || slot.vertexCount !== ink.vertexCount || slot.indexCount !== ink.indexCount) return false
    slot.opacity = 1
    slot.ownOpacity = undefined
    this.write(slot, ink)
    return true
  }

  remove(id: string) {
    const slot = this.slots.get(id)
    if (!slot) return
    this.slots.delete(id)
    if (this.slots.size === 0) {
      this.vertexEnd = 0
      this.indexEnd = 0
      this.deadVertices = 0
      this.geometry.setDrawRange(0, 0)
      return
    }
    if (slot.vertexStart + slot.vertexCount === this.vertexEnd) {
      this.vertexEnd = slot.vertexStart
      this.indexEnd = slot.indexStart
      this.geometry.setDrawRange(0, this.indexEnd)
      return
    }
    // Triangles with three equal corners are not drawn. The room is used again after compact().
    this.indexes.fill(slot.vertexStart, slot.indexStart, slot.indexStart + slot.indexCount)
    touch(this.geometry.index!, slot.indexStart, slot.indexCount)
    this.deadVertices += slot.vertexCount
  }

  setOpacity(id: string, opacity: number) {
    const slot = this.slots.get(id)
    if (!slot || slot.opacity === opacity) return
    slot.opacity = opacity
    const colors = this.arrays.aColor
    const { vertexStart, vertexCount } = slot
    slot.ownOpacity ??= Uint8Array.from({ length: vertexCount }, (_, i) => colors[(vertexStart + i) * 4 + 3])
    for (let i = 0; i < vertexCount; i++) {
      colors[(vertexStart + i) * 4 + 3] = opacity === 0 ? 0 : opacityByte(slot.ownOpacity[i] * opacity)
    }
    touch(this.geometry.getAttribute('aColor') as THREE.BufferAttribute, vertexStart * 4, vertexCount * 4)
  }

  dispose() {
    this.geometry.dispose()
  }

  private write({ vertexStart, vertexCount, indexStart, indexCount }: Slot, ink: InkBuffer) {
    for (const name of NAMES) {
      const { size } = LAYOUT[name]
      this.arrays[name].set(ink.arrays[name].subarray(0, vertexCount * size), vertexStart * size)
      touch(this.geometry.getAttribute(name) as THREE.BufferAttribute, vertexStart * size, vertexCount * size)
    }
    for (let i = 0; i < indexCount; i++) this.indexes[indexStart + i] = ink.indexes[i] + vertexStart
    touch(this.geometry.index!, indexStart, indexCount)
  }

  /** Closes the gaps that removed strokes have left. */
  private compact() {
    let vertexEnd = 0
    let indexEnd = 0
    for (const slot of this.slots.values()) {
      const shift = slot.vertexStart - vertexEnd
      for (const name of NAMES) {
        const { size } = LAYOUT[name]
        this.arrays[name].copyWithin(
          vertexEnd * size,
          slot.vertexStart * size,
          (slot.vertexStart + slot.vertexCount) * size
        )
      }
      for (let i = 0; i < slot.indexCount; i++) this.indexes[indexEnd + i] = this.indexes[slot.indexStart + i] - shift
      slot.vertexStart = vertexEnd
      slot.indexStart = indexEnd
      vertexEnd += slot.vertexCount
      indexEnd += slot.indexCount
    }
    this.vertexEnd = vertexEnd
    this.indexEnd = indexEnd
    this.deadVertices = 0
    for (const name of NAMES) {
      touch(this.geometry.getAttribute(name) as THREE.BufferAttribute, 0, vertexEnd * LAYOUT[name].size)
    }
    touch(this.geometry.index!, 0, indexEnd)
    this.geometry.setDrawRange(0, indexEnd)
  }
}
