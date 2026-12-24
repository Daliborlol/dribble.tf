import type { ReactNode } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'

import { isTouchScreen } from '@utils/misc'
import { cn } from '@utils/styling'

// In px: between 768 and 1023 px of width a rem shrinks to as little as 11 px
export const buttonSize = () => (isTouchScreen() ? 'h-[40px] w-[36px]' : 'h-[30px] w-[30px]')

type BarButtonProps = {
  label: string
  shortcut?: string
  /** A second line in the tooltip. */
  hint?: string
  isActive?: boolean
  /** Opens something and says so to screen readers instead of being on or off. */
  isExpanded?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
  children: ReactNode
}

/** A button of the drawing bar with its tooltip. Goes inside a Tooltip.Provider. */
export const BarButton = ({
  label,
  shortcut,
  hint,
  isActive,
  isExpanded,
  disabled,
  className,
  onClick,
  children,
}: BarButtonProps) => (
  <Tooltip.Root>
    <Tooltip.Trigger asChild>
      <button
        type="button"
        aria-label={label}
        aria-pressed={isActive}
        aria-expanded={isExpanded}
        disabled={disabled}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-lg text-[17px] transition-colors hover:bg-white/15',
          buttonSize(),
          (isActive || isExpanded) && 'bg-white text-black hover:bg-white',
          disabled && 'pointer-events-none opacity-30',
          className
        )}
        onClick={onClick}
      >
        {children}
      </button>
    </Tooltip.Trigger>

    <Tooltip.Portal>
      <Tooltip.Content sideOffset={6} className="hud-part">
        <div className="max-w-[240px] rounded-lg bg-pp-panel/90 px-3 py-2 text-center text-sm">
          <div className="font-semibold">
            {label}
            {shortcut && <kbd className="ml-2">{shortcut}</kbd>}
          </div>
          {hint && <div className="mt-0.5 text-white/70">{hint}</div>}
        </div>
        <Tooltip.Arrow className="fill-pp-panel/90" />
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
)

export const BarDivider = () => <div className="mx-1 h-5 w-px shrink-0 bg-white/15" aria-hidden />
