import { IoMdPlayIcon } from '@components/Misc/Icons'
import { cn } from '@utils/styling'

import type { Person } from '../shared/protocol'
import { initialsOf, inkOn } from './people'

const RING = 2 * Math.PI * 15

/** How far someone's viewer is with the demo; without a number the ring turns. */
const LoadRing = ({ progress }: { progress?: number }) => (
  <svg
    className={cn('absolute -inset-[3px] -rotate-90', progress === undefined && 'animate-spin')}
    viewBox="0 0 34 34"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="17" cy="17" r="15" stroke="#000" strokeOpacity="0.6" strokeWidth="3" />
    <circle
      cx="17"
      cy="17"
      r="15"
      stroke="#fff"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeDasharray={`${(RING * Math.max(4, progress ?? 25)) / 100} ${RING}`}
    />
  </svg>
)

/** Someone's initials in their colour. */
export const Avatar = ({
  person: { name, color, load, synced },
  isDriver,
  isFollowed,
}: {
  person: Person
  isDriver?: boolean
  isFollowed?: boolean
}) => {
  const initials = initialsOf(name)
  return (
    <span
      className={cn(
        'relative flex h-[28px] w-[28px] shrink-0 select-none items-center justify-center rounded-full text-[12px] font-bold leading-none',
        isFollowed && 'outline outline-2 outline-offset-2 outline-white'
      )}
      style={{ backgroundColor: color, color: inkOn(color) }}
    >
      <span className={cn(!synced && 'opacity-50')}>{initials}</span>
      {load.state === 'loading' && <LoadRing progress={load.progress} />}
      {load.state === 'failed' && (
        <span className="absolute -right-[4px] -top-[4px] flex h-[13px] w-[13px] items-center justify-center rounded-full bg-red-500 text-[10px] font-black text-white">
          !
        </span>
      )}
      {isDriver && (
        <span className="absolute -bottom-[4px] -right-[4px] flex h-[14px] w-[14px] items-center justify-center rounded-full border border-black/70 bg-white text-[8px] text-black">
          <IoMdPlayIcon />
        </span>
      )}
    </span>
  )
}
