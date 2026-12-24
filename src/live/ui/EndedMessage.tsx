import { useEffect } from 'react'

import { dismissEnded } from '../session'
import { LIVE_LIMITS } from '../shared/protocol'
import type { EndReason } from '../store'

const TEXTS: Record<EndReason, { title: string; text: string; canReload?: boolean }> = {
  notFound: {
    title: 'This session is gone',
    text: 'Sessions are deleted some time after the last visit. Ask for a new link.',
  },
  version: {
    title: 'This page is out of date',
    text: 'Reload it to join the session.',
    canReload: true,
  },
  full: {
    title: 'This session is full',
    text: `Up to ${LIVE_LIMITS.people} people can be in one session.`,
  },
  closed: {
    title: 'This session is closed',
    text: 'The host lets nobody new in right now. Ask them to open it.',
  },
  kicked: {
    title: 'You were removed from the session',
    text: 'The host took you out. You can go on watching by yourself.',
  },
  replaced: {
    title: 'You are in this session somewhere else',
    text: 'The session went on in another tab or window, so this one left it.',
  },
  tooFast: {
    title: 'The session broke off',
    text: 'This page sent more than the server takes. Reload it to come back.',
    canReload: true,
  },
  badMessage: {
    title: 'The session broke off',
    text: 'The server did not understand this page. Reload it to come back.',
    canReload: true,
  },
  shutdown: {
    title: 'The session server was stopped',
    text: 'The session is kept. Open its link again in a while.',
  },
  unreachable: {
    title: 'The session server does not answer',
    text: 'You may be offline, or the server is down. Try again in a moment.',
  },
}

/** Why there is no session any more, or none came about. */
export const EndedMessage = ({ reason }: { reason: EndReason }) => {
  const { title, text, canReload } = TEXTS[reason]

  // Before the other handlers: Esc closes what is on top. The focus stays where it is, or the next Space would close it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      dismissEnded()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    // Over the panels, also the one that greets newcomers
    <div className="ui-layer hud-keep z-[2000000001] items-center justify-center px-4 pb-[8vh]">
      <div
        className="w-[min(360px,100%)] rounded-3xl bg-[#1c1c1c]/95 px-6 py-5 text-center ring-1 ring-white/15"
        role="alert"
      >
        <div className="text-base font-bold">{title}</div>
        <div className="mt-1.5 text-sm text-white/70">{text}</div>
        <div className="mt-4 flex justify-center gap-2 text-sm">
          {canReload && (
            <button
              type="button"
              className="rounded-lg bg-white px-3 py-2 font-medium text-black transition-colors hover:bg-white/90 touch:min-h-[44px]"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          )}
          <button
            type="button"
            className="rounded-lg bg-white/10 px-3 py-2 transition-colors hover:bg-white/15 touch:min-h-[44px]"
            onClick={dismissEnded}
          >
            {canReload ? 'Not now' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  )
}
