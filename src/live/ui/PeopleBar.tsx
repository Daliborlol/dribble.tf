import { memo } from 'react'

import { useViewport } from '@highlander/hud/responsive'
import { HUD_LAYOUT } from '@highlander/objectives/layout'
import { UIPanelType } from '@constants/types'
import { toggleUIPanelAction } from '@zus/actions'

import { followPerson, stopFollowing } from '../follow'
import { useLive } from '../store'
import { Avatar } from './Avatar'
import { describePerson } from './people'

const AVATAR_PX = 36
const MAX_AVATARS = 8

/** Opens the panel with everyone, for those the bar has no room for. */
const showEveryone = () => {
  for (const name of Object.values(UIPanelType)) toggleUIPanelAction(name, name === UIPanelType.SESSION)
}

/** Everyone else, top right beside the objective HUD. A click follows. */
export const PeopleBar = memo(() => {
  const people = useLive(state => state.people)
  const selfId = useLive(state => state.selfId)
  const room = useLive(state => state.room)
  const followingId = useLive(state => state.followingId)
  const { w } = useViewport()

  const rank = (id: string) => (id === followingId ? 0 : id === room?.driverId ? 1 : id === room?.hostId ? 2 : 3)
  const others = people.filter(({ id }) => id !== selfId).sort((a, b) => rank(a.id) - rank(b.id))

  const free = (w - HUD_LAYOUT.objectiveWidth) / 2 - 24
  const slots = Math.min(MAX_AVATARS, Math.max(1, Math.floor(free / AVATAR_PX)))
  const shown = others.length <= slots ? others : others.slice(0, slots - 1)
  const rest = others.length - shown.length

  const chip =
    'flex h-[28px] items-center justify-center rounded-full bg-black/70 px-2 text-[13px] font-semibold transition-colors hover:bg-white hover:text-black'

  return (
    <div className="pointer-events-auto flex items-center gap-[8px]" role="group" aria-label="People in the session">
      {others.length === 0 && (
        <button type="button" className={chip} onClick={showEveryone}>
          Only you here
        </button>
      )}

      {shown.map(person => {
        const isFollowed = person.id === followingId
        const facts = describePerson(person, room, people).join(', ')
        const action = isFollowed ? 'Stop following' : 'Follow'
        return (
          <button
            key={person.id}
            type="button"
            className="relative rounded-full transition-transform hover:scale-110 touch:before:absolute touch:before:-inset-[4px]"
            aria-label={`${action} ${person.name}`}
            aria-pressed={isFollowed}
            title={`${person.name}${facts ? `\n${facts}` : ''}\n${isFollowed ? 'Click to stop following' : 'Click to follow'}`}
            onClick={() => (isFollowed ? stopFollowing() : followPerson(person.id))}
          >
            <Avatar person={person} isDriver={person.id === room?.driverId} isFollowed={isFollowed} />
          </button>
        )
      })}

      {rest > 0 && (
        <button
          type="button"
          className={chip}
          aria-label={`${rest} more in the session`}
          title="Show everyone"
          onClick={showEveryone}
        >
          +{rest}
        </button>
      )}
    </div>
  )
})
