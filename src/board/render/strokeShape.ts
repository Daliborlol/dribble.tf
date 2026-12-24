import * as THREE from 'three'

import { unpackNormal } from '@live/shared/board'
import type { StrokeShape, StrokeWidth } from '@live/shared/board'

import { ROLE, type Ink, type InkBuffer } from './inkBuffer'

//
// ─── FROM POINTS TO RIBBONS ─────────────────────────────────────────────────────
//

/** Widths of the ink in units, by StrokeWidth. */
const WIDTHS = [6, 10, 18] as const
/** An arrow points where its last units went, so that a hook at the release does not turn it. */
const HEAD_DIRECTION_LENGTH = 48
/** The start of an arrow is this much of its width. */
const TAIL_SHARE = 0.5
/** Bends sharper than this get a round corner, in radians. */
const ROUND_FROM = 0.45
const ROUND_STEP = 0.4
/** Points closer than this are one. */
const SAME_POINT = 0.05

export type StrokeLook = {
  /** Half the width in units. */
  half: number
  color: string
  opacity?: number
  /** The opacity at the end of the stroke, when it is not the one at the start. */
  endOpacity?: number
  /** Starts thinner than it ends. */
  isTapered?: boolean
  hasHead?: boolean
  /**
   * A sightline: dashed after its first break, where the map is in the way, with a cross there. The cross that comes
   * with its points is left out for one that faces the viewer and can be seen from afar.
   */
  isSightline?: boolean
}

export type StrokePoints = {
  points: ArrayLike<number>
  /** Packed, one per point. Without them the stroke turns to the viewer. */
  normals?: ArrayLike<number>
  breaks?: ArrayLike<number>
}

export const strokeLook = (shape: StrokeShape, width: StrokeWidth, color: string): StrokeLook => {
  const hasHead = shape === 'arrow' || shape === 'arc'
  return { half: WIDTHS[width] / 2, color, isTapered: hasHead, hasHead, isSightline: shape === 'line' }
}

type Vertex = { at: THREE.Vector3; normal: THREE.Vector3; along: number }

const readInk = (color: string) => {
  const rgb = parseInt(color.slice(1), 16)
  return { r: (rgb >> 16) & 255, g: (rgb >> 8) & 255, b: rgb & 255 }
}

const vertexOf = ({ points, normals }: StrokePoints, i: number): Vertex => {
  const at = new THREE.Vector3(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
  const normal = new THREE.Vector3()
  if (normals && i < normals.length) normal.fromArray(unpackNormal(normals[i]))
  return { at, normal, along: 0 }
}

/** The pieces of a stroke without points that lie on top of each other. */
const readPieces = (stroke: StrokePoints, maxPieces: number): { pieces: Vertex[][]; length: number } => {
  const count = Math.floor(stroke.points.length / 3)
  const breaks = new Set(Array.from(stroke.breaks ?? []))
  const pieces: Vertex[][] = []
  let piece: Vertex[] = []
  let length = 0
  for (let i = 0; i < count; i++) {
    const vertex = vertexOf(stroke, i)
    if (i === 0 || breaks.has(i)) {
      if (pieces.length === maxPieces) break
      piece = []
      pieces.push(piece)
    }
    const last = piece[piece.length - 1]
    if (last) {
      const step = last.at.distanceTo(vertex.at)
      if (step < SAME_POINT) continue
      length += step
    }
    vertex.along = length
    piece.push(vertex)
  }
  return { pieces, length }
}

const directionIn = new THREE.Vector3()
const directionOut = new THREE.Vector3()
const direction = new THREE.Vector3()
const sideIn = new THREE.Vector3()
const sideOut = new THREE.Vector3()
const axis = new THREE.Vector3()
const NO_DIRECTION = new THREE.Vector3()

/** How far the ribbon turns at a point. On a surface only the turn within the surface counts, not steps and slopes. */
const bendAt = (normal: THREE.Vector3) => {
  sideIn.crossVectors(directionIn, normal)
  sideOut.crossVectors(directionOut, normal)
  if (sideIn.lengthSq() < 0.1 || sideOut.lengthSq() < 0.1) return directionIn.angleTo(directionOut)
  return sideIn.angleTo(sideOut)
}

/** Adds a stroke to `out`. */
export const addStroke = (out: InkBuffer, stroke: StrokePoints, look: StrokeLook) => {
  const { pieces, length } = readPieces(stroke, look.isSightline ? 2 : Infinity)
  const { half, opacity = 1, endOpacity = opacity } = look
  const ink: Ink = { ...readInk(look.color), half, isDashed: false, length: 0 }

  const head = look.hasHead ? headOf(pieces[pieces.length - 1]) : null
  if (head) ink.length = length

  const opacityAt = (along: number) => opacity + (endOpacity - opacity) * (length > 0 ? along / length : 0)
  const addPair = ({ at, normal, along }: Vertex, towards: THREE.Vector3, role: 0 | 1 | 2) => {
    ink.half = look.isTapered && length > 0 ? half * (TAIL_SHARE + (1 - TAIL_SHARE) * (along / length)) : half
    const left = out.vertex(ink, at, towards, normal, role, -1, along, opacityAt(along))
    out.vertex(ink, at, towards, normal, role, 1, along, opacityAt(along))
    return left
  }

  pieces.forEach((piece, index) => {
    ink.isDashed = !!look.isSightline && index > 0
    addPiece(out, piece, addPair)
  })

  if (look.isSightline && pieces.length > 1) {
    ink.isDashed = false
    ink.half = half
    const { at, along } = pieces[1][0]
    addQuad(out, [ROLE.crossTop, ROLE.crossBottom], (role, edge) =>
      out.vertex(ink, at, NO_DIRECTION, NO_DIRECTION, role, edge, along, opacityAt(along))
    )
  }

  if (head) {
    ink.isDashed = false
    ink.half = half
    addQuad(out, [ROLE.headFront, ROLE.headBack], (role, edge) =>
      out.vertex(ink, head.tip.at, head.direction, head.tip.normal, role, edge, length, opacityAt(length))
    )
  }
}

const addQuad = <Role>(
  out: InkBuffer,
  [first, second]: [Role, Role],
  addVertex: (role: Role, edge: number) => number
) => {
  const corner = addVertex(first, -1)
  addVertex(first, 1)
  addVertex(second, -1)
  addVertex(second, 1)
  out.triangle(corner, corner + 1, corner + 2)
  out.triangle(corner + 1, corner + 3, corner + 2)
}

const addPiece = (
  out: InkBuffer,
  piece: Vertex[],
  addPair: (vertex: Vertex, towards: THREE.Vector3, role: 0 | 1 | 2) => number
) => {
  if (piece.length === 0) return
  let last = -1
  const add = (vertex: Vertex, towards: THREE.Vector3, role: 0 | 1 | 2 = ROLE.body) => {
    const pair = addPair(vertex, towards, role)
    if (last >= 0) {
      out.triangle(last, last + 1, pair)
      out.triangle(last + 1, pair + 1, pair)
    }
    last = pair
  }

  const first = piece[0]
  const final = piece[piece.length - 1]
  if (piece.length === 1) {
    // A dot, round by its two ends
    add(first, NO_DIRECTION, ROLE.startCap)
    add(first, NO_DIRECTION)
    add(first, NO_DIRECTION, ROLE.endCap)
    return
  }

  const isClosed = piece.length > 3 && first.at.distanceTo(final.at) < 1
  for (let i = 0; i < piece.length; i++) {
    const vertex = piece[i]
    const before = piece[i - 1] ?? (isClosed ? piece[piece.length - 2] : null)
    const after = piece[i + 1] ?? (isClosed ? piece[1] : null)
    if (before) directionIn.subVectors(vertex.at, before.at).normalize()
    if (after) directionOut.subVectors(after.at, vertex.at).normalize()

    if (!before) {
      add(vertex, directionOut, ROLE.startCap)
      add(vertex, directionOut)
      continue
    }
    if (!after) {
      add(vertex, directionIn)
      add(vertex, directionIn, ROLE.endCap)
      continue
    }

    if (bendAt(vertex.normal) < ROUND_FROM) {
      add(vertex, direction.addVectors(directionIn, directionOut).normalize())
      continue
    }
    // A fan around the point. Turning back on itself has no axis of its own.
    axis.crossVectors(directionIn, directionOut)
    if (axis.lengthSq() < 1e-4) axis.copy(vertex.normal)
    if (axis.lengthSq() < 1e-4) axis.set(-directionIn.y, directionIn.x, directionIn.z * 0.01)
    if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0)
    axis.normalize()
    const angle = directionIn.angleTo(directionOut)
    const steps = Math.ceil(angle / ROUND_STEP)
    for (let step = 0; step <= steps; step++) {
      add(vertex, direction.copy(directionIn).applyAxisAngle(axis, (angle * step) / steps))
    }
  }
}

/** The tip of an arrow and where it points. Null when it goes nowhere. */
const headOf = (piece: Vertex[] | undefined): { tip: Vertex; direction: THREE.Vector3 } | null => {
  if (!piece || piece.length < 2) return null
  const tip = piece[piece.length - 1]
  let from = piece[0].at
  for (let i = piece.length - 2; i >= 0; i--) {
    const back = tip.along - piece[i].along
    if (back < HEAD_DIRECTION_LENGTH) continue
    const next = piece[i + 1]
    const share = (HEAD_DIRECTION_LENGTH - (tip.along - next.along)) / (next.along - piece[i].along)
    from = next.at.clone().lerp(piece[i].at, share)
    break
  }
  const direction = tip.at.clone().sub(from)
  if (direction.lengthSq() < 0.01) return null
  return { tip, direction: direction.normalize() }
}

const UP = new THREE.Vector3(0, 0, 1)
const corner = new THREE.Vector3()

/** The tinted ground of a circle or an area. */
export const addFill = (
  out: InkBuffer,
  { vertices, triangles }: { vertices: ArrayLike<number>; triangles: ArrayLike<number> },
  color: string
) => {
  const ink: Ink = { ...readInk(color), half: 0, isDashed: false, length: 0 }
  const start = out.vertexCount
  for (let i = 0; i + 2 < vertices.length; i += 3) {
    corner.set(vertices[i], vertices[i + 1], vertices[i + 2])
    out.vertex(ink, corner, NO_DIRECTION, UP, ROLE.fill, 0, 0, 1)
  }
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    out.triangle(start + triangles[i], start + triangles[i + 1], start + triangles[i + 2])
  }
}

/** The ground of a shape that is still being drawn: flat between the points of its outline. */
export const addDraftFill = (out: InkBuffer, points: ArrayLike<number>, color: string) => {
  const outline: THREE.Vector2[] = []
  for (let i = 0; i + 2 < points.length; i += 3) outline.push(new THREE.Vector2(points[i], points[i + 1]))
  const last = outline[outline.length - 1]
  if (last?.distanceTo(outline[0]) < 1) outline.pop()
  if (outline.length < 3) return
  addFill(out, { vertices: points, triangles: THREE.ShapeUtils.triangulateShape(outline, []).flat() }, color)
}
