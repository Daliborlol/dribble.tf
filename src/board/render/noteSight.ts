import * as THREE from 'three'

import type { TextElement } from '@live/shared/board'

import { sceneCut } from '../cutState'
import type { MapRays } from './mapRays'

//
// ─── WHICH TEXTS ARE HIDDEN ─────────────────────────────────────────────────────
//
// A text shows as a whole, or as a whole at half strength when the map hides its spot. Testing the
// depth of each of its pixels would cut it into pieces at every edge behind it.
//

const HIDDEN_OPACITY = 0.5
const FADE_MS = 150
/** What is this close to the spot is what it stands on. */
const SHORT_BY = 12
/** Every frame while the camera moves, so less than for what is asked once. At least one text gets its answer. */
const BUDGET_MS = 0.25

type Sight = { isHidden: boolean; opacity: number; askedFor: number }

export class NoteSight {
  private sights = new Map<string, Sight>()
  private readonly eye = new THREE.Vector3()
  private readonly eyeBefore = new THREE.Vector3()
  private readonly ray = new THREE.Ray()
  private cut = sceneCut.current
  /** Goes up when the camera has moved or the map has a new hole: every text has to be asked for again then. */
  private view = 1

  opacityOf(id: string) {
    return this.sights.get(id)?.opacity ?? 1
  }

  /** The texts have changed place, or the map has. */
  askAgain() {
    this.view++
  }

  /**
   * Once a frame with all texts on the map. `corner` is where the scene starts in Source units. True when one of the
   * texts has to be drawn differently.
   */
  update(
    notes: TextElement[],
    camera: THREE.Camera,
    corner: THREE.Vector3Like,
    rays: MapRays,
    deltaMs: number
  ): boolean {
    if (this.sights.size !== notes.length || notes.some(({ id }) => !this.sights.has(id))) {
      const known = this.sights
      this.sights = new Map(notes.map(({ id }) => [id, known.get(id) ?? { isHidden: false, opacity: 1, askedFor: 0 }]))
    }
    this.eye.setFromMatrixPosition(camera.matrixWorld).add(corner)
    if (this.eye.distanceToSquared(this.eyeBefore) > 4 || sceneCut.current !== this.cut) {
      this.eyeBefore.copy(this.eye)
      this.cut = sceneCut.current
      this.view++
    }

    const open = notes.filter(({ id }) => this.sights.get(id)!.askedFor !== this.view)
    // Those that have waited longest first, so that a camera that never rests leaves none out
    open.sort((a, b) => this.sights.get(a.id)!.askedFor - this.sights.get(b.id)!.askedFor)
    if (open.length > 0 && rays.prepare(BUDGET_MS)) {
      for (const { id, position } of open) {
        if (!rays.hasTime) break
        const sight = this.sights.get(id)!
        sight.askedFor = this.view
        const { origin, direction } = this.ray
        origin.copy(this.eye)
        direction.fromArray(position).sub(origin)
        const distance = direction.length()
        direction.normalize()
        const hit = rays.map.hit(this.ray)
        sight.isHidden = hit !== null && hit.distance < distance - SHORT_BY
      }
    }

    let hasChanged = false
    for (const sight of this.sights.values()) {
      const wanted = sight.isHidden ? HIDDEN_OPACITY : 1
      if (sight.opacity === wanted) continue
      const step = deltaMs / FADE_MS
      sight.opacity += THREE.MathUtils.clamp(wanted - sight.opacity, -step, step)
      hasChanged = true
    }
    return hasChanged
  }
}
