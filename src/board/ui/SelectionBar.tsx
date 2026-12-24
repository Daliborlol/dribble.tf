import { ClockIcon, FaTrashIcon, LowerIcon, RaiseIcon } from '@components/Misc/Icons'
import { isInSession, useLive } from '@live/store'

import { canChange, putElement } from '../edit'
import { useBoard } from '../store'
import { deleteSelected, dropSelectedToFloor, raiseSelected, togglePin } from '../tools/actions'
import { BarButton, BarDivider } from './BarButton'
import { ColorChoice, WidthChoice } from './Choices'

/** For the selected drawing, while no tool is on. */
export const SelectionBar = () => {
  const element = useBoard(({ elements, selectedId }) => (selectedId ? elements.get(selectedId) : undefined))
  const isLive = useLive(isInSession)
  const author = useLive(({ people, selfId }) =>
    element?.by === selfId ? 'You' : people.find(({ id }) => id === element?.by)?.name
  )
  const authorColor = useLive(({ people }) => people.find(({ id }) => id === element?.by)?.color)
  if (!element) return null

  const isSticker = element.kind === 'sticker'

  return (
    <div className="pointer-events-auto flex max-w-[calc(100vw-1rem)] flex-wrap items-center justify-center rounded-2xl bg-black/80 px-1.5 py-1">
      {isLive && (
        <div className="mx-2 flex min-w-0 items-center gap-1.5 text-[13px] max-md:w-full max-md:justify-center max-md:py-1">
          <span
            className="h-[9px] w-[9px] shrink-0 rounded-full bg-white/30"
            style={{ backgroundColor: authorColor }}
          />
          <span className="max-w-[9rem] truncate" title={author}>
            {author ?? 'Someone who left'}
          </span>
        </div>
      )}

      {canChange(element) && (
        <>
          {!isSticker && (
            <>
              <ColorChoice value={element.color} onChange={color => putElement({ ...element, color })} />
              {element.kind === 'stroke' && (
                <WidthChoice value={element.width} onChange={width => putElement({ ...element, width })} />
              )}
              <span className="max-md:hidden">
                <BarDivider />
              </span>
            </>
          )}
          <BarButton
            label={element.moment ? 'Pinned to its moment' : 'Pin to this moment'}
            shortcut="Y"
            hint="It shows only around that time."
            isActive={!!element.moment}
            onClick={togglePin}
          >
            <ClockIcon />
          </BarButton>
          <BarButton label="Drop to the floor" onClick={dropSelectedToFloor}>
            <LowerIcon />
          </BarButton>
          <BarButton label="Raise a storey" onClick={raiseSelected}>
            <RaiseIcon />
          </BarButton>
          <BarButton label="Delete" shortcut="Delete" onClick={deleteSelected}>
            <FaTrashIcon className="h-[14px] w-[14px]" />
          </BarButton>
        </>
      )}
    </div>
  )
}
