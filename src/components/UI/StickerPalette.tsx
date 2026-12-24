import { useEffect } from 'react'

import { ClassIcon } from '@components/UI/ClassIcon'
import { FaRedoIcon, FaTrashIcon, FaUndoIcon } from '@components/Misc/Icons'

import { canChange, redoBoard, undoBoard } from '@board/edit'
import { boardMapOf } from '@board/scene'
import { useBoard } from '@board/store'
import { closeDrawing, deleteSelected } from '@board/tools/actions'
import { useStore } from '@zus/store'
import { clearStickersAction, setStickersPanelOpenAction, startStickerDragAction } from '@zus/actions'
import { STICKER_CLASS_IDS, isSameStickerDefinition } from '@constants/stickers'
import {
  StickerDefinition,
  StickerSymbol,
  StickerTeam,
  SymbolStickerDefinition,
} from '@constants/types'
import { cn } from '@utils/styling'

const STICKER_TEAM_STYLES: Record<StickerTeam, string> = {
  red: 'bg-[#cf4a2e]/20 border-[#cf4a2e]/70 hover:bg-[#cf4a2e]/30',
  blue: 'bg-[#5885a2]/20 border-[#5885a2]/70 hover:bg-[#5885a2]/30',
}

const SYMBOL_STICKERS: {
  sticker: SymbolStickerDefinition
  buttonClassName: string
  label: string
}[] = [
  {
    sticker: { kind: 'symbol', symbol: StickerSymbol.A },
    buttonClassName: 'bg-[#7b61ff]/20 border-[#7b61ff]/70 hover:bg-[#7b61ff]/30',
    label: 'A',
  },
  {
    sticker: { kind: 'symbol', symbol: StickerSymbol.B },
    buttonClassName: 'bg-[#3b82f6]/20 border-[#3b82f6]/70 hover:bg-[#3b82f6]/30',
    label: 'B',
  },
  {
    sticker: { kind: 'symbol', symbol: StickerSymbol.C },
    buttonClassName: 'bg-[#f59e0b]/20 border-[#f59e0b]/70 hover:bg-[#f59e0b]/30',
    label: 'C',
  },
  {
    sticker: { kind: 'symbol', symbol: StickerSymbol.GREEN_TICK },
    buttonClassName: 'bg-[#2aa65a]/20 border-[#2aa65a]/70 hover:bg-[#2aa65a]/30',
    label: 'green tick',
  },
  {
    sticker: { kind: 'symbol', symbol: StickerSymbol.RED_X },
    buttonClassName: 'bg-[#d84a45]/20 border-[#d84a45]/70 hover:bg-[#d84a45]/30',
    label: 'red X',
  },
]

export const StickerPalette = () => {
  const canUndo = useBoard(state => state.canUndo)
  const canRedo = useBoard(state => state.canRedo)
  const map = useStore(state => boardMapOf(state.scene.map))
  const hasOwnStickers = useBoard(({ elements }) => {
    for (const element of elements.values()) {
      if (element.kind === 'sticker' && element.map === map && canChange(element)) return true
    }
    return false
  })
  const hasSelection = useBoard(
    ({ elements, selectedId }) => !!selectedId && elements.get(selectedId)?.kind === 'sticker'
  )
  const blocked = useBoard(state => state.blocked)
  const stickerDrag = useStore(state => state.drawing.stickerDrag)

  // The palette is in the place of the drawing bar, and stickers are dragged with the button that a tool would have
  useEffect(() => {
    closeDrawing()
    return useBoard.subscribe(state => {
      if (state.isOpen) setStickersPanelOpenAction(false)
    })
  }, [])

  const handleStartStickerDrag =
    (sticker: StickerDefinition) => (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || blocked) return

      event.preventDefault()

      startStickerDragAction({
        kind: 'create',
        sticker,
        screenX: event.clientX,
        screenY: event.clientY,
      })
    }

  const actionButtonClass = (enabled: boolean = true) =>
    cn(
      'inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/10 text-white transition-all',
      enabled ? 'hover:scale-105 hover:bg-white/20' : 'cursor-default opacity-40'
    )

  return (
    <div
      data-sticker-panel="true"
      className="w-auto rounded-[28px] border border-white/10 bg-black/75 p-4 text-white shadow-[0_24px_80px_rgba(0,0,0,0.45)] backdrop-blur"
    >
      <div className="grid gap-3">
        {(['blue', 'red'] as StickerTeam[]).map(team => (
          <div key={`sticker-palette-${team}`} className="flex flex-nowrap gap-2">
            {STICKER_CLASS_IDS.map(classId => {
              const sticker: StickerDefinition = { kind: 'class', classId, team }
              const isDraggingThisSticker =
                stickerDrag.active &&
                stickerDrag.kind === 'create' &&
                isSameStickerDefinition(stickerDrag.sticker, sticker)

              return (
                <button
                  key={`sticker-palette-${team}-${classId}`}
                  className={cn(
                    'cursor-grab touch-none rounded-full border p-2 transition-all hover:scale-105 active:scale-95',
                    STICKER_TEAM_STYLES[team],
                    isDraggingThisSticker && 'scale-105 cursor-grabbing border-white bg-white/20'
                  )}
                  onPointerDown={handleStartStickerDrag(sticker)}
                  aria-label={`Drag ${team} class ${classId} sticker`}
                >
                  <ClassIcon classId={classId} size={22} />
                </button>
              )
            })}
          </div>
        ))}

        <div className="flex flex-nowrap justify-start gap-2 border-t border-white/10 pt-3">
          {SYMBOL_STICKERS.map(({ sticker, buttonClassName, label }) => {
            const isDraggingThisSticker =
              stickerDrag.active &&
              stickerDrag.kind === 'create' &&
              isSameStickerDefinition(stickerDrag.sticker, sticker)

            return (
              <button
                key={`sticker-palette-${sticker.symbol}`}
                className={cn(
                  'inline-flex h-[38px] w-[38px] cursor-grab touch-none items-center justify-center self-start rounded-full border p-2 transition-all hover:scale-105 active:scale-95',
                  buttonClassName,
                  isDraggingThisSticker && 'scale-105 cursor-grabbing border-white bg-white/20'
                )}
                onPointerDown={handleStartStickerDrag(sticker)}
                aria-label={`Drag ${label} sticker`}
              >
                <StickerSymbolIcon symbol={sticker.symbol} className="h-[22px] w-[22px]" />
              </button>
            )
          })}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        {blocked ? (
          <div className="text-left text-xs text-amber-200">{blocked}</div>
        ) : (
          <div className="text-left text-xs uppercase tracking-[0.1em] text-white/60">
            Drag & drop onto scene
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            className={actionButtonClass(canUndo)}
            onClick={() => undoBoard()}
            disabled={!canUndo}
            aria-label="Undo"
          >
            <FaUndoIcon />
          </button>

          <button
            className={actionButtonClass(canRedo)}
            onClick={() => redoBoard()}
            disabled={!canRedo}
            aria-label="Redo"
          >
            <FaRedoIcon />
          </button>

          <button
            className={actionButtonClass(hasSelection)}
            onClick={() => deleteSelected()}
            disabled={!hasSelection}
            aria-label="Delete selected sticker"
          >
            <FaTrashIcon className="h-4 w-4" />
          </button>

          <button
            className={cn(
              'rounded-full border border-white/10 px-4 py-2 text-sm font-semibold transition-all',
              hasOwnStickers
                ? 'bg-white/10 hover:bg-white/20'
                : 'cursor-default bg-white/5 opacity-40'
            )}
            onClick={() => clearStickersAction()}
            disabled={!hasOwnStickers}
          >
            Clear
          </button>
        </div>
      </div>
    </div>
  )
}

const StickerSymbolIcon = ({
  symbol,
  className,
}: {
  symbol: StickerSymbol
  className?: string
}) => {
  if (symbol === StickerSymbol.A || symbol === StickerSymbol.B || symbol === StickerSymbol.C) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <text
          x="12"
          y="16"
          fill="currentColor"
          fontSize="13"
          fontWeight="700"
          textAnchor="middle"
          fontFamily="Arial, sans-serif"
        >
          {symbol.toUpperCase()}
        </text>
      </svg>
    )
  }

  if (symbol === StickerSymbol.GREEN_TICK) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M5 12.5 9.5 17 19 7.5"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  )
}
