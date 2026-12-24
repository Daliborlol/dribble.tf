import { useRef, type ReactNode } from 'react'

import { CloseIcon, LowerIcon, RaiseIcon, RoofIcon } from '@components/Misc/Icons'
import { cn } from '@utils/styling'

import { openBoardFile, saveBoardFile } from '../boardFile'
import { clearAll, clearOwn } from '../edit'
import { useBoard } from '../store'
import { clearCut, moveCut, setTraceSeconds } from '../tools/actions'
import { useClearable } from './actions'

export type BarMenu = 'clear' | 'file' | null

const CUT_STEP = 32
const TRACE_SECONDS = [5, 10, 20] as const

const Note = ({ children, className, role }: { children: ReactNode; className?: string; role?: string }) => (
  <div
    role={role}
    className={cn(
      'pointer-events-auto flex min-h-[28px] items-center gap-1 rounded-full bg-black/80 px-3 text-[13px] leading-tight touch:min-h-[40px]',
      className
    )}
  >
    {children}
  </div>
)

const NoteButton = ({
  label,
  isActive,
  className,
  onClick,
  children,
}: {
  /** For buttons that show only an icon. */
  label?: string
  isActive?: boolean
  className?: string
  onClick: () => void
  children: ReactNode
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    aria-pressed={isActive}
    className={cn(
      'inline-flex h-[22px] min-w-[22px] items-center justify-center whitespace-nowrap rounded-full px-1.5 transition-colors hover:bg-white/20 touch:h-[36px] touch:min-w-[36px] touch:px-[9px]',
      isActive && 'bg-white text-black hover:bg-white',
      className
    )}
    onClick={onClick}
  >
    {children}
  </button>
)

/** Rows of their own above the bar for what is there only at times. */
export const BarNotes = ({ menu, onCloseMenu }: { menu: BarMenu; onCloseMenu: () => void }) => {
  const blocked = useBoard(state => (state.isOpen ? state.blocked : null))
  // While someone's view is followed, the hole on screen is theirs
  const cutHeight = useBoard(({ cut, followedCut }) => (cut && followedCut === undefined ? Math.round(cut.z) : null))
  const traceSeconds = useBoard(state => (state.isOpen && state.tool === 'arrow' ? state.traceSeconds : undefined))
  const clearable = useClearable()
  const fileInput = useRef<HTMLInputElement>(null)

  const clear = (action: () => void) => {
    action()
    onCloseMenu()
  }

  return (
    <div className="flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center justify-center gap-1.5">
      {blocked && (
        <Note role="status" className="text-amber-200">
          {blocked}
        </Note>
      )}

      {cutHeight !== null && (
        <Note className="pr-1">
          <RoofIcon className="mr-0.5" />
          <span title="Everything above this height is cut away here">
            Open above <span className="tabular-nums">{cutHeight}</span>
          </span>
          <NoteButton label="Cut lower" onClick={() => moveCut(-CUT_STEP)}>
            <LowerIcon />
          </NoteButton>
          <NoteButton label="Cut higher" onClick={() => moveCut(CUT_STEP)}>
            <RaiseIcon />
          </NoteButton>
          <NoteButton label="Close the roof" onClick={clearCut}>
            <CloseIcon />
          </NoteButton>
        </Note>
      )}

      {traceSeconds !== undefined && (
        <Note className="pr-1">
          <span className="mr-1">Trace the last</span>
          {TRACE_SECONDS.map(seconds => (
            <NoteButton key={seconds} isActive={seconds === traceSeconds} onClick={() => setTraceSeconds(seconds)}>
              {seconds} s
            </NoteButton>
          ))}
        </Note>
      )}

      {menu === 'clear' && (
        <Note className="pr-1">
          <span className="mr-1">Clear</span>
          <NoteButton className="bg-white/10" onClick={() => clear(clearOwn)}>
            Mine
          </NoteButton>
          <NoteButton
            className={cn('bg-red-500/30 text-red-100 hover:bg-red-500/50', clearable !== 'all' && 'hidden')}
            onClick={() => clear(clearAll)}
          >
            Everything
          </NoteButton>
          <NoteButton label="Cancel" onClick={onCloseMenu}>
            <CloseIcon />
          </NoteButton>
        </Note>
      )}

      {menu === 'file' && (
        <Note className="px-1">
          <NoteButton onClick={saveBoardFile}>Save to a file</NoteButton>
          <NoteButton onClick={() => fileInput.current?.click()}>Load a file</NoteButton>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={({ target }) => {
              const [file] = target.files ?? []
              if (file) void openBoardFile(file)
              target.value = '' // so that the same file can be picked again
              onCloseMenu()
            }}
          />
          <NoteButton label="Close" onClick={onCloseMenu}>
            <CloseIcon />
          </NoteButton>
        </Note>
      )}
    </div>
  )
}
