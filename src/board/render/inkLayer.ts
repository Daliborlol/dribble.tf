import * as THREE from 'three'

import { InkPage, type InkBuffer } from './inkBuffer'
import { createInkMaterial, type InkUniforms } from './inkMaterial'

//
// ─── STROKES OF ONE KIND ────────────────────────────────────────────────────────
//

/** A small first page: most boards need no other. Together about 0.8 MB, a further one 6 MB. */
const FIRST_PAGE = 16_384
const FURTHER_PAGE = 131_072

/**
 * Where drawings come among everything else. Hidden ink is drawn with the solid things, right after the map; the rest
 * after glass and water, and below particles (10), stickers and labels.
 */
export const DRAW_ORDER = {
  hiddenInk: 0.5,
  selection: 3.9,
  rim: 4,
  ink: 5,
  live: 6,
  people: 7,
  notes: 32,
  tags: 33,
} as const

export type Pass = { material: THREE.ShaderMaterial; order: number }

/** Strokes in as few geometries as they fit into, each drawn once for every pass. */
export class InkLayer {
  readonly group = new THREE.Group()
  private readonly passes: Pass[]
  private pages: { page: InkPage; meshes: THREE.Mesh[] }[] = []
  private pageOf = new Map<string, InkPage>()

  constructor(passes: Pass[]) {
    this.passes = passes
    this.group.matrixAutoUpdate = false
  }

  /** Adds a stroke, or replaces the one with this id. One without any ink is removed. */
  set(id: string, ink: InkBuffer) {
    // Else every stroke that is replaced in a nearly full page would move all the others in it
    if (ink.indexCount > 0 && this.pageOf.get(id)?.replace(id, ink)) return
    this.pageOf.get(id)?.remove(id)
    this.pageOf.delete(id)
    if (ink.indexCount > 0) {
      let entry = this.pages.find(({ page }) => page.add(id, ink))
      if (!entry) {
        entry = this.addPage(Math.max(this.pages.length === 0 ? FIRST_PAGE : FURTHER_PAGE, ink.vertexCount))
        entry.page.add(id, ink)
      }
      this.pageOf.set(id, entry.page)
    }
    this.show()
  }

  remove(id: string) {
    const page = this.pageOf.get(id)
    if (!page) return
    page.remove(id)
    this.pageOf.delete(id)
    this.show()
  }

  setOpacity(id: string, opacity: number) {
    this.pageOf.get(id)?.setOpacity(id, opacity)
  }

  /** The materials belong to whoever made them. */
  dispose() {
    this.pages.forEach(entry => this.removePage(entry))
    this.pages = []
    this.pageOf.clear()
  }

  private show() {
    for (const { page, meshes } of this.pages) for (const mesh of meshes) mesh.visible = !page.isEmpty
    // The large ones go when they are empty
    const isUnused = ({ page }: { page: InkPage }) => page.isEmpty && page.capacity > FIRST_PAGE
    if (!this.pages.some(isUnused)) return
    this.pages.filter(isUnused).forEach(entry => this.removePage(entry))
    this.pages = this.pages.filter(entry => !isUnused(entry))
  }

  private addPage(capacity: number) {
    const page = new InkPage(capacity)
    const meshes = this.passes.map(({ material, order }) => {
      const mesh = new THREE.Mesh(page.geometry, material)
      mesh.name = material.name
      mesh.renderOrder = order
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      // Once, to take its place from the parent
      mesh.matrixWorldNeedsUpdate = true
      mesh.raycast = () => {}
      return mesh
    })
    this.group.add(...meshes)
    const entry = { page, meshes }
    this.pages.push(entry)
    return entry
  }

  private removePage({ page, meshes }: { page: InkPage; meshes: THREE.Mesh[] }) {
    this.group.remove(...meshes)
    page.dispose()
  }
}

/** Fits the thin dark rim of the finished drawings. */
const RIM = { reach: 1.4, opacity: 0.62 }
/** What moves and goes away by itself is thinner and glows, so that nobody takes it for a drawing. */
const LIVE_WIDTH_PX = 9

export const createDrawingPasses = (uniforms: InkUniforms): Pass[] => [
  { material: createInkMaterial('hidden', uniforms, { opacity: 0.25, isDashed: true }), order: DRAW_ORDER.hiddenInk },
  { material: createInkMaterial('rim', uniforms, RIM), order: DRAW_ORDER.rim },
  { material: createInkMaterial('ink', uniforms), order: DRAW_ORDER.ink },
]

export const createSelectionPasses = (uniforms: InkUniforms): Pass[] => [
  {
    material: createInkMaterial('glow', uniforms, { reach: 8, color: '#ffffff', opacity: 0.95 }),
    order: DRAW_ORDER.selection,
  },
]

/** Thin lines about people: their pointers and cameras. */
export const createPresencePasses = (uniforms: InkUniforms): Pass[] =>
  [
    createInkMaterial('hidden', uniforms, { opacity: 0.35, maxWidth: 3, isOverPlayers: true }),
    createInkMaterial('rim', uniforms, { reach: 1.2, opacity: 0.5, maxWidth: 3 }),
    createInkMaterial('ink', uniforms, { maxWidth: 3 }),
  ].map((material, i) => ({ material, order: DRAW_ORDER.people + i * 0.1 }))

export const createLivePasses = (uniforms: InkUniforms): Pass[] =>
  [
    createInkMaterial('hidden', uniforms, { opacity: 0.45, maxWidth: LIVE_WIDTH_PX, isOverPlayers: true }),
    createInkMaterial('glow', uniforms, { reach: 9, opacity: 0.3, maxWidth: LIVE_WIDTH_PX }),
    createInkMaterial('ink', uniforms, { maxWidth: LIVE_WIDTH_PX }),
  ].map((material, i) => ({ material, order: DRAW_ORDER.live + i * 0.1 }))
