import { memo, useEffect, useRef, type ReactNode } from 'react'
import { motion } from 'framer-motion'

import { DEFAULT_COLOR } from '@board/ui/tools'
import { useBoard } from '@board/store'
import { useViewport } from '@highlander/hud/responsive'
import { HUD_LAYOUT } from '@highlander/objectives/layout'
import { cn } from '@utils/styling'

import { followAgain, stopFollowing } from '../follow'
import { syncAgain } from '../playback'
import { answerGather } from '../session'
import { isInSession, selectDriver, selectIsDriver, selectSelf, useLive } from '../store'
import { EndedMessage } from './EndedMessage'
import { InviteDialog } from './InviteDialog'
import { PeopleBar } from './PeopleBar'

// Beside the objective HUD there is room for three rows of 24 to 28 px above the player columns (HUD_LAYOUT.columnTop).
// On narrower screens the notes go to the middle, between the columns and below the objective HUD.
const NARROW_BELOW = 1024
const NARROW_TOP = HUD_LAYOUT.mobileNoticeTop + 36
/** The toolbar moves the left column in, so the middle between the two is right of the screen's. */
const BETWEEN_COLUMNS = 'md:ml-[64px]'
const NOTE_ROWS = 2
/** From here on both notes about the playback and the view fit next to each other. */
const WIDE_FROM = 1600
const GATHER_S = 3
/** On small screens the drawing tools open to where the notes stand, and those must not take their taps. */
const UNDER_THE_HUD = 'z-[1999999999]'
/** The question before one's view moves: over open panels, and also with the HUD hidden. */
const CARD_LAYER = 'hud-keep z-[2000000001]'

const useName = (id: string | undefined) => useLive(({ people }) => people.find(person => person.id === id)?.name)

const Pill = ({ children, className, role }: { children: ReactNode; className?: string; role?: string }) => (
  <div
    role={role}
    className={cn(
      'flex min-h-[24px] max-w-full items-center gap-1.5 rounded-full bg-black/80 px-2.5 text-[13px] leading-tight max-md:min-h-[36px] max-md:px-3.5 max-md:text-sm',
      className
    )}
  >
    {children}
  </div>
)

// On a finger's screen it takes taps 5 px above and below it: larger pills do not fit beside the player columns
const PillButton = ({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) => (
  <button
    type="button"
    title={title}
    className="pointer-events-auto relative flex min-w-0 shrink-0 items-center whitespace-pre rounded-full bg-white/15 px-2 text-[13px] font-semibold leading-[18px] transition-colors hover:bg-white hover:text-black touch:before:absolute touch:before:-inset-y-[5px] touch:before:inset-x-0 max-md:min-h-[28px] max-md:px-3 max-md:text-sm"
    onClick={onClick}
  >
    {children}
  </button>
)

const Name = ({ children }: { children: ReactNode }) => (
  <span className="max-w-[7rem] truncate xl:max-w-[11rem]">{children}</span>
)

/** Whose view this is, or the way back to it. */
const FollowPill = memo(() => {
  const following = useName(useLive(state => state.followingId))
  const left = useName(useLive(state => state.stoppedFollowingId))
  if (following !== undefined) {
    return (
      <Pill className="pr-1">
        <span className="shrink-0">Following</span>
        <Name>{following}</Name>
        <PillButton onClick={stopFollowing}>Stop</PillButton>
      </Pill>
    )
  }
  if (left === undefined) return null
  return (
    <Pill className="px-0.5">
      <PillButton title={`Follow ${left} again`} onClick={followAgain}>
        Rejoin <Name>{left}</Name>
      </PillButton>
    </Pill>
  )
})

/** Playing or searching on one's own, and the way back. */
const PlaybackPill = memo(({ isShort }: { isShort: boolean }) => {
  const driver = useLive(state => selectDriver(state)?.name)
  return (
    <Pill className="pl-1 pr-1">
      {!isShort && <span className="shrink-0 pl-1.5">On your own.</span>}
      <PillButton title="Go on where the others are" onClick={syncAgain}>
        {driver === undefined ? (
          'Back to the others'
        ) : (
          <>
            Back to <Name>{driver}</Name>'s playback
          </>
        )}
      </PillButton>
    </Pill>
  )
})

/** Someone asks everyone to their view; it starts by itself unless one says no. */
const GatherCard = memo(({ by }: { by: string }) => {
  const name = useName(by) ?? 'Someone'
  const color = useLive(({ people }) => people.find(({ id }) => id === by)?.color)
  return (
    <motion.div
      className="pointer-events-auto relative overflow-hidden rounded-2xl bg-[#1c1c1c]/95 px-5 pb-4 pt-3 text-center ring-1 ring-white/15"
      role="alertdialog"
      aria-label={`${name} wants to show you something`}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15 }}
    >
      <div className="text-[15px] font-semibold leading-snug">
        <span className="inline-block max-w-[9rem] truncate align-bottom">{name}</span> wants to show you something
      </div>
      <button
        type="button"
        className="mt-2 rounded-lg bg-white/15 px-4 py-1.5 text-sm font-medium transition-colors hover:bg-white/25 touch:min-h-[44px] touch:px-6"
        onClick={() => answerGather(false)}
      >
        Not now
      </button>
      <motion.div
        className="absolute inset-x-0 bottom-0 h-[3px] origin-left"
        style={{ backgroundColor: color ?? '#fff' }}
        initial={{ scaleX: 1 }}
        animate={{ scaleX: 0 }}
        transition={{ duration: GATHER_S, ease: 'linear' }}
      />
    </motion.div>
  )
})

const Toasts = memo(({ rows }: { rows: number }) => {
  const toasts = useLive(state => state.toasts)
  return (
    <div className="flex max-w-full flex-col items-end gap-1 max-lg:items-center" role="status">
      {toasts.slice(-rows).map(({ id, text, color }) => (
        <Pill key={id} className="rounded-2xl py-[3px]">
          {color && <span className="h-[8px] w-[8px] shrink-0 rounded-full" style={{ backgroundColor: color }} />}
          <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{text}</span>
        </Pill>
      ))}
    </div>
  )
})

/** The people and notes of a running session. */
const SessionHud = memo(() => {
  const isOnline = useLive(state => state.status === 'online')
  const hasFollowPill = useLive(state => state.followingId !== undefined || state.stoppedFollowingId !== undefined)
  const isOnOwnPlayback = useLive(state => !state.isSynced && !selectIsDriver(state) && state.source?.kind === 'demo')
  const gatherBy = useLive(state => state.gather?.by)
  const followedColor = useLive(({ people, followingId }) => people.find(({ id }) => id === followingId)?.color)
  const { w, h } = useViewport()
  const isNarrow = w < NARROW_BELOW
  // On a phone on its side the playback bar begins right below
  const narrowTop = Math.min(NARROW_TOP, h - 190)
  const isPhone = w < 768
  const hasCard = isOnline && gatherBy !== undefined

  const pills = isOnline ? Number(hasFollowPill) + Number(isOnOwnPlayback) : 1
  const pillRows = w >= WIDE_FROM ? Math.min(1, pills) : pills
  const beside = `${Math.floor((w - HUD_LAYOUT.objectiveWidth) / 2 - 24)}px`
  // On phones nothing stands at the sides there, on tablets the player columns do
  const between = isPhone
    ? 'calc(100vw - 24px)'
    : `calc(100vw - ${2 * (HUD_LAYOUT.bluLeft + HUD_LAYOUT.rowWidth + 6)}px)`

  const notes = (
    <>
      {/* The note about the connection, in a layer of its own, stands here */}
      {!isOnline && <div className="h-[24px] max-md:h-[36px]" />}
      {isOnline && pills > 0 && (
        <div className="flex max-w-full flex-wrap justify-end gap-[4px] max-lg:justify-center">
          {isOnOwnPlayback && <PlaybackPill isShort={!isPhone && w < 1280} />}
          <FollowPill />
        </div>
      )}
      <Toasts rows={Math.max(1, NOTE_ROWS - pillRows)} />
    </>
  )

  return (
    <>
      {/* The colour of the one whose view this is, around the screen */}
      {isOnline && followedColor && (
        <div className="ui-layer">
          <div
            className="pointer-events-none absolute inset-0 border-2"
            style={{ borderColor: followedColor }}
            aria-hidden
          />
        </div>
      )}

      {!isPhone && (
        <div className="ui-layer mr-[14px] mt-[10px] items-start justify-end">
          <div className="pointer-events-none flex flex-col items-end gap-[4px]" style={{ maxWidth: beside }}>
            <PeopleBar />
            {!isNarrow && notes}
          </div>
        </div>
      )}

      {isNarrow && (
        <div
          className={cn('ui-layer items-start justify-center', BETWEEN_COLUMNS, hasCard ? CARD_LAYER : UNDER_THE_HUD)}
          style={{ top: narrowTop }}
        >
          <div className="pointer-events-none flex flex-col items-center gap-1.5" style={{ maxWidth: between }}>
            {hasCard ? <GatherCard key={gatherBy} by={gatherBy} /> : notes}
          </div>
        </div>
      )}

      {!isNarrow && hasCard && (
        <div className={cn('ui-layer items-start justify-center', CARD_LAYER)} style={{ top: 'max(300px, 36vh)' }}>
          <GatherCard key={gatherBy} by={gatherBy} />
        </div>
      )}

      {/* Also with the HUD hidden: what one draws then reaches nobody */}
      {!isOnline && (
        <div
          className={cn(
            'ui-layer hud-keep items-start',
            isNarrow ? cn('justify-center', BETWEEN_COLUMNS, UNDER_THE_HUD) : 'mr-[14px] mt-[42px] justify-end'
          )}
          style={isNarrow ? { top: narrowTop } : undefined}
        >
          <div className="pointer-events-none">
            <Pill role="status" className="text-amber-200">
              <span className="h-[8px] w-[8px] shrink-0 animate-pulse rounded-full bg-amber-400" />
              Connection lost. Trying again ...
            </Pill>
          </div>
        </div>
      )}
    </>
  )
})

/** Between the answer to the question for a name and the session. Most times that is too short to say anything. */
const Joining = () => (
  <div className="ui-layer hud-keep items-start justify-center" style={{ top: NARROW_TOP }}>
    <motion.div
      className="pointer-events-none"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, delay: 0.7 }}
    >
      <Pill role="status">Joining the session ...</Pill>
    </motion.div>
  </div>
)

/** Until someone picks another colour, they draw in the one the others know them by. */
const useOwnDrawingColor = () => {
  const own = useLive(state => selectSelf(state)?.color)
  const last = useRef(DEFAULT_COLOR)
  useEffect(() => {
    if (!own) return
    if (useBoard.getState().color === last.current) useBoard.setState({ color: own })
    last.current = own
  }, [own])
}

/** The session on the screen: who is there, whom one follows, notes, the question for a name. */
export const LiveHud = () => {
  const isLive = useLive(isInSession)
  const hasInvitation = useLive(state => state.invitation !== undefined)
  const isJoining = useLive(state => state.status === 'joining' && !state.invitation)
  const ended = useLive(state => state.ended)
  useOwnDrawingColor()

  return (
    <>
      {isLive && <SessionHud />}
      {hasInvitation && <InviteDialog />}
      {isJoining && <Joining />}
      {ended && <EndedMessage reason={ended} />}
    </>
  )
}

export default LiveHud
