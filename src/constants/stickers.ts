import { CLASS_ORDER_MAP } from './mappings'
import { StickerDefinition, StickerSymbol, StickerTeam } from './types'

export const STICKER_TEAM_COLORS: Record<StickerTeam, string> = {
  red: '#cf4a2e',
  blue: '#5885a2',
}

export const STICKER_SYMBOL_COLORS: Record<StickerSymbol, string> = {
  [StickerSymbol.A]: '#7b61ff',
  [StickerSymbol.B]: '#3b82f6',
  [StickerSymbol.C]: '#f59e0b',
  [StickerSymbol.GREEN_TICK]: '#2aa65a',
  [StickerSymbol.RED_X]: '#d84a45',
}

export const getStickerColor = (sticker: StickerDefinition): string =>
  sticker.kind === 'class'
    ? STICKER_TEAM_COLORS[sticker.team]
    : STICKER_SYMBOL_COLORS[sticker.symbol]

export const STICKER_CLASS_IDS = Object.entries(CLASS_ORDER_MAP)
  .filter(([classId]) => classId !== '0')
  .sort(([, leftOrder], [, rightOrder]) => leftOrder - rightOrder)
  .map(([classId]) => Number(classId))

export function isSameStickerDefinition(
  left?: StickerDefinition,
  right?: StickerDefinition
): boolean {
  if (!left || !right || left.kind !== right.kind) return false

  if (left.kind === 'class' && right.kind === 'class') {
    return left.classId === right.classId && left.team === right.team
  }

  return left.kind === 'symbol' && right.kind === 'symbol' && left.symbol === right.symbol
}
