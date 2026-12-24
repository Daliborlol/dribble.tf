import { useEffect, useState } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'

import {
  ClockIcon,
  CloseIcon,
  FaRedoIcon,
  FaTrashIcon,
  FaUndoIcon,
  FileIcon,
  FloorIcon,
  RoofIcon,
  StickerToolIcon,
  SurfaceIcon,
} from '@components/Misc/Icons'
import { ActionNote } from '@components/UI/ActionNote'
import { useIsMobile } from '@utils/hooks'
import { isTouchScreen } from '@utils/misc'
import { cn } from '@utils/styling'
import { useHlSetting } from '@highlander/extras/hooks'
import { POV_HUD_RAISE_BELOW, useViewport } from '@highlander/hud/responsive'
import { ControlsMode } from '@constants/types'
import { setStickersPanelOpenAction } from '@zus/actions'
import { useInstance, useStore } from '@zus/store'

import { clearOwn } from '../edit'
import { useBoard } from '../store'
import { closeDrawing, deepenCut, selectTool, toggleDepth, togglePin } from '../tools/actions'
import { clearGlass, redo, undo, useClearable } from './actions'
import { BarButton, BarDivider } from './BarButton'
import { BarNotes, type BarMenu } from './BarNotes'
import { ColorChoice, WidthChoice } from './Choices'
import { useIsBarCompact } from './layout'
import { PhoneBar } from './PhoneBar'
import { SelectionBar } from './SelectionBar'
import { TOOL_USES, TOOLS } from './tools'

const useIsBesideWeapon = () => {
  const { w } = useViewport()
  const isPov = useStore(state => state.scene.controls.mode === ControlsMode.POV)
  const isHighlander = useHlSetting<boolean>('enabled')
  return w < POV_HUD_RAISE_BELOW && isPov && isHighlander
}

/** The bar with the drawing tools above the playback bar, or the one for the selected drawing. */
export const DrawBar = () => {
  const isOpen = useBoard(state => state.isOpen)
  const hasSelection = useBoard(state => state.selectedId !== undefined)
  const blocked = useBoard(state => (state.isOpen ? state.blocked : null))
  const isMobile = useIsMobile()
  const isCompact = useIsBarCompact()
  // Below 1024 px of width the weapon panel of the POV stands above the playback bar on the right
  const isBesideWeapon = useIsBesideWeapon() && !isCompact
  const hasDemo = useInstance(state => !!state.parsedDemo)
  // The palette stands in the place of the bar and has buttons of its own for the selected sticker
  const isPaletteOpen = useStore(state => state.drawing.stickersPanelOpen)
  const [menu, setMenu] = useState<BarMenu>(null)

  useEffect(() => {
    if (!isOpen) setMenu(null)
  }, [isOpen])

  return (
    <Tooltip.Provider delayDuration={400} skipDelayDuration={200}>
      <div
        className={cn(
          'ui-layer items-end justify-center',
          // Above the playback bar. On phones the bar takes its place, above the players of a demo.
          !isOpen && isCompact
            ? 'mb-[10.5rem]'
            : !isCompact
              ? 'mb-40'
              : isMobile && hasDemo
                ? 'mb-[2.75rem]'
                : // on its side, a phone has the player columns to both of its sides, the left one further in
                  'mb-2 md:ml-[64px]',
          isBesideWeapon && 'mr-[236px] justify-end'
        )}
      >
        <div className="pointer-events-none flex flex-col items-center gap-1.5">
          {/* Above the notes below, however many rows they take. Those say themselves why one cannot draw. */}
          <ActionNote except={blocked} />
          <BarNotes menu={menu} onCloseMenu={() => setMenu(null)} />
          {isOpen ? (
            isCompact ? (
              <PhoneBar onMenu={setMenu} />
            ) : (
              <ToolBar menu={menu} onMenu={setMenu} />
            )
          ) : (
            hasSelection && !isPaletteOpen && <SelectionBar />
          )}
        </div>
      </div>
    </Tooltip.Provider>
  )
}

const ToolBar = ({ menu, onMenu }: { menu: BarMenu; onMenu: (menu: BarMenu) => void }) => {
  const tool = useBoard(state => state.tool)
  const canUndo = useBoard(state => state.canUndo)
  const canRedo = useBoard(state => state.canRedo)
  const isGlass = tool === 'screen'

  return (
    <div
      className={cn('pointer-events-auto rounded-2xl bg-black/80 p-1.5', isTouchScreen() ? 'w-[526px]' : 'w-[466px]')}
      role="toolbar"
      aria-label="Drawing"
    >
      <div className="flex items-center">
        {TOOLS.map(({ tool: option, label, key, hint, Icon }) => (
          <BarButton
            key={option}
            label={label}
            shortcut={key}
            hint={hint}
            isActive={tool === option}
            onClick={() => selectTool(option)}
          >
            <Icon />
          </BarButton>
        ))}
        {/* The palette opens in the place of this bar */}
        <BarButton label="Stickers" shortcut="G" onClick={() => setStickersPanelOpenAction(true)}>
          <StickerToolIcon className="h-[17px] w-[17px]" />
        </BarButton>

        <BarButton label="Undo" shortcut="Z" className="ml-auto" disabled={!canUndo && !isGlass} onClick={undo}>
          <FaUndoIcon className="h-[13px] w-[13px]" />
        </BarButton>
        <BarButton label="Redo" shortcut="Shift + Z" disabled={!canRedo || isGlass} onClick={redo}>
          <FaRedoIcon className="h-[13px] w-[13px]" />
        </BarButton>
        <BarDivider />
        <BarButton label="Stop drawing" shortcut="F" className="text-white/60" onClick={closeDrawing}>
          <CloseIcon />
        </BarButton>
      </div>

      <ToolOptions menu={menu} onMenu={onMenu} />
    </div>
  )
}

const ToolOptions = ({ menu, onMenu }: { menu: BarMenu; onMenu: (menu: BarMenu) => void }) => {
  const tool = useBoard(state => state.tool)
  const color = useBoard(state => state.color)
  const width = useBoard(state => state.width)
  const depth = useBoard(state => state.depth)
  const isPinning = useBoard(state => state.isPinning)
  const isCut = useBoard(state => state.cut !== null)
  const clearable = useClearable()

  const uses = TOOL_USES[tool]
  const isGlass = tool === 'screen'
  const hint = Object.keys(uses).length === 0 && TOOLS.find(option => option.tool === tool)?.hint

  const clear = () => {
    if (isGlass) clearGlass()
    else if (clearable === 'all') onMenu(menu === 'clear' ? null : 'clear')
    else clearOwn()
  }

  return (
    <div className="mt-1 flex flex-wrap items-center border-t border-white/10 pt-1">
      {hint && <div className="px-2 text-[13px] text-white/70">{hint}</div>}
      {uses.color && <ColorChoice value={color} onChange={next => useBoard.setState({ color: next })} />}
      {uses.width && (
        <>
          <BarDivider />
          <WidthChoice value={width} onChange={next => useBoard.setState({ width: next })} />
        </>
      )}
      {(uses.depth || uses.pin) && <BarDivider />}
      {uses.depth && (
        <BarButton
          label={depth === 'floor' ? 'Follows the floor' : 'Sticks to what you see'}
          shortcut="L"
          hint={
            depth === 'floor'
              ? 'Through doors and under roofs. Click to draw on walls and roofs.'
              : 'Walls and roofs too. Click to follow the floor.'
          }
          className="w-auto gap-1 px-1.5"
          onClick={toggleDepth}
        >
          {depth === 'floor' ? <FloorIcon /> : <SurfaceIcon />}
          <span className="w-[46px] text-left text-[13px]">{depth === 'floor' ? 'Floor' : 'Surface'}</span>
        </BarButton>
      )}
      {uses.pin && (
        <BarButton
          label={isPinning ? 'Pinning to the moment' : 'Pin to the moment'}
          shortcut="Y"
          hint="Drawings show only around the time they were drawn at."
          isActive={isPinning}
          onClick={togglePin}
        >
          <ClockIcon />
        </BarButton>
      )}

      <div className="ml-auto flex items-center">
        {!isGlass && (
          <BarButton
            label="Look into a building"
            shortcut="J"
            hint="Opens the storey under the pointer, or in the middle of the screen. Again for the next one below."
            className={cn(isCut && 'bg-white/20')}
            onClick={deepenCut}
          >
            <RoofIcon />
          </BarButton>
        )}
        <BarButton
          label={isGlass ? 'Clear the glass' : clearable === 'all' ? 'Clear ...' : 'Clear my drawings'}
          isExpanded={menu === 'clear' || undefined}
          disabled={!isGlass && clearable === 'nothing'}
          onClick={clear}
        >
          <FaTrashIcon className="h-[14px] w-[14px]" />
        </BarButton>
        {!isGlass && (
          <BarButton
            label="Save or load the drawings"
            isExpanded={menu === 'file' || undefined}
            onClick={() => onMenu(menu === 'file' ? null : 'file')}
          >
            <FileIcon />
          </BarButton>
        )}
      </div>
    </div>
  )
}

export default DrawBar
