import type { StrokeWidth } from '@live/shared/board'
import { selectSelf, useLive } from '@live/store'
import { isTouchScreen } from '@utils/misc'
import { cn } from '@utils/styling'

import { DEFAULT_COLOR, drawingColors, WIDTHS } from './tools'

export const useOwnColor = () => useLive(state => selectSelf(state)?.color) ?? DEFAULT_COLOR

/** The colours to draw with, and the one in use when it is none of them. */
export const ColorChoice = ({
  value,
  onChange,
  isLarge = isTouchScreen(),
}: {
  value: string
  onChange: (color: string) => void
  isLarge?: boolean
}) => {
  const colors = drawingColors(useOwnColor())
  const all = colors.some(({ color }) => color === value)
    ? colors
    : [...colors, { color: value, label: 'Other colour' }]

  return (
    <div className="flex shrink-0" role="group" aria-label="Colour">
      {all.map(({ color, label }) => (
        <button
          key={color}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={color === value}
          className={cn(
            'group/color flex items-center justify-center',
            isLarge ? 'h-[40px] w-[32px]' : 'h-[30px] w-[22px]'
          )}
          onClick={() => onChange(color)}
        >
          <span
            className={cn(
              'rounded-full border border-white/30 transition-transform group-hover/color:scale-110',
              isLarge ? 'h-[22px] w-[22px]' : 'h-[15px] w-[15px]',
              color === value && 'outline outline-2 outline-offset-2 outline-white'
            )}
            style={{ backgroundColor: color }}
          />
        </button>
      ))}
    </div>
  )
}

export const WidthChoice = ({
  value,
  onChange,
  isLarge = isTouchScreen(),
}: {
  value: StrokeWidth
  onChange: (width: StrokeWidth) => void
  isLarge?: boolean
}) => (
  <div className="flex shrink-0" role="group" aria-label="Width">
    {WIDTHS.map(({ width, label, px }) => (
      <button
        key={width}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={width === value}
        className={cn(
          'flex items-center justify-center rounded-lg transition-colors hover:bg-white/15',
          isLarge ? 'h-[40px] w-[36px]' : 'h-[30px] w-[25px]',
          width === value && 'bg-white/20'
        )}
        onClick={() => onChange(width)}
      >
        <span className="w-[15px] rounded-full bg-white" style={{ height: px }} />
      </button>
    ))}
  </div>
)
