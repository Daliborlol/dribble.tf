import * as THREE from 'three'

import type { Point } from '@live/shared/board'

import { boardMap } from '../pick'
import { LabelBatch } from '../render/labels'
import type { Vec3 } from '../stroke/query'

//
// ─── WHAT THE TOOLS SHOW ON THE MAP ─────────────────────────────────────────────
//
// The ring where the ink will land, the handles of the selected drawing and a text on its way. Not
// part of the board: only this screen shows them. In Source units, in a group at the corner of the
// scene, as the drawings are.
//

/** Above stickers and texts. */
const ORDER = 40
const RING_PX = 9
const HANDLE_PX = 13
const CLOCK_PX = 15
const LIFT = 2

export type Ring = {
  point: Vec3
  normal: Vec3
  color: string
  /** Hollow without: one cannot draw here. */
  canDraw: boolean
  /** Half the width of the ink that comes, in units. */
  half: number
  /** What a click would ring or trace: the ring goes around it. */
  radius?: number
  isPinning: boolean
}

const paint = (size: number, draw: (context: CanvasRenderingContext2D) => void) => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  if (context) draw(context)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

const paintHandle = (context: CanvasRenderingContext2D) => {
  context.beginPath()
  context.arc(32, 32, 24, 0, Math.PI * 2)
  context.fillStyle = '#ffffff'
  context.fill()
  context.lineWidth = 7
  context.strokeStyle = '#1b1f27'
  context.stroke()
}

const paintClock = (context: CanvasRenderingContext2D) => {
  paintHandle(context)
  context.lineCap = 'round'
  context.lineWidth = 6
  context.beginPath()
  context.moveTo(32, 18)
  context.lineTo(32, 33)
  context.lineTo(42, 39)
  context.stroke()
}

const flat = (color: string, opacity: number) =>
  new THREE.MeshBasicMaterial({
    color,
    opacity,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  })

const UP = new THREE.Vector3(0, 0, 1)
const _normal = new THREE.Vector3()

export class ToolMarks {
  readonly group = new THREE.Group()
  private readonly ring = new THREE.Group()
  private readonly rim: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  private readonly shade: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  private readonly dot: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>
  private readonly clock: THREE.Sprite
  private readonly handles: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private readonly labels = new LabelBatch(ORDER)
  private shown: Ring | null = null
  private hasText = false

  constructor() {
    // Rings of radius 1; the shade makes the light one readable on light ground
    this.shade = new THREE.Mesh(new THREE.RingGeometry(0.72, 1.12, 40), flat('#000000', 0.45))
    this.rim = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 40), flat('#ffffff', 0.95))
    this.dot = new THREE.Mesh(new THREE.CircleGeometry(1, 24), flat('#ffffff', 1))
    this.clock = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: paint(64, paintClock), depthTest: false, depthWrite: false, toneMapped: false })
    )
    // To the upper right of the ring, wherever it is seen from
    this.clock.center.set(-0.35, -0.35)
    this.handles = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)),
      new THREE.PointsMaterial({
        map: paint(64, paintHandle),
        size: HANDLE_PX,
        sizeAttenuation: false,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
    )
    this.handles.frustumCulled = false
    this.ring.add(this.shade, this.rim, this.dot)
    this.group.name = 'board-tools'
    this.group.add(this.ring, this.clock, this.handles, this.labels.group)
    ;[this.shade, this.rim, this.dot, this.clock, this.handles].forEach((mark, i) => {
      mark.renderOrder = ORDER + i
      mark.raycast = () => {}
    })
    this.ring.visible = this.clock.visible = this.handles.visible = false
  }

  /** Once a frame: the marks are the same size on the screen from anywhere. */
  update(corner: Vec3, { width, height }: { width: number; height: number }, pixelRatio: number) {
    this.group.position.set(-corner.x, -corner.y, -corner.z)
    this.labels.setViewport(width, height, pixelRatio)
    const { shown } = this
    if (!shown) return
    const pixel = boardMap.unitsPerPixel(shown.point)
    const inner = Math.max(shown.half, 2.5 * pixel)
    const radius = shown.radius ?? Math.max(RING_PX * pixel, inner + 4 * pixel)
    this.rim.scale.setScalar(radius)
    this.shade.scale.setScalar(radius)
    this.dot.scale.setScalar(inner)
    this.clock.scale.setScalar(CLOCK_PX * pixel)
  }

  setRing(ring: Ring | null) {
    this.shown = ring
    this.ring.visible = ring !== null
    this.clock.visible = ring?.isPinning === true
    if (!ring) return
    const { point, normal, color, canDraw } = ring
    _normal.set(normal.x, normal.y, normal.z)
    this.ring.quaternion.setFromUnitVectors(UP, _normal)
    this.ring.position.set(point.x + normal.x * LIFT, point.y + normal.y * LIFT, point.z + normal.z * LIFT)
    this.clock.position.copy(this.ring.position)
    this.dot.visible = canDraw
    this.dot.material.color.set(color)
    this.rim.material.opacity = canDraw ? 0.95 : 0.5
  }

  setHandles(points: Vec3[]) {
    this.handles.visible = points.length > 0
    if (points.length === 0) return
    const position = this.handles.geometry.getAttribute('position')
    points.forEach(({ x, y, z }, i) => position.setXYZ(i, x, y, z))
    position.needsUpdate = true
    this.handles.geometry.setDrawRange(0, points.length)
  }

  /** The text that is being moved. */
  setText(text: { text: string; color: string; position: Point } | null) {
    if (!text && !this.hasText) return
    this.hasText = text !== null
    this.labels.begin()
    if (text) {
      const [x, y, z] = text.position
      this.labels.push({ kind: 'note', text: text.text, color: text.color, isSelected: true }, { x, y, z })
    }
    this.labels.end()
  }

  /** For tests: what is shown now. */
  describe() {
    return { ring: this.shown, handles: this.handles.visible ? this.handles.geometry.drawRange.count : 0 }
  }

  dispose() {
    for (const { geometry, material } of [this.shade, this.rim, this.dot, this.handles]) {
      geometry.dispose()
      material.dispose()
    }
    this.handles.material.map?.dispose()
    this.clock.material.map?.dispose()
    this.clock.material.dispose()
    this.labels.dispose()
  }
}
