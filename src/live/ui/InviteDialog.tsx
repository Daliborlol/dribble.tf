import { useEffect, useRef, type KeyboardEvent } from 'react'

import { UIPanelType } from '@constants/types'
import { focusMainCanvasIfIdle, isTouchScreen } from '@utils/misc'
import { cn } from '@utils/styling'
import { toggleUIPanelAction } from '@zus/actions'

import { declineInvitation, joinInvitation } from '../session'
import { useLive } from '../store'
import { ProfileFields, useProfile } from './ProfileFields'

const whoIsThere = (people: number) =>
  people === 0 ? 'Nobody is there right now.' : people === 1 ? 'One person is there.' : `${people} people are there.`

/** Someone has opened a session's link: who invites them, and what they want to be called. */
export const InviteDialog = () => {
  const host = useLive(state => state.invitation?.host)
  const people = useLive(state => state.invitation?.people ?? 0)
  const profile = useProfile()
  const dialog = useRef<HTMLDivElement>(null)
  const { who } = profile

  useEffect(() => {
    // The panel that greets newcomers would stand behind the question
    for (const name of Object.values(UIPanelType)) toggleUIPanelAction(name, false)
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus()
    return () => focusMainCanvasIfIdle()
  }, [])

  const join = () => {
    if (who) void joinInvitation(who)
  }

  // The viewer behind is only to be looked at: it gets no key, and Tab stays inside
  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation()
    if (event.key === 'Escape') declineInvitation()
    if (event.key !== 'Tab') return
    const stops = dialog.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)')
    if (!stops?.length) return
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    if (document.activeElement !== edge) return
    event.preventDefault()
    stops[event.shiftKey ? stops.length - 1 : 0].focus()
  }

  return (
    <div
      className="ui-layer hud-keep z-[2000000001] items-center justify-center bg-black/50 max-md:items-start max-md:pt-[14vh]"
      // A click beside the name field leaves the keyboard in it
      onMouseDown={event => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      {/* The layer lets the pointer through; this does not */}
      <div className="absolute inset-0" aria-hidden />
      <div
        ref={dialog}
        className="relative w-[min(360px,100%-2rem)] rounded-3xl bg-[#111]/95 p-6 outline-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby="live-invite-title"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div id="live-invite-title" className="break-words text-lg font-bold leading-snug">
          {host ? `${host} invites you to watch together` : 'You are invited to watch together'}
        </div>
        <div className="mt-1 text-sm text-white/60">{whoIsThere(people)}</div>

        <div className="mt-5">
          {/* On touch the keyboard would cover half of it before one has read a word */}
          <ProfileFields profile={profile} autoFocus={!isTouchScreen()} onSubmit={join} onCancel={declineInvitation} />
        </div>

        <div className="mt-5 flex items-center justify-end gap-2 text-sm">
          <button
            type="button"
            className="rounded-lg px-3 py-2 text-white/60 transition-colors hover:text-white touch:min-h-[44px]"
            onClick={declineInvitation}
          >
            Not now
          </button>
          <button
            type="button"
            disabled={!who}
            className={cn(
              'rounded-lg px-5 py-2 font-medium transition-colors touch:min-h-[44px]',
              who ? 'bg-white text-black hover:bg-white/90' : 'cursor-not-allowed bg-white/10 text-white/40'
            )}
            onClick={join}
          >
            Join
          </button>
        </div>
      </div>
    </div>
  )
}
