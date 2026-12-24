import { useState, type ReactNode } from 'react'

import {
  ClockIcon,
  FaRedoIcon,
  FaTrashIcon,
  FaUndoIcon,
  FileIcon,
  FloorIcon,
  MoreIcon,
  RoofIcon,
  SurfaceIcon,
} from '@components/Misc/Icons'
import { cn } from '@utils/styling'

import { clearOwn } from '../edit'
import { useBoard, type BoardTool } from '../store'
import { closeDrawing, deepenCut, selectTool, toggleDepth, togglePin } from '../tools/actions'
import { clearGlass, redo, undo, useClearable } from './actions'
import type { BarMenu } from './BarNotes'
import { ColorChoice, WidthChoice } from './Choices'
import { TOOL_USES, TOOLS } from './tools'

const MAIN_TOOLS: BoardTool[] = ['arrow', 'circle', 'pen', 'sightline']
const mainTools = MAIN_TOOLS.map(tool => TOOLS.find(option => option.tool === tool)!)
const otherTools = TOOLS.filter(({ tool }) => !MAIN_TOOLS.includes(tool))

const PhoneButton = ({
  label,
  isActive,
  disabled,
  className,
  onClick,
  children,
}: {
  label: string
  isActive?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
  children: ReactNode
}) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={isActive}
    disabled={disabled}
    className={cn(
      'flex h-[44px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[19px] transition-colors active:bg-white/20',
      isActive && 'bg-white text-black active:bg-white',
      disabled && 'opacity-30',
      className
    )}
    onClick={onClick}
  >
    {children}
  </button>
)

const SheetButton = ({
  label,
  icon,
  isActive,
  disabled,
  onClick,
}: {
  label: string
  icon: ReactNode
  isActive?: boolean
  disabled?: boolean
  onClick: () => void
}) => (
  <button
    type="button"
    aria-pressed={isActive}
    disabled={disabled}
    className={cn(
      'flex min-h-[44px] items-center gap-2 rounded-xl bg-white/10 px-3 text-left text-sm leading-tight active:bg-white/20',
      isActive && 'bg-white text-black active:bg-white',
      disabled && 'opacity-30'
    )}
    onClick={onClick}
  >
    <span className="shrink-0 text-[17px]">{icon}</span>
    {label}
  </button>
)

/** While drawing on a phone: in the place of the playback panel, with everything else behind "More". */
export const PhoneBar = ({ onMenu }: { onMenu: (menu: BarMenu) => void }) => {
  const tool = useBoard(state => state.tool)
  const isCut = useBoard(state => state.cut !== null)
  const canUndo = useBoard(state => state.canUndo)
  const color = useBoard(state => state.color)
  const [isMoreOpen, setIsMoreOpen] = useState(false)

  const pick = (next: BoardTool) => {
    selectTool(next)
    setIsMoreOpen(false)
  }

  const other = otherTools.find(option => option.tool === tool)
  const OtherIcon = other?.Icon

  return (
    <>
      {isMoreOpen && <MoreSheet onPick={pick} onMenu={onMenu} onClose={() => setIsMoreOpen(false)} />}

      <div
        className="pointer-events-auto flex w-[min(100vw-0.75rem,440px)] gap-0.5 rounded-2xl bg-black/85 p-1 md:w-[clamp(290px,100vw-554px,440px)]"
        role="toolbar"
        aria-label="Drawing"
      >
        {mainTools.map(({ tool: option, label, Icon }) => (
          <PhoneButton key={option} label={label} isActive={tool === option} onClick={() => pick(option)}>
            <Icon />
          </PhoneButton>
        ))}
        <PhoneButton
          label="Look into the building in the middle of the screen"
          className={cn(isCut && 'bg-white/20')}
          onClick={deepenCut}
        >
          <RoofIcon />
        </PhoneButton>
        <PhoneButton
          label={other ? `More tools, ${other.label} is on` : 'More tools'}
          isActive={!!other}
          className={cn(isMoreOpen && !other && 'bg-white/20')}
          onClick={() => {
            onMenu(null)
            setIsMoreOpen(!isMoreOpen)
          }}
        >
          {OtherIcon ? <OtherIcon /> : <MoreIcon />}
          {!other && <span className="h-[4px] w-[18px] rounded-full" style={{ backgroundColor: color }} />}
        </PhoneButton>
        <PhoneButton label="Undo" disabled={!canUndo && tool !== 'screen'} onClick={undo}>
          <FaUndoIcon className="h-[15px] w-[15px]" />
        </PhoneButton>
        <PhoneButton label="Stop drawing" className="text-sm font-bold" onClick={closeDrawing}>
          Done
        </PhoneButton>
      </div>
    </>
  )
}

const MoreSheet = ({
  onPick,
  onMenu,
  onClose,
}: {
  onPick: (tool: BoardTool) => void
  onMenu: (menu: BarMenu) => void
  onClose: () => void
}) => {
  const tool = useBoard(state => state.tool)
  const color = useBoard(state => state.color)
  const width = useBoard(state => state.width)
  const depth = useBoard(state => state.depth)
  const isPinning = useBoard(state => state.isPinning)
  const canRedo = useBoard(state => state.canRedo)
  const clearable = useClearable()
  const uses = TOOL_USES[tool]
  const isGlass = tool === 'screen'

  const clear = () => {
    if (isGlass) clearGlass()
    else if (clearable === 'all') onMenu('clear')
    else clearOwn()
    onClose()
  }

  return (
    <div className="pointer-events-auto max-h-[55vh] w-[min(100vw-0.75rem,440px)] overflow-y-auto rounded-2xl bg-black/85 p-3 md:w-[clamp(290px,100vw-554px,440px)]">
      <div className="grid grid-cols-3 gap-1.5">
        {otherTools.map(({ tool: option, label, Icon }) => (
          <SheetButton
            key={option}
            label={label}
            icon={<Icon />}
            isActive={tool === option}
            onClick={() => onPick(option)}
          />
        ))}
      </div>

      {(uses.color || uses.width) && (
        <div className="mt-2 flex flex-wrap items-center justify-between">
          {uses.color && <ColorChoice isLarge value={color} onChange={next => useBoard.setState({ color: next })} />}
          {uses.width && <WidthChoice isLarge value={width} onChange={next => useBoard.setState({ width: next })} />}
        </div>
      )}

      <div className="mt-2 grid grid-cols-2 gap-1.5">
        {uses.depth && (
          <SheetButton
            label={depth === 'floor' ? 'Follows the floor' : 'Walls and roofs too'}
            icon={depth === 'floor' ? <FloorIcon /> : <SurfaceIcon />}
            onClick={toggleDepth}
          />
        )}
        {uses.pin && (
          <SheetButton label="Pin to the moment" icon={<ClockIcon />} isActive={isPinning} onClick={togglePin} />
        )}
        {!isGlass && (
          <SheetButton
            label="Redo"
            icon={<FaRedoIcon className="h-[14px] w-[14px]" />}
            disabled={!canRedo}
            onClick={redo}
          />
        )}
        <SheetButton
          label={isGlass ? 'Clear the glass' : clearable === 'all' ? 'Clear ...' : 'Clear my drawings'}
          icon={<FaTrashIcon className="h-[15px] w-[15px]" />}
          disabled={!isGlass && clearable === 'nothing'}
          onClick={clear}
        />
        {!isGlass && (
          <SheetButton
            label="Save or load"
            icon={<FileIcon />}
            onClick={() => {
              onMenu('file')
              onClose()
            }}
          />
        )}
      </div>
    </div>
  )
}
