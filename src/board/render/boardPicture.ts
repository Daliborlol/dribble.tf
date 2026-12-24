import type { RootState } from '@react-three/fiber'
import * as THREE from 'three'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { frameTime, INTERP_DELAY_TICKS } from '@highlander/combat/time'
import type { BoardElement, StrokeElement, TextElement } from '@live/shared/board'
import { packNormal } from '@live/shared/board'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { getState, useInstance } from '@zus/store'

import {
  drafts,
  LASER_FADE_MS,
  LASER_HOLD_MS,
  lasers,
  PING_MS,
  pings,
  type Draft,
  type LaserTrail,
  type Ping,
} from '../drafts'
import { opacityAfter } from '../moments'
import { currentBoardMap, toDemoTick } from '../scene'
import { useBoard } from '../store'
import { INK_LIFT } from '../stroke/path'
import { GroundShadows } from './groundShadow'
import { InkBuffer } from './inkBuffer'
import {
  createDrawingPasses,
  createLivePasses,
  createSelectionPasses,
  DRAW_ORDER,
  InkLayer,
  type Pass,
} from './inkLayer'
import type { InkUniforms } from './inkMaterial'
import { LabelBatch } from './labels'
import { MapRays } from './mapRays'
import { markOpacity, marksVersion } from './marks'
import { NoteSight } from './noteSight'
import { addDraftFill, addFill, addStroke, strokeLook, type StrokeLook, type StrokePoints } from './strokeShape'

//
// ─── THE PICTURE OF THE BOARD ───────────────────────────────────────────────────
//
// Everything drawn on the map, in one group whose children are in Source units. It reads the board,
// the strokes in progress, the pings and the lasers in each frame, and changes only what is new.
//

/** Strokes in progress of others that stand still this long will not be finished. */
const DRAFT_MAX_AGE_MS = 15_000

const SHADOW: StrokeLook = { half: 1.5, color: '#000000', opacity: 0.4 }
const shadowId = (id: string) => `${id}:shadow`
/** A sightline needs none: its ends say where it is. */
const hasShadow = ({ shape, normals }: Pick<StrokeElement, 'shape' | 'normals'>) => !normals?.length && shape !== 'line'

const UPWARDS = packNormal(0, 0, 1)

const PING_POLE = 128
const PULSES = 3
const PULSE_MS = 1000
const PULSE_EVERY_MS = 550
const RING_POINTS = 40

/** How often to look for players that were not there before, in frames. */
const RAISE_EVERY = 30
/** After the hidden ink, which must not show on them. */
const RAISED_ORDER = 2

export class BoardPicture {
  /** Its place is the corner of the map where the scene starts. */
  readonly group = new THREE.Group()

  private readonly scene: THREE.Scene
  private readonly uniforms: InkUniforms = { uViewportHeight: { value: 1 } }
  private readonly passes: { drawing: Pass[]; selection: Pass[]; live: Pass[] }
  private readonly drawings: InkLayer
  private readonly unfinished: InkLayer
  private readonly selection: InkLayer
  private readonly live: InkLayer
  private readonly notes = new LabelBatch(DRAW_ORDER.notes)
  private readonly names = new LabelBatch(DRAW_ORDER.tags)
  private readonly rays: MapRays
  private readonly shadows: GroundShadows
  private readonly sight = new NoteSight()
  private readonly ink = new InkBuffer()

  // What the last frame showed
  private elements: ReadonlyMap<string, BoardElement> | null = null
  private sceneMap = ''
  private map = ''
  private demo: AsyncParser | undefined
  private demoKey: string | null = null
  private corner: THREE.Vector3 | null = null
  private shown = new Map<string, BoardElement>()
  private pinned: BoardElement[] = []
  private notesShown: TextElement[] = []
  private notesPaintedFor = -1
  private selected: BoardElement | undefined
  private marks = marksVersion()
  private tick = NaN
  private draftVersions = ''
  private draftShadows = new Set<string>()
  private hasLive = false
  private hasRaised = false
  private frame = 0

  constructor(scene: THREE.Scene) {
    this.scene = scene
    this.rays = new MapRays(scene)
    this.shadows = new GroundShadows(this.rays)
    const { uniforms } = this
    this.passes = {
      drawing: createDrawingPasses(uniforms),
      selection: createSelectionPasses(uniforms),
      live: createLivePasses(uniforms),
    }
    this.drawings = new InkLayer(this.passes.drawing)
    this.unfinished = new InkLayer(this.passes.drawing)
    this.selection = new InkLayer(this.passes.selection)
    this.live = new InkLayer(this.passes.live)
    this.group.name = 'board'
    this.group.matrixAutoUpdate = false
    this.group.add(
      this.drawings.group,
      this.unfinished.group,
      this.selection.group,
      this.live.group,
      this.notes.group,
      this.names.group
    )
  }

  /** Something of every material, for compiling the shaders before the first stroke. */
  createSample(): THREE.Object3D {
    const sample = new THREE.Group()
    const { drawing, selection, live } = this.passes
    const geometry = new THREE.BufferGeometry()
    for (const { material } of [...drawing, ...selection, ...live]) sample.add(new THREE.Mesh(geometry, material))
    return sample
  }

  update({ camera, size, gl }: RootState, delta: number) {
    this.frame++
    this.uniforms.uViewportHeight.value = size.height
    const pixelRatio = gl.getPixelRatio()
    this.notes.setViewport(size.width, size.height, pixelRatio)
    this.names.setViewport(size.width, size.height, pixelRatio)

    this.readScene()
    this.showElements(camera, delta * 1000)
    this.showSelection()
    this.showDrafts()
    this.showLive(camera, size.height)
    this.shadows.update()
    const hasInk = this.shown.size > 0 || this.draftVersions !== ''
    if (hasInk && (!this.hasRaised || this.frame % RAISE_EVERY === 0)) this.raiseAboveHiddenInk()
  }

  dispose() {
    const { drawing, selection, live } = this.passes
    ;[...drawing, ...selection, ...live].forEach(({ material }) => material.dispose())
    ;[this.drawings, this.unfinished, this.selection, this.live].forEach(layer => layer.dispose())
    this.notes.dispose()
    this.names.dispose()
    this.rays.dispose()
    lowerAgain(this.scene)
  }

  /** The map, its place and the demo. All of the drawings are looked through again when one of them is another. */
  private readScene() {
    const { map, bounds } = getState().scene
    if (bounds.min !== this.corner) {
      this.corner = bounds.min
      this.group.position.copy(bounds.min).negate()
      this.group.updateMatrix()
      this.group.updateMatrixWorld()
    }
    if (map !== this.sceneMap) {
      this.sceneMap = map
      this.map = currentBoardMap()
      this.elements = null
    }
    const { parsedDemo } = useInstance.getState()
    if (parsedDemo !== this.demo) {
      this.demo = parsedDemo
      this.demoKey = parsedDemo ? getDemoBookmarksKey(parsedDemo) : null
      this.elements = null
    }
  }

  //
  // ─── FINISHED DRAWINGS ──────────────────────────────────────────────────────────
  //

  private isShown({ kind, map, moment }: BoardElement) {
    return kind !== 'sticker' && map === this.map && (!moment || moment.demo === this.demoKey)
  }

  private showElements(camera: THREE.Camera, deltaMs: number) {
    const { elements } = useBoard.getState()
    let haveNotesChanged = this.notes.paintedFor !== this.notesPaintedFor
    const isNew = elements !== this.elements

    if (isNew) {
      this.elements = elements
      const before = this.shown
      const shown = new Map<string, BoardElement>()
      for (const element of elements.values()) if (this.isShown(element)) shown.set(element.id, element)
      this.shown = shown

      for (const [id, element] of before) {
        if (shown.get(id) === element) continue
        if (element.kind === 'text') haveNotesChanged = true
        else if (!shown.has(id)) this.removeStroke(id)
      }
      for (const [id, element] of shown) {
        if (before.get(id) === element) continue
        if (element.kind === 'stroke') this.addStroke(element)
        else haveNotesChanged = true
      }
      this.pinned = [...shown.values()].filter(({ moment }) => moment)
      this.notesShown = [...shown.values()].filter((element): element is TextElement => element.kind === 'text')
      this.sight.askAgain()
    }

    const tick = this.pinned.length > 0 ? this.demoTick() : NaN
    const isMarked = this.marks !== marksVersion()
    this.marks = marksVersion()
    if (isNew || isMarked) this.updateOpacity(this.shown.values(), tick)
    else if (tick !== this.tick) haveNotesChanged = this.updateOpacity(this.pinned, tick) || haveNotesChanged
    this.tick = tick
    if (this.notesShown.length > 0 && this.sight.update(this.notesShown, camera, this.corner!, this.rays, deltaMs)) {
      haveNotesChanged = true
    }

    if (haveNotesChanged || isMarked) this.showNotes(tick)
  }

  /** The tick on screen, between two ticks as well while the demo plays. */
  private demoTick() {
    return this.demo ? toDemoTick(this.demo, frameTime().tickF + INTERP_DELAY_TICKS) : NaN
  }

  private opacityOf({ id, moment }: BoardElement, tick: number) {
    const mark = markOpacity(id)
    if (!moment) return mark
    return mark * opacityAfter((tick - moment.tick) * getState().playback.intervalPerTick)
  }

  /** True when there are texts among them. */
  private updateOpacity(elements: Iterable<BoardElement>, tick: number): boolean {
    let hasNotes = false
    for (const element of elements) {
      if (element.kind !== 'stroke') {
        hasNotes = true
        continue
      }
      const opacity = this.opacityOf(element, tick)
      this.drawings.setOpacity(element.id, opacity)
      this.drawings.setOpacity(shadowId(element.id), opacity)
    }
    return hasNotes
  }

  private addStroke(element: StrokeElement) {
    const { id, shape, width, color, fill } = element
    this.ink.clear()
    if (fill) addFill(this.ink, fill, color)
    addStroke(this.ink, element, strokeLook(shape, width, color))
    this.drawings.set(id, this.ink)
    if (hasShadow(element)) this.castShadow(id, element)
    else this.removeShadow(id)
  }

  private removeStroke(id: string) {
    this.drawings.remove(id)
    this.removeShadow(id)
  }

  private removeShadow(id: string) {
    this.shadows.cancel(id)
    this.drawings.remove(shadowId(id))
  }

  private castShadow(id: string, stroke: StrokePoints, onDone?: () => void) {
    this.shadows.request(id, stroke, shadow => {
      this.ink.clear()
      if (shadow) addStroke(this.ink, shadow, SHADOW)
      this.drawings.set(shadowId(id), this.ink)
      const element = this.shown.get(id)
      if (element) this.drawings.setOpacity(shadowId(id), this.opacityOf(element, this.tick))
      onDone?.()
    })
  }

  private showNotes(tick: number) {
    const { selectedId } = useBoard.getState()
    this.notesPaintedFor = this.notes.paintedFor
    this.notes.begin()
    for (const element of this.notesShown) {
      const opacity = this.opacityOf(element, tick) * this.sight.opacityOf(element.id)
      if (opacity === 0) continue
      const { id, text, color, position } = element
      this.notes.push(
        { kind: 'note', text, color, isSelected: id === selectedId },
        { x: position[0], y: position[1], z: position[2], opacity }
      )
    }
    this.notes.end()
  }

  /** A stroke that is selected has a bright line around it. */
  private showSelection() {
    const { selectedId } = useBoard.getState()
    const selected = selectedId ? this.shown.get(selectedId) : undefined
    if (selected === this.selected) return
    const hasNote = selected?.kind === 'text' || this.selected?.kind === 'text'
    this.selected = selected
    this.ink.clear()
    if (selected?.kind === 'stroke') {
      addStroke(this.ink, selected, strokeLook(selected.shape, selected.width, selected.color))
    }
    this.selection.set('selected', this.ink)
    if (hasNote) this.showNotes(this.tick)
  }

  //
  // ─── WHAT MOVES ─────────────────────────────────────────────────────────────────
  //

  private isDraftShown({ id, map }: Draft) {
    return map === this.map && !useBoard.getState().elements.has(id)
  }

  /** All strokes in progress are put together again when one of them has changed: there are few, and they are short. */
  private showDrafts() {
    if (drafts.size === 0 && !this.draftVersions) return
    const now = performance.now()
    let versions = ''
    for (const draft of drafts.values()) {
      if (draft.by !== undefined && now - draft.at > DRAFT_MAX_AGE_MS) drafts.delete(draft.id)
      else if (this.isDraftShown(draft)) versions += `${draft.id} ${draft.version},`
    }
    if (versions === this.draftVersions) return
    this.draftVersions = versions

    this.ink.clear()
    const aloft = new Set<string>()
    for (const draft of drafts.values()) {
      if (!this.isDraftShown(draft)) continue
      const { id, shape, width, color, points } = draft
      if (points.length < 3) continue
      if (shape === 'circle' || shape === 'area') addDraftFill(this.ink, points, color)
      addStroke(this.ink, draft, strokeLook(shape, width, color))
      if (!hasShadow(draft)) continue
      aloft.add(id)
      this.castDraftShadow(draft)
    }
    this.unfinished.set('drafts', this.ink)

    // The shadow of a stroke that is finished now stays until its own is there
    for (const id of this.draftShadows) if (!aloft.has(id) && !this.shown.has(id)) this.removeShadow(id)
    this.draftShadows = aloft
  }

  /** One after another and never from the start again, so that the shadow keeps up with a pointer that never rests. */
  private castDraftShadow({ id, points, breaks, version }: Draft) {
    if (this.shadows.isWorkingOn(id)) return
    this.castShadow(id, { points: [...points], breaks: [...breaks] }, () => {
      const next = drafts.get(id)
      if (next && next.version !== version && this.isDraftShown(next)) this.castDraftShadow(next)
    })
  }

  /** Pings and lasers: different in every frame, and nothing at all without any. */
  private showLive(camera: THREE.Camera, viewportHeight: number) {
    if (pings.length === 0 && lasers.size === 0 && !this.hasLive) return
    const now = performance.now()
    while (pings.length > 0 && now - pings[0].at > PING_MS) pings.shift()
    const isHudHidden = getState().ui.hudHidden
    this.ink.clear()
    this.names.begin()
    for (const ping of pings) {
      const age = now - ping.at
      if (age < PING_MS && ping.map === this.map) this.addPing(ping, age, camera, viewportHeight, !isHudHidden)
    }
    for (const [person, trail] of lasers) {
      const rest = now - trail.lastOnAt
      if (rest > LASER_HOLD_MS + LASER_FADE_MS) lasers.delete(person)
      else if (trail.map === this.map && trail.points.length > 0)
        this.addLaser(trail, 1 - Math.max(0, rest - LASER_HOLD_MS) / LASER_FADE_MS)
    }
    this.names.end()
    this.hasLive = this.ink.indexCount > 0
    this.live.set('live', this.ink)
  }

  private addPing(
    { position: [x, y, z], color, name }: Ping,
    age: number,
    camera: THREE.Camera,
    viewportHeight: number,
    hasName: boolean
  ) {
    const unitsPerPx = this.unitsPerPxAt(x, y, z, camera, viewportHeight)
    const strength = Math.min(1, (PING_MS - age) / 500)
    const reach = Math.max(80, 32 * unitsPerPx)
    for (let i = 0; i < PULSES; i++) {
      const share = (age - i * PULSE_EVERY_MS) / PULSE_MS
      if (share <= 0 || share >= 1) continue
      this.addRing(x, y, z, reach * (1 - (1 - share) ** 2), { half: 5, color, opacity: (1 - share) * strength })
    }
    // Rises at first
    const height = Math.max(PING_POLE, 30 * unitsPerPx) * (1 - (1 - Math.min(1, age / 180)) ** 3)
    this.addRing(x, y, z, Math.max(9, 5 * unitsPerPx), { half: 3, color, opacity: strength })
    addStroke(this.ink, { points: [x, y, z, x, y, z + height] }, { half: 2, color, opacity: strength })
    addStroke(this.ink, { points: [x, y, z + height] }, { half: 9, color, opacity: strength })
    if (name && hasName) {
      this.names.push({ kind: 'tag', text: name, color }, { x, y, z: z + height, offset: [0, 16], opacity: strength })
    }
  }

  private addRing(x: number, y: number, z: number, radius: number, look: StrokeLook) {
    const points: number[] = []
    const normals: number[] = []
    for (let i = 0; i <= RING_POINTS; i++) {
      const angle = ((i % RING_POINTS) / RING_POINTS) * Math.PI * 2
      points.push(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, z + INK_LIFT)
      normals.push(UPWARDS)
    }
    addStroke(this.ink, { points, normals }, look)
  }

  private addLaser({ points, color }: LaserTrail, opacity: number) {
    const breaks: number[] = []
    points.forEach(({ isStart }, i) => isStart && i > 0 && breaks.push(i))
    const stroke = { points: points.flatMap(({ position }) => position), breaks }
    addStroke(this.ink, stroke, { half: 4, color, opacity: opacity * 0.5, endOpacity: opacity, isTapered: true })
    addStroke(this.ink, { points: points[points.length - 1].position }, { half: 9, color, opacity })
  }

  private unitsPerPxAt(x: number, y: number, z: number, camera: THREE.Camera, viewportHeight: number) {
    const inView = new THREE.Vector3(x, y, z)
      .applyMatrix4(this.group.matrixWorld)
      .applyMatrix4(camera.matrixWorldInverse)
    return (2 * Math.max(1, -inView.z)) / (camera.projectionMatrix.elements[5] * viewportHeight)
  }

  /**
   * three draws solid things in one list with the map. Everything but the map moves to the end of it, where the hidden
   * ink has been drawn already. Models come and go, so this looks again now and then.
   */
  private raiseAboveHiddenInk() {
    this.hasRaised = true
    for (const child of this.scene.children) {
      if (child.name === 'world' || child === this.group) continue
      child.traverse(object => {
        const mesh = object as THREE.Mesh
        if (!mesh.isMesh || mesh.renderOrder !== 0) return
        if (Array.isArray(mesh.material) || mesh.material.transparent) return
        mesh.renderOrder = RAISED_ORDER
        mesh.userData.isAboveInk = true
      })
    }
  }
}

const lowerAgain = (scene: THREE.Scene) => {
  scene.traverse(object => {
    if (!object.userData.isAboveInk) return
    delete object.userData.isAboveInk
    // The glow of players through walls keeps the order of before for itself (players/xrayGlow.ts)
    if (object.userData.xrayRenderOrder !== undefined) object.userData.xrayRenderOrder = 0
    else object.renderOrder = 0
  })
}
