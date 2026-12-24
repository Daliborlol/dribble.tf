import type { RootState } from '@react-three/fiber'
import * as THREE from 'three'

import { drafts, lasers } from '@board/drafts'
import { InkBuffer } from '@board/render/inkBuffer'
import { createPresencePasses, DRAW_ORDER, InkLayer, type Pass } from '@board/render/inkLayer'
import type { InkUniforms } from '@board/render/inkMaterial'
import { LabelBatch } from '@board/render/labels'
import { addStroke } from '@board/render/strokeShape'
import { boardMapOf, currentBoardMap } from '@board/scene'
import { INK_LIFT } from '@board/stroke/path'
import { getActor } from '@highlander/scene/actorRegistry'
import { getState, useInstance } from '@zus/store'

import { posesAround } from '../presence'
import { packNormal } from '../shared/board'
import { LIVE_LIMITS, type Person, type Pose, type SessionSource } from '../shared/protocol'
import { useLive } from '../store'
import { CAMERA_LENGTH, createCameraGeometry } from './cameraBody'

//
// ─── WHERE THE OTHERS ARE ───────────────────────────────────────────────────────
//
// Everyone's pointer, camera and name, put together anew in each frame from the poses that came in.
// Positions are Source units in a group at the corner of the map, as for the drawings.
//

const UPWARDS = packNormal(0, 0, 1)
const RING_POINTS = 28

/** How long a camera is on the screen, in pixels. */
const CAMERA_PX = { min: 20, max: 44 }
/**
 * Someone else's camera is not shown when it is right in front of one's own. Two people who look at the map from above
 * are close to each other most of the time, and there the pointer says more.
 */
const SHOWN_FROM = { flying: [120, 260], above: [600, 1000] } as const

/** The beam goes when nothing new has been drawn for this long, the arrow at the edge of the screen a little later. */
const BEAM_MS = 350
const ARROW_MS = 1200
/** Pixels at the edges of the screen that belong to the HUD, with the player columns at the sides. */
const EDGE = { side: 325, top: 95, bottom: 150 }

type Spot = { position: THREE.Vector3; at: number }

export class PeoplePicture {
  readonly group = new THREE.Group()
  private readonly uniforms: InkUniforms = { uViewportHeight: { value: 1 } }
  private readonly passes: Pass[]
  private readonly lines: InkLayer
  private readonly ink = new InkBuffer()
  private readonly labels = new LabelBatch(DRAW_ORDER.tags)
  private readonly cameras: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>

  /** Where each person drew or pointed last. */
  private spots = new Map<string, Spot>()
  /** How many watch the same player: their names stand below each other. */
  private watchers = new Map<number, number>()
  private corner: THREE.Vector3 | null = null
  private source: SessionSource | null = null
  private sceneMap = ''
  private isSameMap = true

  constructor() {
    this.passes = createPresencePasses(this.uniforms)
    this.lines = new InkLayer(this.passes)
    this.cameras = new THREE.InstancedMesh(
      createCameraGeometry(),
      new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      LIVE_LIMITS.people
    )
    this.cameras.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LIVE_LIMITS.people * 3), 3)
    this.cameras.name = 'people-cameras'
    this.cameras.count = 0
    this.cameras.visible = false
    this.cameras.frustumCulled = false
    this.cameras.matrixAutoUpdate = false
    this.cameras.matrixWorldNeedsUpdate = true
    // After the ink that the map hides, or that would show on them
    this.cameras.renderOrder = 2
    this.cameras.raycast = () => {}
    this.group.name = 'people'
    this.group.matrixAutoUpdate = false
    this.group.add(this.lines.group, this.cameras, this.labels.group)
  }

  /** Something of every material, for compiling the shaders before someone comes. */
  createSample(): THREE.Object3D {
    const sample = new THREE.Group()
    const geometry = new THREE.BufferGeometry()
    for (const { material } of this.passes) sample.add(new THREE.Mesh(geometry, material))
    return sample
  }

  update({ camera, size, gl }: RootState) {
    this.readScene()
    const { people, selfId, followingId } = useLive.getState()
    const now = performance.now()
    this.noteSpots(now)

    this.group.visible = this.isSameMap && !getState().ui.hudHidden
    if (!this.group.visible) return
    this.uniforms.uViewportHeight.value = size.height
    this.labels.setViewport(size.width, size.height, gl.getPixelRatio())

    this.ink.clear()
    this.labels.begin()
    this.watchers.clear()
    this.cameras.count = 0
    const view: View = {
      camera,
      width: size.width,
      height: size.height,
      position: position.setFromMatrixPosition(camera.matrixWorld).add(this.corner!),
    }
    for (const person of people) {
      if (person.id === selfId || person.id === followingId) continue
      const around = posesAround(person.id, now)
      if (around) this.showPerson(person, around, now, view)
      this.showArrow(person, now, view)
    }
    this.labels.end()
    this.lines.set('people', this.ink)
    this.cameras.visible = this.cameras.count > 0
    if (this.cameras.visible) {
      this.cameras.instanceMatrix.needsUpdate = true
      this.cameras.instanceColor!.needsUpdate = true
    }
  }

  dispose() {
    this.passes.forEach(({ material }) => material.dispose())
    this.lines.dispose()
    this.labels.dispose()
    this.cameras.geometry.dispose()
    this.cameras.material.dispose()
    this.cameras.dispose()
  }

  private readScene() {
    const { map, bounds } = getState().scene
    if (bounds.min !== this.corner) {
      this.corner = bounds.min
      this.group.position.copy(bounds.min).negate()
      this.group.updateMatrix()
      this.group.updateMatrixWorld()
    }
    const { source } = useLive.getState()
    if (source !== this.source || map !== this.sceneMap) {
      this.source = source
      this.sceneMap = map
      // The others may be on another map while one of them, or this browser, is still loading
      this.isSameMap = !source || boardMapOf(source.map) === currentBoardMap()
    }
  }

  /** What someone draws or points at with the laser. */
  private noteSpots(now: number) {
    const note = (person: string, [x, y, z]: ArrayLike<number> & Iterable<number>, at: number) => {
      const spot = this.spots.get(person)
      if (!spot) this.spots.set(person, { position: new THREE.Vector3(x, y, z), at })
      else if (at > spot.at) {
        spot.position.set(x, y, z)
        spot.at = at
      }
    }
    for (const [person, { points, lastOnAt }] of lasers) {
      if (person && points.length > 0) note(person, points[points.length - 1].position, lastOnAt)
    }
    for (const { by, points, at } of drafts.values()) {
      if (by && points.length >= 3) note(by, points.slice(-3), at)
    }
    for (const [person, { at }] of this.spots) if (now - at > ARROW_MS) this.spots.delete(person)
  }

  private showPerson(
    person: Person,
    { from, to, share }: { from: Pose; to: Pose; share: number },
    now: number,
    view: View
  ) {
    if (to.mode === 'pov') {
      this.showWatcher(person, to)
      return
    }
    const isSteady = from.mode === to.mode
    eye.fromArray(from.position).lerp(target.fromArray(to.position), isSteady ? share : 1)
    turn.fromArray(from.quaternion).slerp(targetTurn.fromArray(to.quaternion), isSteady ? share : 1)

    this.showCamera(person, to, view)
    if (to.cursor) {
      cursor.fromArray(to.cursor)
      if (from.cursor) cursor.lerp(target.fromArray(from.cursor), 1 - share)
      this.showPointer(person, view)
    }
    const spot = this.spots.get(person.id)
    if (spot && now - spot.at < BEAM_MS) this.showBeam(person, spot, 1 - (now - spot.at) / BEAM_MS)
  }

  private showCamera({ name, color }: Person, { mode, fov, aspect }: Pose, view: View) {
    const [near, far] = mode === 'rts' ? SHOWN_FROM.above : SHOWN_FROM.flying
    const shown = THREE.MathUtils.smoothstep(eye.distanceTo(view.position), near, far)
    if (shown === 0 || this.cameras.count === LIVE_LIMITS.people) return
    const unitsPerPx = this.unitsPerPxAt(eye, view)
    const px = THREE.MathUtils.clamp(CAMERA_LENGTH / unitsPerPx, CAMERA_PX.min, CAMERA_PX.max) * shown
    const scale = (px * unitsPerPx) / CAMERA_LENGTH

    const i = this.cameras.count++
    this.cameras.setMatrixAt(i, matrix.compose(eye, turn, target.setScalar(scale)))
    this.cameras.setColorAt(i, tint.set(color))

    // What it sees, as four short edges and the frame at their end
    const depth = 2 * CAMERA_LENGTH * scale
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(Math.min(fov, 100) / 2)) * depth
    const halfWidth = halfHeight * THREE.MathUtils.clamp(aspect, 0.4, 2.5)
    const corners = CORNERS.map(([x, y]) =>
      new THREE.Vector3(x * halfWidth, y * halfHeight, -depth).applyQuaternion(turn).add(eye)
    )
    const start = target
      .set(0, 0, -0.65 * CAMERA_LENGTH * scale)
      .applyQuaternion(turn)
      .add(eye)
    const look = { half: 0.5, color, opacity: 0.75 * shown }
    for (const { x, y, z } of corners) addStroke(this.ink, { points: [start.x, start.y, start.z, x, y, z] }, look)
    addStroke(this.ink, { points: [...corners, corners[0]].flatMap(({ x, y, z }) => [x, y, z]) }, look)
    this.labels.push(
      { kind: 'tag', text: name, color },
      { x: eye.x, y: eye.y, z: eye.z, offset: [0, Math.round(px * 0.7) + 12], opacity: shown }
    )
  }

  private showPointer({ name, color }: Person, view: View) {
    const { x, y, z } = cursor
    const radius = Math.max(12, 8 * this.unitsPerPxAt(cursor, view))
    const points: number[] = []
    const normals: number[] = []
    for (let i = 0; i <= RING_POINTS; i++) {
      const angle = ((i % RING_POINTS) / RING_POINTS) * Math.PI * 2
      points.push(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, z + INK_LIFT)
      normals.push(UPWARDS)
    }
    addStroke(this.ink, { points, normals }, { half: 1.5, color })
    addStroke(this.ink, { points: [x, y, z] }, { half: 4, color })
    this.labels.push({ kind: 'tag', text: name, color }, { x, y, z, offset: [0, -22] })
  }

  private showBeam({ color }: Person, { position: { x, y, z } }: Spot, strength: number) {
    addStroke(
      this.ink,
      { points: [eye.x, eye.y, eye.z, x, y, z] },
      { half: 0.5, color, opacity: 0.1 * strength, endOpacity: 0.6 * strength }
    )
  }

  /** Someone in the eyes of a player: their name at his feet, below his own plate. */
  private showWatcher({ name, color }: Person, { entityId }: Pose) {
    if (entityId === undefined) return
    const { focusedObject } = useInstance.getState()
    const isWatchedHere = getState().scene.controls.mode === 'pov' && focusedObject?.userData?.entityId === entityId
    const actor = getActor(entityId)
    if (!actor || isWatchedHere) return
    const row = this.watchers.get(entityId) ?? 0
    this.watchers.set(entityId, row + 1)
    const { x, y, z } = target.setFromMatrixPosition(actor.group.matrixWorld).add(this.corner!)
    this.labels.push({ kind: 'tag', text: name, color, hasEye: true }, { x, y, z, offset: [0, -16 - row * 22] })
  }

  /** At the edge of the screen, toward someone who draws where one does not look. */
  private showArrow({ id, name, color }: Person, now: number, { camera, width, height }: View) {
    const spot = this.spots.get(id)
    if (!spot) return
    const place = target.copy(spot.position).sub(this.corner!).applyMatrix4(camera.matrixWorldInverse)
    const isInFront = place.z < 0
    const { elements } = camera.projectionMatrix
    const x = (place.x * elements[0]) / Math.max(1, Math.abs(place.z))
    const y = (place.y * elements[5]) / Math.max(1, Math.abs(place.z))
    if (isInFront && Math.abs(x) < 0.97 && Math.abs(y) < 0.95) return

    let [right, up] = [x * width, y * height]
    const length = Math.hypot(right, up)
    if (length < 1e-3) return
    right /= length
    up /= length
    const side = width / 2 - Math.min(EDGE.side, width * 0.25)
    const end = height / 2 - (up > 0 ? Math.min(EDGE.top, height * 0.16) : Math.min(EDGE.bottom, height * 0.22))
    const reach = Math.min(side / Math.max(Math.abs(right), 1e-3), end / Math.max(Math.abs(up), 1e-3))
    const opacity = Math.min(1, (ARROW_MS - (now - spot.at)) / 300)
    const at = { x: right * reach, y: up * reach, z: 0, isOnScreen: true, opacity }
    this.labels.push({ kind: 'arrow', color }, { ...at, turn: Math.atan2(up, right) })
    // On the inner side of the arrow, clear of it whichever way it points
    const inwards = up > 0.5 ? -1 : 1
    this.labels.push({ kind: 'tag', text: name, color }, { ...at, offset: [0, inwards * 24] })
  }

  private unitsPerPxAt(at: THREE.Vector3, { camera, height }: View) {
    const { z } = projected.copy(at).sub(this.corner!).applyMatrix4(camera.matrixWorldInverse)
    return (2 * Math.max(1, -z)) / (camera.projectionMatrix.elements[5] * height)
  }
}

type View = {
  camera: THREE.Camera
  width: number
  height: number
  /** Of one's own camera, Source units. */
  position: THREE.Vector3
}

const CORNERS = [
  [-1, 1],
  [1, 1],
  [1, -1],
  [-1, -1],
] as const

const position = new THREE.Vector3()
const eye = new THREE.Vector3()
const turn = new THREE.Quaternion()
const cursor = new THREE.Vector3()
const target = new THREE.Vector3()
const targetTurn = new THREE.Quaternion()
const projected = new THREE.Vector3()
const matrix = new THREE.Matrix4()
const tint = new THREE.Color()
