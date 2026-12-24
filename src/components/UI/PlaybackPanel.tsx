import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import * as Slider from '@radix-ui/react-slider'
import { motion } from 'framer-motion'

import {
  IoArrowForwardSharpIcon,
  AiFillStepForwardIcon,
  AiFillFastForwardIcon,
  IoMdPauseIcon,
  IoMdPlayIcon,
  BsBookmarkIcon,
  BsBookmarkFillIcon,
  PencilIcon,
  StickerToolIcon,
} from '@components/Misc/Icons'
import { ActionNote } from './ActionNote'
import { StickerPalette } from './StickerPalette'

import { useInstance, useStore } from '@zus/store'
import {
  changePlaySpeedAction,
  goToTickAction,
  setStickersPanelOpenAction,
  toggleBookmarkAction,
  togglePlaybackAction,
} from '@zus/actions'
import { focusMainCanvas } from '@utils/misc'
import { cn } from '@utils/styling'
import { getDurationFromTicks } from '@utils/parser'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { useIsMobile } from '@utils/hooks'

import { boardMapOf, toPlaybackTick } from '@board/scene'
import { useBoard } from '@board/store'
import { toggleDrawing } from '@board/tools/actions'
import { selectHasDrawBar, useIsBarCompact } from '@board/ui/layout'
import { isInSession, selectDriver, selectIsDriver, useLive } from '@live/store'

import { TEAM_HUD } from '@highlander/constants'
import { useExtras, useHlSetting } from '@highlander/extras/hooks'
import { timelineStripStats } from '@highlander/hud/timeline'
import { enabledTimelineMarkers, type TimelineMarker } from '@highlander/objectives/timelineModel'
import {
  timelineKills,
  timelineRounds,
  type TimelineKills,
  type TimelineRound,
} from '@highlander/objectives/timelineTrack'

export const PLAYBACK_SPEED_OPTIONS = [
  { label: '3×', value: 3 },
  { label: '2×', value: 2 },
  { label: '1×', value: 1 },
  { label: '0.5×', value: 0.5 },
  { label: '0.1×', value: 0.1 },
]

interface PlaybackActionProps {
  /** As a function it gets a callback that closes the popup of a `mobileTooltipBypass` action */
  content: React.ReactNode | ((close: () => void) => React.ReactNode)
  icon: React.ReactNode
  onClick?: () => void
  /** Greyed out: before a demo is loaded there is nothing to play */
  disabled?: boolean
  /**
   * Radix doesn't display tooltips on mobile, so we need a way to force show it
   * https://github.com/radix-ui/primitives/issues/1573
   */
  mobileTooltipBypass?: boolean
}

const PlaybackAction = (props: PlaybackActionProps) => {
  const [open, setOpen] = useState(false)
  // Radix closes a tooltip as soon as the pointer leaves it, so the popup is pinned while its text field is in use.
  // A ref, not state: Radix asks to close in the same event that unpins it.
  const pinned = useRef(false)
  const triggerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const close = () => {
    pinned.current = false
    setOpen(false)
  }

  let bypassProps = { root: {}, trigger: {}, content: {} }

  if (props.mobileTooltipBypass) {
    bypassProps = {
      root: {
        open,
        onOpenChange: (next: boolean) => {
          if (next || !pinned.current) setOpen(next)
        },
      },
      trigger: {
        onClick: () => (pinned.current ? close() : setOpen(prevOpen => !prevOpen)),
      },
      content: {
        ref: contentRef,
        onFocusCapture: (event: React.FocusEvent) => {
          if (event.target instanceof HTMLInputElement) pinned.current = true
        },
        onEscapeKeyDown: () => {
          pinned.current = false
          // The focused field goes with the popup, and the playback keys listen on the canvas
          if (contentRef.current?.contains(document.activeElement)) focusMainCanvas()
        },
        onPointerDownOutside: (event: Event) => {
          // The trigger's own click closes it
          if (triggerRef.current?.contains(event.target as Node)) event.preventDefault()
          else pinned.current = false
        },
      },
    }
  }

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root {...bypassProps.root}>
        <Tooltip.Trigger asChild {...bypassProps.trigger}>
          <div
            ref={triggerRef}
            className={cn(
              'cursor-pointer opacity-80',
              'transform transition-all hover:scale-125 hover:opacity-100 active:scale-110 active:opacity-100',
              props.disabled && 'pointer-events-none opacity-30'
            )}
            aria-disabled={props.disabled || undefined}
            onClick={props.disabled ? undefined : props.onClick}
          >
            {props.icon}
          </div>
        </Tooltip.Trigger>

        <Tooltip.Portal>
          <Tooltip.Content sideOffset={5} {...bypassProps.content}>
            <div className="rounded-lg bg-pp-panel/90 px-4 py-3">
              {typeof props.content === 'function' ? props.content(close) : props.content}
            </div>
            <Tooltip.Arrow className="fill-pp-panel/90" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

// The button row (as/perf): PlaybackPanel re-renders on every playback tick, and these nine Radix tooltip buttons
// were most of that render. Memoized with primitive props, the row renders only when what it shows changes; the
// tick readout subscribes to the tick itself, and the seek buttons read the tick when clicked.
const currentTick = () => useStore.getState().playback.tick

// The tick readout, outside React (it changes on every tick). While the button row is faded out (playing, not hovered,
// after its 0.7 s delay and 0.5 s fade) it writes nothing: a changing text is the one thing that would make Blink lay the
// page out on every frame. It catches up on the first tick of a hover.
const FADE_MS = 1300

const TickText = ({ faded }: { faded: boolean }) => {
  const ref = useRef<HTMLSpanElement>(null)
  const fadedRef = useRef(faded)
  const fadedSince = useRef(0)
  if (fadedRef.current !== faded) {
    fadedRef.current = faded
    fadedSince.current = performance.now()
  }
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const write = (tick: number) => {
      element.textContent = String(tick)
    }
    write(useStore.getState().playback.tick)
    const panel = element.closest('.group')
    return useStore.subscribe((state, prev) => {
      const tick = state.playback.tick
      if (tick === prev.playback.tick) return
      if (fadedRef.current && performance.now() - fadedSince.current > FADE_MS && !panel?.matches(':hover')) return
      write(tick)
    })
  }, [])
  // leaving the faded state (paused again): show the current tick at once
  useLayoutEffect(() => {
    if (!faded && ref.current) ref.current.textContent = String(useStore.getState().playback.tick)
  }, [faded])
  return <span ref={ref} />
}

interface PlaybackButtonsProps {
  isMobile: boolean
  isCompact: boolean
  hasDemo: boolean
  playing: boolean
  speed: number
  maxTicks: number
  faded: boolean
  stickersOpen: boolean
  stickerDragActive: boolean
  isBookmarked: boolean
  isDrawing: boolean
}

const PlaybackButtons = React.memo((props: PlaybackButtonsProps) => {
  const { isMobile, isCompact, hasDemo, playing, speed, maxTicks, faded, stickersOpen, stickerDragActive, isBookmarked, isDrawing } =
    props

  const togglePlayback = () => {
    togglePlaybackAction()
    focusMainCanvas()
  }

  const changePlaySpeed = (speed: number) => {
    changePlaySpeedAction(speed)
    focusMainCanvas()
  }

  const goToTick = (tick: number) => {
    goToTickAction(tick)
    focusMainCanvas()
  }

  const toggleStickers = () => {
    setStickersPanelOpenAction(!stickersOpen)
  }

  return (
    <div
      className={cn(
        'z-20 flex items-center justify-center rounded-full px-5 py-3 transition-all duration-500',
        // On a phone on its side there are player columns to both of its sides
        isCompact ? 'gap-3' : 'gap-6',
        faded ? 'scale-90 opacity-0 delay-700' : 'bg-black/70 delay-0',
        'group-hover:scale-100 group-hover:bg-black/70 group-hover:opacity-100 group-hover:delay-0'
      )}
    >
      {/* Jump to tick action */}

      {!isMobile && (
        <PlaybackAction
          disabled={!hasDemo}
          mobileTooltipBypass
          icon={
            <div className="-mr-1 flex min-w-11 select-none flex-col items-center text-center">
              <div className="text-xs leading-none">TICK</div>
              <div className="font-bold leading-none">
                <TickText faded={faded} />
              </div>
            </div>
          }
          content={close => (
            <div className="text-center">
              <div>Jump to tick</div>
              <form
                className="relative mt-2 text-black"
                onSubmit={(e: React.ChangeEvent<HTMLFormElement>) => {
                  e.preventDefault()
                  const tickEl = e.target.elements.namedItem('tick') as HTMLInputElement
                  const newTick = tickEl.valueAsNumber
                  if (isNaN(newTick)) return // an empty field
                  goToTick(Math.round(newTick))
                  close()
                }}
              >
                <input
                  type="number"
                  name="tick"
                  className="w-28 rounded bg-white py-1 pl-2 pr-7"
                  placeholder="0"
                />
                <button
                  type="submit"
                  className="absolute bottom-0 right-0 top-0 ml-2 flex aspect-square items-center justify-center"
                >
                  <IoArrowForwardSharpIcon />
                </button>
              </form>

              <div className="mt-2 flex justify-between text-xs opacity-80">
                <div>Total Ticks</div>
                <div className="font-bold">{maxTicks}</div>
              </div>
            </div>
          )}
        />
      )}

      {/* Jump to start action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={<AiFillFastForwardIcon width="1.75rem" height="1.75rem" className="rotate-180" />}
        content={<div>Jump to start</div>}
        onClick={goToTick.bind(null, 1)}
      />

      {/* Seek back action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={<AiFillStepForwardIcon width="1.75rem" height="1.75rem" className="rotate-180" />}
        content={
          <div className="grid grid-cols-[auto,auto] gap-x-4 gap-y-1">
            <div className="col-span-2 text-center">Seek back</div>
            <div>1 tick</div>
            <kbd>,</kbd>
            <div>50 ticks</div>
            <kbd>←</kbd>
          </div>
        }
        onClick={() => goToTick(currentTick() - 50)}
      />

      {/* Toggle play / pause action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={
          playing ? (
            <IoMdPauseIcon width="1.75rem" height="1.75rem" />
          ) : (
            <IoMdPlayIcon width="1.75rem" height="1.75rem" />
          )
        }
        content={
          <div>
            Play / Pause <kbd className="ml-2">Space</kbd>
          </div>
        }
        onClick={togglePlayback}
      />

      {/* Seek forward action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={<AiFillStepForwardIcon width="1.75rem" height="1.75rem" />}
        content={
          <div className="grid grid-cols-[auto,auto] gap-x-4 gap-y-1">
            <div className="col-span-2 text-center">Seek forward</div>
            <div>1 tick</div>
            <kbd>.</kbd>
            <div>50 ticks</div>
            <kbd>→</kbd>
          </div>
        }
        onClick={() => goToTick(currentTick() + 50)}
      />

      {/* Jump to end action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={<AiFillFastForwardIcon width="1.75rem" height="1.75rem" />}
        content={<div>Jump to end</div>}
        onClick={goToTick.bind(null, maxTicks)}
      />

      {/* Change play speed action */}

      {!isMobile && (
        <PlaybackAction
          disabled={!hasDemo}
          mobileTooltipBypass
          icon={
            <div className="select-none rounded-3xl bg-white/90 px-2 text-sm text-black">
              {speed}×
            </div>
          }
          content={
            <>
              <div className="text-center">Playback speed</div>

              <div
                className="mt-2 grid gap-1"
                style={{
                  gridTemplateColumns: `repeat(${PLAYBACK_SPEED_OPTIONS.length}, minmax(0, 1fr))`,
                }}
              >
                {[...PLAYBACK_SPEED_OPTIONS].reverse().map(({ label, value }) => (
                  <button
                    key={`play-speed-option-${label}`}
                    className={cn(
                      'flex-1 rounded border border-transparent px-2 py-1 text-center',
                      'hover:border-white',
                      value === speed && 'bg-white text-black'
                    )}
                    onClick={() => changePlaySpeed(Number(value))}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="mt-5 grid grid-cols-[auto,auto] gap-x-4 gap-y-1">
                <div className="flex justify-start">
                  Increase <kbd className="ml-2">↑</kbd>
                </div>

                <div className="flex justify-end">
                  Decrease <kbd className="ml-2">↓</kbd>
                </div>
              </div>
            </>
          }
        />
      )}

      {/* Toggle bookmark action */}

      <PlaybackAction
        disabled={!hasDemo}
        icon={
          isBookmarked ? (
            <BsBookmarkFillIcon width="1.25rem" height="1.25rem" className="text-amber-400" />
          ) : (
            <BsBookmarkIcon width="1.25rem" height="1.25rem" />
          )
        }
        content={
          <div>
            Toggle bookmark <kbd className="ml-2">B</kbd>
          </div>
        }
        onClick={() => {
          toggleBookmarkAction()
          focusMainCanvas()
        }}
      />

      {/* Drawing toggle */}

      <PlaybackAction
        icon={
          <button
            type="button"
            aria-label="Draw on the map"
            aria-pressed={isDrawing}
            className={cn(
              'flex h-9 w-9 items-center justify-center rounded-full transition-all',
              isDrawing && 'bg-white text-black opacity-100'
            )}
          >
            <PencilIcon width="1.45rem" height="1.45rem" />
          </button>
        }
        content={
          <div>
            Draw on the map <kbd className="ml-2">F</kbd>
          </div>
        }
        onClick={() => {
          toggleDrawing()
          focusMainCanvas()
        }}
      />

      {/* Sticker toggle */}

      {!isMobile && (
        <PlaybackAction
          icon={
            <div
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-full transition-all',
                (stickersOpen || stickerDragActive) && 'bg-white text-black opacity-100'
              )}
            >
              <StickerToolIcon width="1.7rem" height="1.7rem" />
            </div>
          }
          content={
            <div>
              Toggle stickers <kbd className="ml-2">G</kbd>
            </div>
          }
          onClick={toggleStickers}
        />
      )}
    </div>
  )
})

// The timeline's position (react-perf). The bar's edges snap to whole pixels, so while playing the slider only needs a
// new value when the edge lands on another pixel, a few times a second at most on a long demo. While paused it follows
// every tick, so stepping and dragging behave as they always did.
interface TimelineSliderProps {
  maxTicks: number
  isMobile: boolean
  layers: TimelineLayers | null
  onSeek: (tick: number) => void
}

const TimelineSlider = React.memo(({ maxTicks, isMobile, layers, onSeek }: TimelineSliderProps) => {
  const root = useRef<HTMLSpanElement | null>(null)
  const width = useRef(0)
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    width.current = element.getBoundingClientRect().width
    const observer = new ResizeObserver(entries => {
      width.current = entries[entries.length - 1].contentRect.width
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // While playing the held value is half a tick off: Radix drops a click that lands on the value it was given, and the
  // held value stays the same for seconds in slow motion. Clicks are whole ticks, so they always differ from it.
  const held = useRef(1)
  const value = useStore(state => {
    const { tick, playing } = state.playback
    if (!playing) return (held.current = tick)
    if (width.current > 0 && maxTicks > 1 && !Number.isInteger(held.current)) {
      const pixel = (t: number) => Math.round(((t - 1) / (maxTicks - 1)) * width.current)
      if (pixel(tick) === pixel(held.current)) return held.current
    }
    return (held.current = tick + 0.5)
  })
  return (
    <Slider.Root
      ref={root}
      className={cn(
        'relative flex w-full cursor-pointer touch-none select-none items-center',
        // The bar is thin: an invisible, taller hit area around it, which moves nothing
        'before:absolute before:inset-x-0 before:content-[""]',
        isMobile ? 'before:-bottom-[6px] before:-top-[12px]' : 'before:-inset-y-1'
      )}
      min={1}
      max={maxTicks}
      value={[value]}
      step={1}
      onValueChange={([next]) => onSeek(next)}
    >
      <Slider.Track
        className={cn(
          'relative grow rounded-full',
          layers ? 'bg-pp-panel/60' : 'bg-pp-panel/30',
          isMobile ? 'h-3' : 'h-2'
        )}
      >
        {layers && <RoundTints rounds={layers.rounds} maxTicks={maxTicks} />}
        <Slider.Range
          className={
            layers
              ? 'absolute h-full rounded-l-full bg-white/25 after:absolute after:-inset-y-[3px] after:right-0 after:w-[2px] after:bg-white after:content-[""]'
              : 'absolute h-full rounded-full bg-white'
          }
        />
        {layers && <KillTicks kills={layers.kills} maxTicks={maxTicks} />}
      </Slider.Track>
    </Slider.Root>
  )
})

// The match on the track (`hud.timelineKills`): each round tinted by its winner under the played part, and over it a
// tick per kill, RED's in the upper half and BLU's in the lower. One path per team, drawn once per demo, extras and
// setting; nothing here follows the playhead.
interface TimelineLayers {
  rounds: TimelineRound[]
  kills: TimelineKills
}

const RoundTints = React.memo(({ rounds, maxTicks }: { rounds: TimelineRound[]; maxTicks: number }) => {
  const percent = (tick: number) => ((Math.min(maxTicks, tick) - 1) / (maxTicks - 1)) * 100
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-full" aria-hidden>
      {rounds.map(round => (
        <div
          key={round.tick}
          className={cn(
            'absolute inset-y-0 bg-white/10',
            round.winningTeam === 'red' && 'bg-pp-killfeed-text-red/30',
            round.winningTeam === 'blue' && 'bg-pp-killfeed-text-blue/30'
          )}
          style={{
            left: `${percent(round.tick)}%`,
            width: `${Math.max(0, percent(round.endTick) - percent(round.tick))}%`,
          }}
        />
      ))}
    </div>
  )
})

const KillTicks = React.memo(({ kills, maxTicks }: { kills: TimelineKills; maxTicks: number }) => {
  const path = (ticks: number[], from: number) =>
    ticks.map(tick => `M${(((tick - 1) / (maxTicks - 1)) * 1000).toFixed(2)} ${from}v1`).join('')
  const stroke = { fill: 'none', strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke' } as const
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full rounded-full"
      viewBox="0 0 1000 2"
      preserveAspectRatio="none"
      aria-hidden
    >
      <path className="stroke-pp-killfeed-text-red" d={path(kills.red, 0)} {...stroke} />
      <path className="stroke-pp-killfeed-text-blue" d={path(kills.blue, 1)} {...stroke} />
    </svg>
  )
})

/** What the track shows, or null for the plain bar (Highlander or the setting off, no demo, phones) */
const useTimelineLayers = (rounds: TimelineRound[], show: boolean): TimelineLayers | null => {
  const enabled = useHlSetting<boolean>('enabled')
  const markers = useHlSetting<boolean>('hud.timelineMarkers')
  const kills = useHlSetting<boolean>('hud.timelineKills')
  const medic = useHlSetting<boolean>('hud.timelineMedic')
  const spy = useHlSetting<boolean>('hud.timelineSpy')
  const x = useExtras()
  const demo = useInstance(state => state.parsedDemo)
  const on = show && enabled && markers && kills
  return useMemo(
    () => (on && demo ? { rounds, kills: timelineKills(demo, x, { medic, spy }) } : null),
    [on, demo, x, rounds, medic, spy]
  )
}

/**
 * Time and tick under the mouse, below the row of round buttons and the clock: over the bar are the markers and the
 * playback buttons. Its own component: it renders on every move over the bar.
 */
const TimelineHover = ({
  containerRef,
  maxTicks,
}: {
  containerRef: React.RefObject<HTMLDivElement>
  maxTicks: number
}) => {
  const [hover, setHover] = useState<{ x: number; tick: number } | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const rect = container.getBoundingClientRect()
      const fraction = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1)
      setHover({ x: fraction * rect.width, tick: Math.round(1 + fraction * (maxTicks - 1)) })
    }
    const onLeave = () => setHover(null)
    container.addEventListener('pointermove', onMove)
    container.addEventListener('pointerleave', onLeave)
    return () => {
      container.removeEventListener('pointermove', onMove)
      container.removeEventListener('pointerleave', onLeave)
    }
  }, [containerRef, maxTicks])

  if (!hover) return null
  return (
    <div
      className="pointer-events-none absolute top-[calc(100%+2rem)] z-30 -translate-x-1/2 whitespace-nowrap rounded bg-black/85 px-1.5 text-xs tabular-nums"
      style={{ left: hover.x }}
      aria-hidden
    >
      {getDurationFromTicks(hover.tick).formatted}
      <span className="ml-1.5 opacity-60">{hover.tick}</span>
    </div>
  )
}

const DurationText = React.memo(({ maxTicks }: { maxTicks: number }) => {
  const now = useStore(state => getDurationFromTicks(state.playback.tick).formatted)
  return (
    <>
      {now} / {getDurationFromTicks(maxTicks).formatted}
    </>
  )
})

const RoundButtons = React.memo(({ rounds, isMobile, onClickRound }: { rounds: TimelineRound[]; isMobile: boolean; onClickRound: (round: TimelineRound) => void }) => {
  // One bit per round, whether it has been reached: this row renders when the playhead crosses a round
  const reached = useStore(state => {
    let bits = ''
    for (const round of rounds) bits += round.tick <= state.playback.tick ? '1' : '0'
    return bits
  })
  return (
    <>
      {rounds.map((round, index) => (
        <div
          key={`jump-to-round-${index}`}
          className={cn(
            'relative mr-2 flex cursor-pointer items-center justify-center overflow-hidden rounded-full bg-pp-panel/40 text-sm hover:opacity-80 active:opacity-80',
            isMobile ? 'h-8 w-8 shrink-0' : 'h-5 w-5',
            reached[index] === '1' && 'bg-white text-black'
          )}
          onClick={onClickRound.bind(null, round)}
        >
          <span>{index + 1}</span>

          <div
            className={cn(
              'absolute -bottom-2 -right-2 h-4 w-4 rotate-45',
              round.winningTeam === 'red' && 'bg-pp-killfeed-text-red',
              round.winningTeam === 'blue' && 'bg-pp-killfeed-text-blue'
            )}
          />
        </div>
      ))}
    </>
  )
})

/** In a session, for those who do not have the playback in their hands: who does. */
const DriverNote = React.memo(() => {
  const driver = useLive(state => (isInSession(state) && !selectIsDriver(state) ? selectDriver(state)?.name : undefined))
  if (driver === undefined) return null
  return (
    <div
      className="text-outline mx-3 flex min-w-0 items-center gap-1 text-sm"
      title={`${driver} controls the playback for everyone. Using it yourself takes you off it.`}
    >
      <IoMdPlayIcon className="h-3 w-3 shrink-0" />
      <span className="max-w-[9rem] truncate max-md:max-w-[5rem]">{driver}</span>
    </div>
  )
})

/**
 * Marks under the track for the drawings that are pinned to a moment of this demo; one for all that were made at the same
 * place of it. Renders with the board and never with the playhead.
 */
const DrawingMarkers = React.memo(({ maxTicks, isMobile }: { maxTicks: number; isMobile: boolean }) => {
  const elements = useBoard(state => state.elements)
  const map = useStore(state => boardMapOf(state.scene.map))
  const demo = useInstance(state => state.parsedDemo)
  const marks = useMemo(() => {
    if (!demo || maxTicks <= 1) return []
    const key = getDemoBookmarksKey(demo)
    // As far apart as the marks are wide
    const step = Math.max(1, maxTicks / 70)
    const places = new Map<number, { tick: number; color: string; count: number }>()
    for (const { moment, map: drawnOn, color } of elements.values()) {
      if (moment?.demo !== key || drawnOn !== map) continue
      const tick = Math.round(toPlaybackTick(demo, moment.tick))
      if (tick < 1 || tick > maxTicks) continue
      const place = places.get(Math.round(tick / step))
      if (place) {
        place.count++
        place.tick = Math.min(place.tick, tick)
      } else {
        places.set(Math.round(tick / step), { tick, color, count: 1 })
      }
    }
    return [...places.values()]
  }, [elements, map, demo, maxTicks])

  return (
    <>
      {marks.map(({ tick, color, count }) => {
        const what = `${count === 1 ? 'Drawing' : `${count} drawings`} at ${getDurationFromTicks(tick).formatted}`
        return (
          <button
            key={tick}
            type="button"
            title={what}
            aria-label={`${what}. Go there`}
            className={cn(
              'group/mark absolute top-[calc(50%+4px)] z-10 flex -translate-x-1/2 items-start justify-center',
              isMobile ? 'h-[22px] w-[22px] pt-[3px]' : 'h-[11px] w-[11px] pt-[2px]'
            )}
            style={{ left: `${((tick - 1) / (maxTicks - 1)) * 100}%` }}
            onClick={() => seekFromPanel(tick)}
          >
            <span
              className="h-[7px] w-[7px] shrink-0 rounded-full border border-black/60 transition-transform group-hover/mark:scale-150"
              style={{ backgroundColor: color }}
            />
          </button>
        )
      })}
    </>
  )
})

const onClickRound = (round: TimelineRound) => {
  goToTickAction(round.tick)
  focusMainCanvas()
}

const seekFromPanel = (tick: number) => {
  goToTickAction(tick)
  focusMainCanvas()
}

export const PlaybackPanel = () => {
  const parsedDemo = useInstance(state => state.parsedDemo)
  const playing = useStore(state => state.playback.playing)
  const speed = useStore(state => state.playback.speed)
  const maxTicks = useStore(state => state.playback.maxTicks)
  const forceShowPanel = useStore(state => state.playback.forceShowPanel)
  const bookmarks = useStore(state => state.bookmarks)
  const isBookmarked = useStore(state => state.bookmarks.includes(state.playback.tick))
  const stickerDragActive = useStore(state => state.drawing.stickerDrag.active)
  const stickersOpen = useStore(state => state.drawing.stickersPanelOpen)
  const isMobile = useIsMobile()
  const isDrawing = useBoard(state => state.isOpen)
  const isBarCompact = useIsBarCompact()
  const hasDrawBar = useBoard(selectHasDrawBar)

  const hasDemo = !!parsedDemo
  // Touch has no hover to bring the faded buttons back with, and a tap would press them blind: there they stay
  const touch = window.matchMedia('(hover: none), (pointer: coarse)').matches
  const faded = playing && !forceShowPanel && !stickersOpen && !isDrawing && !touch

  const extras = useExtras()
  const highlander = useHlSetting<boolean>('enabled')
  const rounds = useMemo(
    () => (parsedDemo ? timelineRounds(parsedDemo, highlander ? extras : undefined) : []),
    [parsedDemo, highlander, extras]
  )
  const layers = useTimelineLayers(rounds, !isMobile && maxTicks > 1)
  const timelineRef = useRef<HTMLDivElement>(null)

  // The drawing tools take its place on a phone
  if (isBarCompact && isDrawing) return null

  return (
    <div className={cn('group relative m-4 max-w-full rounded-2xl px-6 py-2')}>
      {/* The drawing bar has it above its own rows, which stand right here */}
      {!hasDrawBar && (
        <ActionNote
          className={cn('transition-all', playing && !touch && '-mb-16 delay-700 group-hover:mb-0')}
        />
      )}

      <div className="relative mt-4 flex justify-center">
        {!isMobile && (
          <div className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-4 -translate-x-1/2">
            <motion.div
              className="pointer-events-auto"
              initial={false}
              animate={
                stickersOpen ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 12, scale: 0.96 }
              }
              transition={{ duration: 0.18 }}
            >
              {stickersOpen ? <StickerPalette /> : null}
            </motion.div>
          </div>
        )}

        <PlaybackButtons
          isMobile={isMobile}
          isCompact={isBarCompact}
          hasDemo={hasDemo}
          playing={playing}
          speed={speed}
          maxTicks={maxTicks}
          faded={faded}
          stickersOpen={stickersOpen}
          stickerDragActive={stickerDragActive}
          isBookmarked={isBookmarked}
          isDrawing={isDrawing}
        />
      </div>

      <div className={cn('-ml-[5%] mt-3 w-[110%]', !hasDemo && 'pointer-events-none opacity-40')}>
        {/* Timeline slider */}

        <div className="relative" ref={timelineRef}>
          <TimelineSlider maxTicks={maxTicks} isMobile={isMobile} layers={layers} onSeek={seekFromPanel} />

          {/* Highlander timeline markers ([ and ] step through them) */}
          {/* Keyed by demo: mounted over one, when a phone is turned, useExtras would keep that demo's extras */}
          {!isMobile && <HlTimelineMarkers key={parsedDemo?.id} maxTicks={maxTicks} />}

          {/* Drawings that belong to a moment */}
          <DrawingMarkers key={`drawings-${parsedDemo?.id}`} maxTicks={maxTicks} isMobile={isMobile} />

          {!isMobile && hasDemo && <TimelineHover containerRef={timelineRef} maxTicks={maxTicks} />}

          {/* Bookmark markers */}
          {bookmarks.map(bookmarkTick => (
            <div
              key={`bookmark-marker-${bookmarkTick}`}
              className="absolute top-1/2 h-3 w-1 -translate-y-1/2 cursor-pointer rounded-sm bg-amber-400 hover:bg-amber-300"
              style={{ left: `${((bookmarkTick - 1) / (maxTicks - 1)) * 100}%` }}
              onClick={() => seekFromPanel(bookmarkTick)}
            />
          ))}
        </div>

        {hasDemo ? (
          <div className="mt-2 flex items-center justify-between">
            {/* Rounds (Jump to round) */}

            <div className="flex min-w-0 items-center text-sm">
              <div className="text-outline mr-2">Round</div>

              {/* On phones one line that scrolls sideways: the followed player's card stands right above this panel */}
              <div className={cn('flex', isMobile && 'mr-2 overflow-x-auto [scrollbar-width:none]')}>
                <RoundButtons rounds={rounds} isMobile={isMobile} onClickRound={onClickRound} />
              </div>
            </div>

            <DriverNote />

            {/* Duration (Current Time / Total Time) */}

            <div className="text-outline shrink-0 text-sm">
              <DurationText maxTicks={maxTicks} />
            </div>
          </div>
        ) : (
          <div className="text-outline mt-2 text-center text-sm">No demo loaded</div>
        )}
      </div>
    </div>
  )
}

//
// ─── HIGHLANDER TIMELINE MARKERS (contract section 5 F5) ───────────────────────
//
// Markers by category, each with its own setting: medic (uber pops, medic drops), objective (captures, round
// wins, overtime, setup end), spy (backstabs, Dead Ringer feigns, sappers, decloaks) and engineer (sentries built
// and destroyed). They sit just above the slider at playback tick = cache tick + 2; hovering shows the clock
// time and what happened, clicking seeks there. Memoized: the list only changes with the extras or the toggles,
// and PlaybackPanel re-renders on every playback tick, so both components are React.memo with primitive or
// stable props (the seek callback lives at module level) and the strip renders only when its list changes.

const MARKER_SIZE = 9

const seekToMarker = (tick: number) => {
  goToTickAction(tick)
  focusMainCanvas()
}

const markerColor = (m: TimelineMarker) =>
  m.team === 2 ? TEAM_HUD.red : m.team === 3 ? TEAM_HUD.blue : m.shape === 'overtime' ? '#ffd23f' : '#e5e7eb'

const MarkerShape = ({ m }: { m: TimelineMarker }) => {
  const c = markerColor(m)
  const s = MARKER_SIZE
  const stroke = { stroke: '#000', strokeOpacity: 0.6, strokeWidth: 0.8 }
  switch (m.shape) {
    case 'uber':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M5 1 L9.5 9 H0.5 Z" fill={c} {...stroke} /></svg>
    case 'drop':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5" stroke={c} strokeWidth="2.4" strokeLinecap="round" /></svg>
    case 'capture':
      return <svg width={s} height={s + 2} viewBox="0 0 10 12"><path d="M1.5 0.5 V11.5" stroke="#e5e7eb" strokeWidth="1.3" /><path d="M2 1 H9.5 L7.5 3.5 L9.5 6 H2 Z" fill={c} /></svg>
    case 'roundWin':
      return <svg width={4} height={18} viewBox="0 0 4 18"><rect x="0.5" y="0" width="3" height="18" rx="1" fill={c} {...stroke} /></svg>
    case 'overtime':
      return <svg width={s} height={s} viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.6" fill="none" stroke={c} strokeWidth="1.8" /></svg>
    case 'setup':
      return <svg width={4} height={s + 2} viewBox="0 0 4 12"><rect x="1" y="0" width="2" height="12" fill="#e5e7eb" /></svg>
    case 'backstab':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M1 9 L7.5 2.5 L9 1 L8.2 3.6 L2.2 9.6 Z" fill={c} {...stroke} /></svg>
    case 'feign':
      return <svg width={s} height={s} viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.8" fill="none" stroke={c} strokeWidth="1.4" strokeDasharray="2 1.5" /></svg>
    case 'sapped':
      return <svg width={s} height={s} viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill={c} {...stroke} /><path d="M3 5 H7" stroke="#111" strokeWidth="1.4" /></svg>
    case 'decloak':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M0.8 5 C2.5 2 7.5 2 9.2 5 C7.5 8 2.5 8 0.8 5 Z" fill="none" stroke={c} strokeWidth="1.2" /><circle cx="5" cy="5" r="1.5" fill={c} /></svg>
    case 'sentryBuilt':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M5 1 L9.5 9 H0.5 Z" fill="none" stroke={c} strokeWidth="1.6" /></svg>
    case 'sentryDestroyed':
      return <svg width={s} height={s} viewBox="0 0 10 10"><path d="M5 1 L9.5 9 H0.5 Z" fill="none" stroke={c} strokeWidth="1.3" /><path d="M3 4 L7 8 M7 4 L3 8" stroke={c} strokeWidth="1.3" /></svg>
  }
}

const HlTimelineMarkers = React.memo(({ maxTicks }: { maxTicks: number }) => {
  const enabled = useHlSetting<boolean>('enabled')
  const on = useHlSetting<boolean>('hud.timelineMarkers')
  const medic = useHlSetting<boolean>('hud.timelineMedic')
  const objective = useHlSetting<boolean>('hud.timelineObjective')
  const spy = useHlSetting<boolean>('hud.timelineSpy')
  const engineer = useHlSetting<boolean>('hud.timelineEngineer')
  const x = useExtras()
  const demo = useInstance(state => state.parsedDemo)
  const markers = useMemo(
    () => (enabled && on && x && demo ? enabledTimelineMarkers(demo, x, { medic, objective, spy, engineer }) : []),
    [enabled, on, x, demo, medic, objective, spy, engineer]
  )
  if (markers.length === 0 || maxTicks <= 1) return null
  return <MarkerStrip markers={markers} maxTicks={maxTicks} onSeek={seekToMarker} />
})

const MarkerStrip = React.memo(
  ({ markers, maxTicks, onSeek }: { markers: TimelineMarker[]; maxTicks: number; onSeek: (tick: number) => void }) => {
    timelineStripStats.renders++
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-[calc(50%+6px)] h-[18px]" data-hl-layout="timeline">
        {markers.map((m, i) => (
          <div
            key={`${m.tick}-${m.shape}-${i}`}
            title={m.text}
            className="pointer-events-auto absolute bottom-0 flex -translate-x-1/2 cursor-pointer items-end opacity-90 hover:scale-150 hover:opacity-100"
            style={{ left: `${((Math.min(maxTicks, m.tick) - 1) / (maxTicks - 1)) * 100}%`, transformOrigin: 'bottom center' }}
            onClick={() => onSeek(m.tick)}
          >
            <MarkerShape m={m} />
          </div>
        ))}
      </div>
    )
  }
)
