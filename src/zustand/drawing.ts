import { DEFAULT_BRUSH_COLOR, DEFAULT_BRUSH_RADIUS } from '@constants/drawing'
import { StickerDefinition } from '@constants/types'

export type StickerDragKind = 'create' | 'move'

export type StickerDragState = {
  active: boolean
  kind?: StickerDragKind
  stickerId?: string
  sticker?: StickerDefinition
  screenX: number
  screenY: number
}

/** The flat brush and the sticker palette. The board has its own store (src/board/store.ts), the stickers on it too. */
export type DrawingState = {
  brushColor: string
  brushRadius: number
  stickersPanelOpen: boolean
  stickerDrag: StickerDragState
}

export function createInitialStickerDragState(): StickerDragState {
  return {
    active: false,
    kind: undefined,
    stickerId: undefined,
    sticker: undefined,
    screenX: 0,
    screenY: 0,
  }
}

export function createInitialDrawingState(): DrawingState {
  return {
    brushColor: DEFAULT_BRUSH_COLOR,
    brushRadius: DEFAULT_BRUSH_RADIUS,
    stickersPanelOpen: false,
    stickerDrag: createInitialStickerDragState(),
  }
}
