import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { TogglePanel, TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import { HiListBulletIcon } from '@components/Misc/Icons'

import { useStore, useInstance } from '@zus/store'
import { toggleUIPanelAction, goToTickAction, jumpToPlayerPOVCamera } from '@zus/actions'
import {
  getAllKills,
  getUberPops,
  getMatchNotes,
  annotateKillstreaks,
  MatchUberEvent,
  MatchNoteEvent,
  AnnotatedMatchKillEvent,
} from '@utils/matchEvents'
import { getDurationFromTicks } from '@utils/parser'
import { focusMainCanvas } from '@utils/misc'
import { cn } from '@utils/styling'
import { renderTickOf } from '@utils/tickData'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { isHeadshot } from '@highlander/extras/enums'
import { useExtras, useExtrasStatus, useHlSetting } from '@highlander/extras/hooks'
import type { HighlanderExtras } from '@highlander/extras/types'
import { backstabIcon, headshotIcon, weaponIcon } from '@highlander/hud/killfeedModel'
import { countAtOrBefore } from '@highlander/objectives/deaths'
import { KillIcon } from '@highlander/objectives/glyphs'

// The match feed: every kill and uber of the demo, plus captures, building kills, medic drops and spy moments
// when the Highlander extras are ready. The panel stays mounted while closed (TogglePanel), so it is memoized
// with no props and renders its rows only while open; rows are memoized and their kill icon URLs come from a
// module Map (killfeedModel.ts), built once per weapon.
//
// The newest event at the playhead is marked and kept in view. Scrolling the list by hand stops that until "Jump to
// now", another demo or the next time the panel opens, and playback never moves the list under the mouse.

const teamTextColorMap: { [key: string]: string } = {
  red: 'text-pp-killfeed-text-red',
  blue: 'text-pp-killfeed-text-blue',
}

const teamIdToName = (teamId: number): string => {
  if (teamId === 2) return 'red'
  if (teamId === 3) return 'blue'
  return ''
}

// ─── STREAK HELPERS ──────────────────────────────────────────────────────────────

/** `id`: position in the demo's full list, so a row keeps its key when the filter changes */
type PanelEvent = (AnnotatedMatchKillEvent | MatchUberEvent | MatchNoteEvent) & { id: number }

const getStreakBorderColor = (streakCount: number): string => {
  if (streakCount >= 4) return '#ef4444'
  if (streakCount === 3) return '#f97316'
  return '#f59e0b'
}

const getStreakTextColor = (streakCount: number): string => {
  if (streakCount >= 4) return 'text-red-400'
  if (streakCount === 3) return 'text-orange-400'
  return 'text-amber-400'
}

// ─── FILTER CHIPS ───────────────────────────────────────────────────────────────

type Chip = 'kills' | 'ubers' | 'vacc' | 'caps' | 'buildings' | 'drops' | 'spy'
const CHIPS: { key: Chip; label: string; extrasOnly: boolean }[] = [
  { key: 'kills', label: 'Kills', extrasOnly: false },
  { key: 'ubers', label: 'Ubers', extrasOnly: false },
  // single Vaccinator charges, several a fight; shown only for a demo that has some
  { key: 'vacc', label: 'Vaccinator', extrasOnly: true },
  { key: 'caps', label: 'Caps', extrasOnly: true },
  { key: 'buildings', label: 'Buildings', extrasOnly: true },
  { key: 'drops', label: 'Drops', extrasOnly: true },
  { key: 'spy', label: 'Spy', extrasOnly: true },
]
const DEFAULT_CHIPS: Record<Chip, boolean> = { kills: true, ubers: true, vacc: false, caps: true, buildings: true, drops: true, spy: false }

/** null for round results, which no chip hides */
const chipOf = (event: PanelEvent): Chip | null => {
  if (event.type === 'kill') return 'kills'
  if (event.type === 'uber') return event.minor ? 'vacc' : 'ubers'
  return event.category === 'rounds' ? null : event.category
}

// events per (demo, extras), built the first time the panel opens
const eventCache = new WeakMap<AsyncParser, { x: HighlanderExtras | undefined; events: PanelEvent[] }>()

function panelEvents(parser: AsyncParser, x: HighlanderExtras | undefined, tickRate: number): PanelEvent[] {
  const cached = eventCache.get(parser)
  if (cached && cached.x === x) return cached.events
  const kills = annotateKillstreaks(getAllKills(parser, x), tickRate)
  const ubers: MatchUberEvent[] = getUberPops(parser, x)
  const notes: MatchNoteEvent[] = x ? getMatchNotes(parser, x) : []
  const events = [...kills, ...ubers, ...notes].sort((a, b) => a.tick - b.tick).map((event, id) => ({ ...event, id }))
  eventCache.set(parser, { x, events })
  return events
}

export const MatchKillfeedPanel = React.memo(() => {
  const isOpen = useStore(state => state.ui.activePanels.includes('MatchKillfeed'))
  // Plain values: a closed panel hardly renders, and React keeps what the render before the last one selected
  const demoId = useInstance(state => state.parsedDemo?.id)
  const intervalPerTick = useInstance(state => state.parsedDemo?.intervalPerTick)
  const hlEnabled = useHlSetting<boolean>('enabled')
  const hasExtras = useExtrasStatus() === 'ready'

  const [filterText, setFilterText] = useState('')
  const [chips, setChips] = useState<Record<Chip, boolean>>(DEFAULT_CHIPS)
  // The panel stays mounted when another demo loads, where the player may not exist
  useEffect(() => setFilterText(''), [demoId])

  const tickRate = intervalPerTick ? 1 / intervalPerTick : 66.67

  // Read from the store, not selected, for the same reason: only the answer is kept
  const hasVaccCharges = useMemo(() => {
    const { parsedDemo, extras } = useInstance.getState()
    if (!isOpen || !hlEnabled || !hasExtras || !parsedDemo) return false
    return panelEvents(parsedDemo, extras, tickRate).some(event => chipOf(event) === 'vacc')
  }, [isOpen, hlEnabled, hasExtras, demoId, tickRate])

  const toggleUIPanel = () => {
    toggleUIPanelAction('Settings', false)
    toggleUIPanelAction('About', false)
    toggleUIPanelAction('Bookmarks', false)
    toggleUIPanelAction('Setups', false)
    toggleUIPanelAction('Session', false)
    toggleUIPanelAction('MatchKillfeed')
  }

  const killfeedSeekBuffer = useStore(state => state.settings.ui.killfeedSeekBuffer)

  const seekToPlayer = useCallback(
    (tick: number, entityId: number) => {
      const bufferTicks = Math.round(killfeedSeekBuffer * tickRate)
      goToTickAction(Math.max(1, tick - bufferTicks))
      if (entityId) jumpToPlayerPOVCamera(entityId)
      focusMainCanvas()
    },
    [killfeedSeekBuffer, tickRate]
  )

  return (
    <div className="flex items-start">
      <TogglePanelButton label="Match events" active={isOpen} onClick={toggleUIPanel}>
        <HiListBulletIcon />
      </TogglePanelButton>

      <TogglePanel showCloseButton isOpen={isOpen} onClickClose={toggleUIPanel}>
        <div className="w-[min(520px,calc(100vw-2rem))] px-6 pb-6 pt-6">
          <div className="relative mb-3 mr-8">
            <input
              type="text"
              placeholder="Filter by player name..."
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-1.5 pr-8 text-sm outline-none placeholder:text-white/40"
            />
            {filterText && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-white/40 transition-colors hover:text-white"
                onClick={() => setFilterText('')}
                aria-label="Clear filter"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-4 w-4"
                >
                  <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                </svg>
              </button>
            )}
          </div>

          {hlEnabled && (
          <div className="mb-2 flex flex-wrap gap-1">
            {CHIPS.filter(c => (c.key === 'vacc' ? hasVaccCharges : !c.extrasOnly || hasExtras)).map(c => (
              <button
                key={c.key}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                  chips[c.key] ? 'border-white bg-white text-black' : 'border-white/30 text-white/60 hover:border-white/70'
                )}
                onClick={() => setChips(prev => ({ ...prev, [c.key]: !prev[c.key] }))}
              >
                {c.label}
              </button>
            ))}
          </div>
          )}

          {isOpen && (
            // Keyed by demo: useExtras keeps the extras of a component's first render for as long as it is mounted
            <EventList
              key={demoId}
              tickRate={tickRate}
              filterText={filterText}
              chips={hlEnabled ? chips : null}
              onSeek={seekToPlayer}
              onFilter={setFilterText}
            />
          )}
        </div>
      </TogglePanel>
    </div>
  )
})

// ─── EVENT LIST ─────────────────────────────────────────────────────────────────

interface EventListProps {
  tickRate: number
  filterText: string
  /** null while Highlander is off: no chip filtering, like before */
  chips: Record<Chip, boolean> | null
  onSeek: (tick: number, entityId: number) => void
  onFilter: (name: string) => void
}

const EventList = React.memo(({ tickRate, filterText, chips, onSeek, onFilter }: EventListProps) => {
  const parser = useInstance(state => state.parsedDemo)
  const extras = useExtras()
  const x = chips ? extras : undefined
  const events = useMemo(() => (parser ? panelEvents(parser, x, tickRate) : []), [parser, x, tickRate])

  const filteredEvents = useMemo(() => {
    const query = filterText.toLowerCase()
    return events.filter(event => {
      const chip = chipOf(event)
      if (chips && chip && !chips[chip]) return false
      if (!query) return true
      if (event.type === 'kill') {
        return (
          event.killer?.user.name.toLowerCase().includes(query) ||
          event.victim.user.name.toLowerCase().includes(query) ||
          event.assister?.user.name.toLowerCase().includes(query)
        )
      }
      if (event.type === 'uber') return event.medicName.toLowerCase().includes(query)
      return event.names.some(n => n.toLowerCase().includes(query))
    })
  }, [events, filterText, chips])

  const ticks = useMemo(() => filteredEvents.map(event => event.tick), [filteredEvents])
  const now = useStore(state => countAtOrBefore(ticks, renderTickOf(state.playback.tick)) - 1)
  const { listRef, nowOutOfView, onScroll, scrollToNow } = useFollowNow(now, filteredEvents)

  return (
    <div className="relative">
      <div
        ref={listRef}
        onScroll={onScroll}
        className="max-h-[min(60vh,calc(100vh-19rem))] overflow-y-auto [overflow-anchor:none]"
      >
        {filteredEvents.map((event, index) => (
          <MatchEventRow
            key={event.id}
            event={event}
            isNow={index === now}
            tickRate={tickRate}
            onSeek={onSeek}
            onFilter={onFilter}
          />
        ))}
        {filteredEvents.length === 0 && (
          <div className="px-2 py-1 text-xs text-white/50">
            {events.length ? 'No events match this filter' : 'No events'}
          </div>
        )}
      </div>

      {nowOutOfView && (
        <button
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border border-white bg-white px-3 py-1 text-[11px] font-semibold text-black"
          onClick={scrollToNow}
        >
          Jump to now
        </button>
      )}
    </div>
  )
})

/** Keeps the row at index `now` of a scrolling list in its middle until the user scrolls the list. */
function useFollowNow(now: number, rows: unknown) {
  const listRef = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const ownScrollTop = useRef(0) // where scrollToNow left the list; any other position is the user's
  const [nowOutOfView, setNowOutOfView] = useState(false)

  const nowRef = useRef(now)
  nowRef.current = now

  const checkNow = useCallback(() => {
    const list = listRef.current
    const row = list?.children[nowRef.current]
    if (!list || !row) return setNowOutOfView(false)
    const view = list.getBoundingClientRect()
    const { top, bottom } = row.getBoundingClientRect()
    setNowOutOfView(bottom < view.top || top > view.bottom)
  }, [])

  // Moves only the list's own scroll: scrollIntoView would also scroll the panel and the mobile sheet around it
  const scrollToNow = useCallback(() => {
    const list = listRef.current
    if (!list) return
    const row = list.children[nowRef.current]
    if (row) {
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top
      list.scrollTop += offset - (list.clientHeight - row.clientHeight) / 2
    } else {
      list.scrollTop = 0
    }
    ownScrollTop.current = list.scrollTop
    following.current = true
    checkNow()
  }, [checkNow])

  const onScroll = useCallback(() => {
    if (Math.abs(listRef.current!.scrollTop - ownScrollTop.current) > 1) following.current = false
    checkNow()
  }, [checkNow])

  const follow = useCallback(() => (following.current ? scrollToNow() : checkNow()), [scrollToNow, checkNow])

  // Also under the mouse, where a row's filter button is clicked: a shorter list clamps its scroll, and unless
  // scrollToNow has set a new position by then, that scroll event reads as the user's
  useLayoutEffect(follow, [rows, follow])

  useLayoutEffect(() => {
    if (listRef.current?.matches(':hover')) checkNow()
    else follow()
  }, [now, follow, checkNow])

  // When the list mounts, the opening panel is still display: none and cannot scroll: its first size is the moment
  useEffect(() => {
    const observer = new ResizeObserver(follow)
    observer.observe(listRef.current!)
    return () => observer.disconnect()
  }, [follow])

  return { listRef, nowOutOfView, onScroll, scrollToNow }
}

// ─── EVENT ROW ──────────────────────────────────────────────────────────────────

interface MatchEventRowProps {
  event: PanelEvent
  /** the newest event at the playhead */
  isNow: boolean
  tickRate: number
  onSeek: (tick: number, entityId: number) => void
  onFilter: (name: string) => void
}

const NOTE_LABELS: Record<Exclude<MatchNoteEvent['category'], 'rounds'>, string> = { caps: 'CAP', buildings: 'BLD', drops: 'DROP', spy: 'SPY' }

const NOW_CLASS = 'bg-white/15'

const MatchEventRow = React.memo(({ event, isNow, tickRate, onSeek, onFilter }: MatchEventRowProps) => {
  const timestamp = getDurationFromTicks(event.tick, tickRate).formatted

  if (event.type === 'uber') {
    const teamColor = teamTextColorMap[teamIdToName(event.medicTeam)] || ''
    const charges = event.charges ?? 1
    const name = event.medigun && event.medigun !== 'Medi Gun' ? event.medigun : 'uber'
    return (
      <div
        className={cn('mb-0.5 flex items-center rounded-lg px-2 py-1 text-xs', isNow && NOW_CLASS)}
        style={{ borderLeft: '3px solid transparent' }}
      >
        <span className="mr-3 w-12 flex-shrink-0 font-mono text-white/50">{timestamp}</span>
        <FilterButton onClick={() => onFilter(event.medicName)} />
        <ClickableName
          name={event.medicName}
          className={cn(event.minor ? 'opacity-70' : 'font-bold', teamColor)}
          onClick={() => onSeek(event.tick, event.medicEntityId)}
        />
        <span className={cn('ml-2', event.minor ? 'text-white/50' : 'italic text-yellow-300')}>
          {event.minor ? 'used' : 'popped'} {name}
          {charges > 1 && ` ×${charges}`}
        </span>
      </div>
    )
  }

  if (event.type === 'note') {
    const teamColor = teamTextColorMap[teamIdToName(event.team)] || 'text-white/80'
    if (event.category === 'rounds') {
      return (
        <div
          className={cn('my-1 flex cursor-pointer items-center rounded-lg px-2 py-1 text-xs hover:bg-white/15', isNow && NOW_CLASS)}
          style={{ borderLeft: '3px solid transparent' }}
          onClick={() => onSeek(event.tick, 0)}
        >
          <span className="mr-3 w-12 flex-shrink-0 font-mono text-white/50">{timestamp}</span>
          <span className="h-px flex-1 bg-white/20" />
          <span className={cn('mx-3 font-bold', teamColor)}>{event.text}</span>
          <span className="h-px flex-1 bg-white/20" />
        </div>
      )
    }
    return (
      <div
        className={cn('mb-0.5 flex items-center rounded-lg px-2 py-1 text-xs', isNow && NOW_CLASS)}
        style={{ borderLeft: '3px solid transparent' }}
      >
        <span className="mr-3 w-12 flex-shrink-0 font-mono text-white/50">{timestamp}</span>
        <FilterButton onClick={() => onFilter(event.names[0] ?? '')} />
        <span className="mr-2 w-9 flex-shrink-0 rounded bg-white/10 px-1 text-center text-[9px] font-bold text-white/70">
          {NOTE_LABELS[event.category]}
        </span>
        <span
          className={cn('min-w-0 cursor-pointer truncate rounded px-0.5 py-1 font-semibold hover:bg-white/15', teamColor)}
          onClick={() => onSeek(event.tick, event.entityId)}
          title={event.text}
        >
          {event.text}
        </span>
      </div>
    )
  }

  return <KillRow event={event} isNow={isNow} timestamp={timestamp} onSeek={onSeek} onFilter={onFilter} />
})

// ─── KILL ROW ───────────────────────────────────────────────────────────────────

interface KillRowProps {
  event: AnnotatedMatchKillEvent
  isNow: boolean
  timestamp: string
  onSeek: (tick: number, entityId: number) => void
  onFilter: (name: string) => void
}

const KillRow = React.memo(({ event, isNow, timestamp, onSeek, onFilter }: KillRowProps) => {
  const { killer, victim, assister, weapon, streak } = event

  const icon = weaponIcon(weapon)
  let iconUrl = icon.url
  let hsBadge = false
  if (isHeadshot(event.customKill)) {
    const hs = headshotIcon(icon.name)
    if (hs) iconUrl = hs
    else hsBadge = true
  } else if (event.customKill === 2) {
    iconUrl = backstabIcon(icon.name)
  }

  const killerTeamColor = teamTextColorMap[teamIdToName(event.killerTeam)] || ''
  const assisterTeamColor = teamTextColorMap[teamIdToName(event.assisterTeam)] || ''
  const victimTeamColor = teamTextColorMap[teamIdToName(event.victimTeam)] || ''
  const filterName = (killer ?? victim).user.name

  const streakStyle = streak
    ? { borderLeft: `3px solid ${getStreakBorderColor(streak.streakCount)}` }
    : { borderLeft: '3px solid transparent' }

  return (
    <div className={cn('mb-0.5 flex items-center rounded-lg px-2 py-1 text-xs', isNow && NOW_CLASS)} style={streakStyle}>
      <span className="mr-3 w-12 flex-shrink-0 font-mono text-white/50">{timestamp}</span>
      <FilterButton onClick={() => onFilter(filterName)} />

      {streak && (
        <span
          className={cn(
            'mr-1.5 flex-shrink-0 text-[0.65rem] font-bold leading-none',
            getStreakTextColor(streak.streakCount)
          )}
        >
          {streak.streakCount}K
        </span>
      )}

      <div className="flex min-w-0 flex-1 items-center">
        {killer && (
          <ClickableName
            name={killer.user.name}
            className={cn('truncate font-bold', killerTeamColor)}
            onClick={() => onSeek(event.tick, killer.user.entityId)}
          />
        )}

        {assister && (
          <>
            <span className={cn('mx-1', killerTeamColor)}>+</span>
            <ClickableName
              name={assister.user.name}
              className={cn('truncate font-bold', assisterTeamColor)}
              onClick={() => onSeek(event.tick, assister.user.entityId)}
            />
          </>
        )}

        <div className="mx-2 inline-flex flex-shrink-0 items-center">
          <KillIcon src={iconUrl} alt={weapon} crit={event.crit ?? 0} bright className="h-[0.9rem]" />
          {hsBadge && <span className="ml-1 rounded-sm bg-white/15 px-[2px] text-[8px] font-black">HS</span>}
        </div>

        <ClickableName
          name={victim.user.name}
          className={cn('truncate font-bold', victimTeamColor)}
          onClick={() => onSeek(event.tick, victim.user.entityId)}
        />
      </div>
    </div>
  )
})

// ─── CLICKABLE NAME ─────────────────────────────────────────────────────────────

const ClickableName = ({
  name,
  className,
  onClick,
}: {
  name: string
  className?: string
  onClick: () => void
}) => (
  <span
    className={cn('cursor-pointer rounded px-0.5 py-1 hover:bg-white/15 active:bg-white/15 active:underline', className)}
    onClick={onClick}
    title={`Watch ${name}'s POV`}
  >
    {name}
  </span>
)

// ─── FILTER BUTTON ──────────────────────────────────────────────────────────────

const FilterButton = ({ onClick }: { onClick: () => void }) => (
  <button
    className="mr-2 flex-shrink-0 rounded p-0.5 text-white/25 transition-colors hover:text-white"
    onClick={e => {
      e.stopPropagation()
      onClick()
    }}
    title="Filter by this player"
  >
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      fill="currentColor"
      className="h-3 w-3"
    >
      <path
        fillRule="evenodd"
        d="M2.628 1.601C5.028 1.206 7.49 1 10 1s4.973.206 7.372.601a.75.75 0 01.628.74v2.288a2.25 2.25 0 01-.659 1.59l-4.682 4.683a2.25 2.25 0 00-.659 1.59v3.037c0 .684-.31 1.33-.844 1.757l-1.937 1.55A.75.75 0 018 18.25v-5.757a2.25 2.25 0 00-.659-1.591L2.659 6.22A2.25 2.25 0 012 4.629V2.34a.75.75 0 01.628-.74z"
        clipRule="evenodd"
      />
    </svg>
  </button>
)
