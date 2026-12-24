import * as THREE from 'three'

//
// ─── WORDS ON THE MAP ───────────────────────────────────────────────────────────
//
// Texts and name tags: each is painted once as a whole into a texture, so that every letter, accent
// and emoji the browser knows comes out right, and shown at the same size on the screen wherever it
// is. All labels of a texture are one draw call.
//

export type LabelLook =
  /** A text on a short stem, which stands on the spot it belongs to. */
  | { kind: 'note'; text: string; color: string; isSelected?: boolean }
  /** A name on a plate in the person's colour. With an eye for someone who watches a player. */
  | { kind: 'tag'; text: string; color: string; hasEye?: boolean }
  /** Points right; the caller turns it. */
  | { kind: 'arrow'; color: string }

export type LabelPlace = {
  /** Scene units under the parent of the batch; or, on the screen, pixels from its middle. */
  x: number
  y: number
  z: number
  isOnScreen?: boolean
  /** Pixels to move it from there, right and up. */
  offset?: [number, number]
  opacity?: number
  /** Radians, counter-clockwise. */
  turn?: number
}

const FONT = '"Source Sans Pro", Arial, "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif'
const NOTE_FONT = `700 14px ${FONT}`
const TAG_FONT = `700 12px ${FONT}`
const NOTE_LINE = 17
const NOTE_WIDTH = 230
const OUTLINE = 3.5
const STEM = 16

/** The side of a texture, in device pixels. */
const ATLAS_SIZE = 1024
/** Textures of one batch; what does not fit into them is not shown. */
const MAX_ATLASES = 12
const FIRST_CAPACITY = 32

/** Where a label is in its texture, in device pixels, and what part of it is on the spot, in CSS pixels. */
type Cell = {
  atlas: Atlas
  x: number
  y: number
  width: number
  height: number
  anchorX: number
  anchorY: number
  usedAt: number
}

type Painting = {
  /** CSS pixels. */
  width: number
  height: number
  /** The spot it belongs to, from the left and from the bottom. */
  anchorX: number
  anchorY: number
  paint: (context: CanvasRenderingContext2D) => void
}

const measuring = document.createElement('canvas').getContext('2d')!

const widthOf = (text: string, font: string) => {
  measuring.font = font
  return measuring.measureText(text).width
}

/** Breaks a text into lines, words that are too long as well. */
const wrap = (text: string, font: string, maxWidth: number): string[] => {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word
    if (widthOf(longer, font) <= maxWidth) {
      line = longer
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const letter of word) {
      if (line && widthOf(line + letter, font) > maxWidth) {
        lines.push(line)
        line = ''
      }
      line += letter
    }
  }
  if (line) lines.push(line)
  return lines
}

const isDark = (color: string) => {
  const rgb = parseInt(color.slice(1), 16)
  return ((rgb >> 16) & 255) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114 < 70
}

const plate = (
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) => {
  context.beginPath()
  context.moveTo(x + radius, y)
  context.arcTo(x + width, y, x + width, y + height, radius)
  context.arcTo(x + width, y + height, x, y + height, radius)
  context.arcTo(x, y + height, x, y, radius)
  context.arcTo(x, y, x + width, y, radius)
  context.closePath()
}

const paintNote = ({ text, color, isSelected }: { text: string; color: string; isSelected?: boolean }): Painting => {
  const lines = wrap(text, NOTE_FONT, NOTE_WIDTH)
  const padding = isSelected ? 7 : OUTLINE
  const textWidth = Math.ceil(Math.max(...lines.map(line => widthOf(line, NOTE_FONT))))
  const width = Math.max(16, textWidth + padding * 2 + 2)
  const textHeight = lines.length * NOTE_LINE
  const height = textHeight + padding * 2 + STEM
  const middle = Math.round(width / 2)
  const foot = height - 5
  const outline = isDark(color) ? 'rgba(255, 255, 255, 0.85)' : 'rgba(0, 0, 0, 0.8)'

  return {
    width,
    height,
    anchorX: middle,
    anchorY: 5,
    paint: context => {
      for (const [style, thickness, radius] of [
        [outline, 4, 4.5],
        [color, 1.5, 2.75],
      ] as const) {
        context.strokeStyle = style
        context.fillStyle = style
        context.lineWidth = thickness
        context.beginPath()
        context.moveTo(middle, height - STEM)
        context.lineTo(middle, foot)
        context.stroke()
        context.beginPath()
        context.arc(middle, foot, radius, 0, Math.PI * 2)
        context.fill()
      }
      if (isSelected) {
        plate(context, 1.5, 1.5, width - 3, textHeight + padding * 2 - 3, 5)
        context.fillStyle = 'rgba(0, 0, 0, 0.55)'
        context.fill()
        context.strokeStyle = '#ffffff'
        context.lineWidth = 2
        context.stroke()
      }
      context.font = NOTE_FONT
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.lineJoin = 'round'
      context.strokeStyle = outline
      context.lineWidth = OUTLINE
      context.fillStyle = color
      lines.forEach((line, i) => {
        const y = padding + (i + 0.5) * NOTE_LINE
        context.strokeText(line, width / 2, y)
        context.fillText(line, width / 2, y)
      })
    },
  }
}

const paintTag = ({ text, color, hasEye }: { text: string; color: string; hasEye?: boolean }): Painting => {
  const eye = hasEye ? 17 : 0
  const width = Math.ceil(widthOf(text, TAG_FONT)) + 12 + eye
  const height = 19
  const ink = isDark(color) ? '#ffffff' : '#10131a'
  return {
    width: width + 2,
    height: height + 2,
    anchorX: (width + 2) / 2,
    anchorY: (height + 2) / 2,
    paint: context => {
      plate(context, 1, 1, width, height, 5)
      context.fillStyle = color
      context.fill()
      context.strokeStyle = 'rgba(0, 0, 0, 0.55)'
      context.lineWidth = 1
      context.stroke()
      context.fillStyle = ink
      if (hasEye) {
        const [x, y] = [13, 1 + height / 2]
        context.strokeStyle = ink
        context.lineWidth = 1.4
        context.beginPath()
        context.moveTo(x - 6, y)
        context.quadraticCurveTo(x, y - 8, x + 6, y)
        context.quadraticCurveTo(x, y + 8, x - 6, y)
        context.closePath()
        context.stroke()
        context.beginPath()
        context.arc(x, y, 1.9, 0, Math.PI * 2)
        context.fill()
      }
      context.font = TAG_FONT
      context.textBaseline = 'middle'
      context.fillText(text, 7 + eye, 1 + height / 2 + 0.5)
    },
  }
}

const paintArrow = ({ color }: { color: string }): Painting => ({
  width: 26,
  height: 26,
  anchorX: 13,
  anchorY: 13,
  paint: context => {
    context.beginPath()
    context.moveTo(22, 13)
    context.lineTo(5, 4)
    context.lineTo(9, 13)
    context.lineTo(5, 22)
    context.closePath()
    context.lineJoin = 'round'
    context.strokeStyle = 'rgba(0, 0, 0, 0.7)'
    context.lineWidth = 3
    context.stroke()
    context.fillStyle = color
    context.fill()
  },
})

const paintingOf = (look: LabelLook): Painting =>
  look.kind === 'note' ? paintNote(look) : look.kind === 'tag' ? paintTag(look) : paintArrow(look)

const VERTEX = /* glsl */ `
  attribute vec4 iAnchor;
  attribute vec4 iBox;
  attribute vec4 iCell;
  attribute vec2 iStyle;
  uniform vec2 uViewport;
  uniform float uPixelRatio;
  varying vec2 vUv;
  varying float vOpacity;

  void main() {
    vUv = iCell.xy + vec2(uv.x, 1.0 - uv.y) * iCell.zw;
    vOpacity = iStyle.x;

    vec2 middle = iAnchor.xy;
    if (iAnchor.w > 0.5) {
      vec4 view = modelViewMatrix * vec4(iAnchor.xyz, 1.0);
      if (view.z > -2.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      vec4 clip = projectionMatrix * view;
      middle = clip.xy / clip.w * 0.5 * uViewport;
    }

    // On whole device pixels, where the letters are as sharp as they were painted
    middle = floor((middle + 0.5 * uViewport) * uPixelRatio + 0.5) / uPixelRatio - 0.5 * uViewport;
    vec2 corner = iBox.xy + (position.xy + 0.5) * iBox.zw;
    float c = cos(iStyle.y);
    float s = sin(iStyle.y);
    vec2 at = middle + vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y);
    gl_Position = vec4(at / (0.5 * uViewport), 0.0, 1.0);
  }
`

const FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  varying vec2 vUv;
  varying float vOpacity;
  void main() {
    vec4 color = texture2D(uMap, vUv);
    gl_FragColor = vec4(color.rgb, color.a * vOpacity);
    #include <colorspace_fragment>
  }
`

const QUAD = new THREE.PlaneGeometry(1, 1)

type LabelUniforms = { uViewport: THREE.IUniform<THREE.Vector2>; uPixelRatio: THREE.IUniform<number> }

/** One texture full of labels and the draw calls that show them. */
class Atlas {
  readonly mesh: THREE.Mesh
  private readonly context: CanvasRenderingContext2D
  private readonly texture: THREE.CanvasTexture
  private readonly material: THREE.ShaderMaterial
  private geometry = new THREE.InstancedBufferGeometry()
  private capacity = 0
  private count = 0
  /** Labels stand in rows from the top. */
  private rowTop = 0
  private rowHeight = 0
  private rowEnd = 0

  constructor(shared: LabelUniforms, renderOrder: number) {
    const canvas = document.createElement('canvas')
    canvas.width = ATLAS_SIZE
    canvas.height = ATLAS_SIZE
    this.context = canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.generateMipmaps = false
    this.texture.minFilter = THREE.LinearFilter
    this.texture.flipY = false

    this.material = new THREE.ShaderMaterial({
      name: 'board-labels',
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...shared, uMap: { value: this.texture } },
      transparent: true,
      // Over everything: what the map hides is for whoever sets the opacity
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    })
    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.name = 'board-labels'
    this.mesh.renderOrder = renderOrder
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    // Once, to take its place from the parent
    this.mesh.matrixWorldNeedsUpdate = true
    this.mesh.visible = false
    this.mesh.raycast = () => {}
    this.grow(FIRST_CAPACITY)
  }

  /** Paints a label, or returns null when there is no room. */
  paint({ width, height, anchorX, anchorY, paint }: Painting, pixelRatio: number): Cell | null {
    // One pixel between the labels, or they would show at each other's edges
    const [cellWidth, cellHeight] = [Math.ceil(width * pixelRatio) + 1, Math.ceil(height * pixelRatio) + 1]
    if (this.rowEnd + cellWidth > ATLAS_SIZE) {
      this.rowTop += this.rowHeight
      this.rowEnd = 0
      this.rowHeight = 0
    }
    if (this.rowTop + cellHeight > ATLAS_SIZE || cellWidth > ATLAS_SIZE) return null
    const [x, y] = [this.rowEnd, this.rowTop]
    this.rowEnd += cellWidth
    this.rowHeight = Math.max(this.rowHeight, cellHeight)

    const { context } = this
    context.save()
    context.setTransform(pixelRatio, 0, 0, pixelRatio, x, y)
    paint(context)
    context.restore()
    this.texture.needsUpdate = true
    return {
      atlas: this,
      x,
      y,
      width: cellWidth - 1,
      height: cellHeight - 1,
      anchorX,
      // From the bottom of the cell, whose height is rounded up
      anchorY: anchorY + (cellHeight - 1) / pixelRatio - height,
      usedAt: 0,
    }
  }

  wipe() {
    this.context.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE)
    this.rowTop = 0
    this.rowEnd = 0
    this.rowHeight = 0
  }

  begin() {
    this.count = 0
  }

  push(cell: Cell, { x, y, z, isOnScreen, offset, opacity = 1, turn = 0 }: LabelPlace, pixelRatio: number) {
    if (this.count === this.capacity) this.grow(this.capacity * 2)
    const i = this.count++
    const { iAnchor, iBox, iCell, iStyle } = this.geometry.attributes
    iAnchor.setXYZW(i, x, y, z, isOnScreen ? 0 : 1)
    iBox.setXYZW(
      i,
      (offset?.[0] ?? 0) - Math.round(cell.anchorX * pixelRatio) / pixelRatio,
      (offset?.[1] ?? 0) - Math.round(cell.anchorY * pixelRatio) / pixelRatio,
      cell.width / pixelRatio,
      cell.height / pixelRatio
    )
    iCell.setXYZW(i, cell.x / ATLAS_SIZE, cell.y / ATLAS_SIZE, cell.width / ATLAS_SIZE, cell.height / ATLAS_SIZE)
    iStyle.setXY(i, opacity, turn)
  }

  end() {
    this.geometry.instanceCount = this.count
    this.mesh.visible = this.count > 0
    if (this.count === 0) return
    for (const name of ['iAnchor', 'iBox', 'iCell', 'iStyle']) {
      const attribute = this.geometry.getAttribute(name) as THREE.InstancedBufferAttribute
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, this.count * attribute.itemSize)
      attribute.needsUpdate = true
    }
  }

  dispose() {
    this.geometry.dispose()
    this.texture.dispose()
    this.material.dispose()
  }

  private grow(capacity: number) {
    const before = this.geometry
    const geometry = new THREE.InstancedBufferGeometry()
    geometry.index = QUAD.index
    geometry.setAttribute('position', QUAD.getAttribute('position'))
    geometry.setAttribute('uv', QUAD.getAttribute('uv'))
    for (const [name, size] of [
      ['iAnchor', 4],
      ['iBox', 4],
      ['iCell', 4],
      ['iStyle', 2],
    ] as const) {
      const array = new Float32Array(capacity * size)
      const old = before.getAttribute(name)
      if (old) array.set(old.array)
      geometry.setAttribute(name, new THREE.InstancedBufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage))
    }
    geometry.instanceCount = 0
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
    before.dispose()
    this.geometry = geometry
    this.capacity = capacity
    this.mesh.geometry = geometry
  }
}

/** Labels that are set anew with begin(), push() and end(). What was painted for one is kept while it is in use. */
export class LabelBatch {
  readonly group = new THREE.Group()
  /** Goes up when everything has to be pushed again, because the labels look different now. */
  paintedFor = 0
  private readonly renderOrder: number
  private readonly shared: LabelUniforms = {
    uViewport: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: 1 },
  }
  private atlases: Atlas[] = []
  private cells = new Map<string, Cell>()
  private round = 0
  /** Most of what is painted is not used any more: everything is painted anew with the next begin(). */
  private isCluttered = false
  private isDisposed = false

  constructor(renderOrder: number) {
    this.renderOrder = renderOrder
    this.group.matrixAutoUpdate = false
    // The page's own font may still be on its way
    document.fonts.load(NOTE_FONT).then(
      loaded => {
        if (loaded.length > 0 && !this.isDisposed) this.forget()
      },
      () => {}
    )
  }

  /** Once a frame. */
  setViewport(width: number, height: number, pixelRatio: number) {
    this.shared.uViewport.value.set(width, height)
    if (this.shared.uPixelRatio.value === pixelRatio) return
    this.shared.uPixelRatio.value = pixelRatio
    this.forget()
  }

  begin() {
    this.round++
    if (this.isCluttered) {
      this.isCluttered = false
      this.cells.clear()
      for (const atlas of this.atlases) atlas.wipe()
    }
    for (const atlas of this.atlases) atlas.begin()
  }

  push(look: LabelLook, place: LabelPlace) {
    const cell = this.cellOf(look)
    cell?.atlas.push(cell, place, this.shared.uPixelRatio.value)
  }

  end() {
    for (const atlas of this.atlases) atlas.end()
  }

  dispose() {
    this.isDisposed = true
    for (const atlas of this.atlases) {
      atlas.dispose()
      this.group.remove(atlas.mesh)
    }
    this.atlases = []
    this.cells.clear()
  }

  private forget() {
    this.cells.clear()
    for (const atlas of this.atlases) atlas.wipe()
    this.paintedFor++
  }

  private cellOf(look: LabelLook): Cell | null {
    const key = JSON.stringify(look)
    let cell = this.cells.get(key) ?? null
    if (!cell) {
      cell = this.paint(paintingOf(look))
      if (cell) this.cells.set(key, cell)
    }
    if (cell) cell.usedAt = this.round
    return cell
  }

  private paint(painting: Painting): Cell | null {
    const pixelRatio = this.shared.uPixelRatio.value
    for (const atlas of this.atlases) {
      const cell = atlas.paint(painting, pixelRatio)
      if (cell) return cell
    }
    const inUse = [...this.cells.values()].filter(cell => cell.usedAt >= this.round - 1).length
    if (inUse < this.cells.size / 2 && !this.isCluttered) {
      this.isCluttered = true
      this.paintedFor++
    }
    if (this.atlases.length === MAX_ATLASES) return null
    const atlas = new Atlas(this.shared, this.renderOrder)
    this.atlases.push(atlas)
    this.group.add(atlas.mesh)
    return atlas.paint(painting, pixelRatio)
  }
}
