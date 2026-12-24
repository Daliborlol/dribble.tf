import type * as THREE from 'three'

import { useInstance } from '@zus/store'

import { boardMap, isPickReady } from '../pick'
import { retainMapTrees } from '../trees'

//
// ─── QUESTIONS TO THE MAP ───────────────────────────────────────────────────────
//
// The picture asks the map for the ground under a jump and whether a text is hidden. None of it is
// urgent, so it takes a small part of each frame.
//

/** What the rays find is brought up to date once a second (trees.ts), so a new map is asked only after that. */
const SETTLE_MS = 1200

export class MapRays {
  private readonly scene: THREE.Scene
  private release: (() => void) | null = null
  private deadline = 0
  private mapStatus = useInstance.getState().mapStatus
  private settledAt = 0

  constructor(scene: THREE.Scene) {
    this.scene = scene
  }

  /**
   * Call in a frame that has something to ask, with the time it may take; `hasTime` says when that is over. False while
   * the map cannot answer yet.
   */
  prepare(budgetMs: number): boolean {
    this.release ??= retainMapTrees(this.scene)
    const now = performance.now()
    const { mapStatus } = useInstance.getState()
    if (mapStatus !== this.mapStatus) {
      this.mapStatus = mapStatus
      this.settledAt = now + SETTLE_MS
    }
    this.deadline = now + budgetMs
    return now > this.settledAt && mapStatus.state === 'ready' && isPickReady()
  }

  get hasTime() {
    return performance.now() < this.deadline
  }

  /** The map in Source units. */
  readonly map = boardMap

  dispose() {
    this.release?.()
  }
}
