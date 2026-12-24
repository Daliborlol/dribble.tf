import { memo, useEffect, useRef, useState, type ReactNode } from 'react'

import { openBoardFile, saveBoardFile } from '@board/boardFile'
import { CrownIcon, IoMdPlayIcon, PeopleIcon } from '@components/Misc/Icons'
import { TogglePanel, TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import { UIPanelType } from '@constants/types'
import { useIsMobile } from '@utils/hooks'
import { cn } from '@utils/styling'
import { toggleUIPanelAction } from '@zus/actions'
import { useStore } from '@zus/store'

import { followPerson, stopFollowing } from '../follow'
import {
  closeDoor,
  copySessionLink,
  gatherEveryone,
  handOver,
  kickPerson,
  leaveSession,
  lockDrawing,
  mutePerson,
  openInvitation,
  sessionLink,
  setProfile,
  startSession,
} from '../session'
import type { Person } from '../shared/protocol'
import { isInSession, selectDriver, selectIsDriver, selectIsHost, selectSelf, useLive } from '../store'
import { Avatar } from './Avatar'
import { describePerson } from './people'
import { ProfileFields, useProfile } from './ProfileFields'

const CONFIRM_MS = 3000

const Button = ({
  children,
  onClick,
  kind = 'secondary',
  disabled,
  className,
}: {
  children: ReactNode
  onClick: () => void
  kind?: 'primary' | 'secondary' | 'danger'
  disabled?: boolean
  className?: string
}) => (
  <button
    type="button"
    disabled={disabled}
    className={cn(
      'rounded-md px-2.5 py-1.5 text-xs transition-colors touch:min-h-[40px] touch:px-[12px] touch:text-[13px]',
      kind === 'primary' && 'bg-white font-medium text-black hover:bg-white/90',
      kind === 'secondary' && 'bg-white/10 hover:bg-white/15',
      kind === 'danger' && 'bg-red-500/15 text-red-200 hover:bg-red-500/25',
      disabled && 'cursor-not-allowed bg-white/10 text-white/40 hover:bg-white/10',
      className
    )}
    onClick={onClick}
  >
    {children}
  </button>
)

/** Does it with the second click; the first one asks. */
const ConfirmButton = ({ label, question, onConfirm }: { label: string; question: string; onConfirm: () => void }) => {
  const [isAsking, setIsAsking] = useState(false)
  useEffect(() => {
    if (!isAsking) return
    const timer = setTimeout(() => setIsAsking(false), CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [isAsking])

  return (
    <Button
      kind="danger"
      className={cn(isAsking && 'bg-red-500/60 text-white hover:bg-red-500/70')}
      onClick={() => {
        if (isAsking) onConfirm()
        setIsAsking(!isAsking)
      }}
    >
      {isAsking ? question : label}
    </Button>
  )
}

const Title = ({ children }: { children: ReactNode }) => (
  <div className="mb-2 mt-5 text-xs font-black uppercase opacity-60">{children}</div>
)

const Switch = ({
  label,
  hint,
  isOn,
  onChange,
}: {
  label: string
  hint: string
  isOn: boolean
  onChange: (isOn: boolean) => void
}) => (
  <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5 touch:min-h-[44px]">
    <span>
      <span className="block text-sm font-semibold touch:text-[14px]">{label}</span>
      <span className="block text-xs text-white/50 touch:text-[12px]">{hint}</span>
    </span>
    <input type="checkbox" className="h-4 w-4 shrink-0" checked={isOn} onChange={() => onChange(!isOn)} />
  </label>
)

//
// ─── BEFORE A SESSION ───────────────────────────────────────────────────────────
//

const StartForm = ({ isOpen }: { isOpen: boolean }) => {
  const isStarting = useLive(state => state.status === 'joining' && !state.invitation)
  const leftSessionId = useLive(state => state.leftSessionId)
  // Read again whenever the panel opens: another session may have changed the name
  return (
    <>
      {leftSessionId && (
        <div className="mb-4 flex items-center gap-3 rounded-lg bg-white/10 py-2 pl-3 pr-2 text-xs touch:text-[13px]">
          <span className="flex-1">You left. The drawings stay in the session for a while.</span>
          <Button className="shrink-0" onClick={() => void openInvitation(leftSessionId)}>
            Go back
          </Button>
        </div>
      )}
      <p className="text-sm text-white/70">
        Watch the same demo together by link, follow each other's view and draw on the map.
      </p>
      <div className="mt-4">
        <StartFields key={String(isOpen)} isStarting={isStarting} />
      </div>
    </>
  )
}

const StartFields = ({ isStarting }: { isStarting: boolean }) => {
  const profile = useProfile()
  const { who } = profile
  const start = () => {
    if (who && !isStarting) void startSession(who)
  }
  return (
    <>
      <ProfileFields profile={profile} onSubmit={start} />
      <Button
        kind="primary"
        disabled={!who || isStarting}
        className="mt-4 w-full rounded-lg py-2 text-sm"
        onClick={start}
      >
        {isStarting ? 'Starting ...' : 'Start session'}
      </Button>
    </>
  )
}

//
// ─── IN A SESSION ───────────────────────────────────────────────────────────────
//

const InviteLink = () => {
  const link = useLive(({ sessionId }) => (sessionId ? sessionLink() : ''))
  const isClosed = useLive(state => !!state.room?.closed)
  const keepDays = useLive(state => Math.floor(state.keepDays))
  const field = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<'idle' | 'copied' | 'refused'>('idle')

  useEffect(() => {
    if (state !== 'copied') return
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])

  const copy = async () => {
    const isCopied = await copySessionLink()
    setState(isCopied ? 'copied' : 'refused')
    if (!isCopied) field.current?.select()
  }

  return (
    <div>
      <div className="flex gap-2">
        <input
          ref={field}
          readOnly
          value={link}
          aria-label="Link to this session"
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-white/80 outline-none transition-colors focus:border-white/30 touch:text-[16px]"
          onFocus={({ currentTarget }) => currentTarget.select()}
        />
        <Button kind="primary" className="min-w-[6.5rem] rounded-lg px-3 text-sm" onClick={copy}>
          {state === 'copied' ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      <div className="mt-1.5 text-xs text-white/50 touch:text-[12px]" role="status">
        {state === 'refused'
          ? 'The browser does not allow it here. Copy the marked link yourself.'
          : isClosed
            ? 'The session is closed: nobody new gets in by this link.'
            : `Everyone with this link can join.${keepDays >= 1 ? ` It works until ${keepDays === 1 ? '1 day' : `${keepDays} days`} after the last visitor.` : ''}`}
      </div>
    </div>
  )
}

const PersonRow = ({ person }: { person: Person }) => {
  const { id, name } = person
  const people = useLive(state => state.people)
  const room = useLive(state => state.room)
  const isSelf = useLive(state => state.selfId === id)
  const isFollowed = useLive(state => state.followingId === id)
  const isHost = useLive(selectIsHost)
  const mayHandOver = useLive(state => selectIsHost(state) || selectIsDriver(state))
  const [isExpanded, setIsExpanded] = useState(false)
  const isDriver = room?.driverId === id
  const isRoomHost = room?.hostId === id

  // What the icons say is left out of the line, but not for those who cannot see them
  const facts = describePerson(person, room, people)
  const line = facts.filter(fact => fact !== 'Host' && fact !== 'Controls the playback').join(' · ')
  const hasMore = !isSelf && mayHandOver

  return (
    <li className={cn('rounded-xl px-2 py-1.5', isExpanded && 'bg-white/[0.06]')}>
      <div className="flex min-h-[32px] items-center gap-3 touch:min-h-[44px]">
        <Avatar person={person} isFollowed={isFollowed} />

        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1.5 text-sm font-medium touch:text-[14px]">
            <span className="truncate" title={name}>
              {name}
            </span>
            {isSelf && <span className="shrink-0 font-normal text-white/50">you</span>}
            {isRoomHost && (
              <span className="shrink-0 text-amber-300" title="Host" role="img" aria-label="Host">
                <CrownIcon className="h-[14px] w-[14px]" />
              </span>
            )}
            {isDriver && (
              <span className="shrink-0" title="Controls the playback" role="img" aria-label="Controls the playback">
                <IoMdPlayIcon className="h-[13px] w-[13px]" />
              </span>
            )}
          </div>
          {line && <div className="truncate text-xs text-white/50 touch:text-[12px]">{line}</div>}
        </div>

        {!isSelf && (
          <Button
            kind={isFollowed ? 'primary' : 'secondary'}
            className="shrink-0"
            onClick={() => (isFollowed ? stopFollowing() : followPerson(id))}
          >
            {isFollowed ? 'Following' : 'Follow'}
          </Button>
        )}
        {hasMore && (
          <button
            type="button"
            aria-label={`More for ${name}`}
            aria-expanded={isExpanded}
            className="-mx-1.5 inline-flex h-[28px] w-[24px] shrink-0 items-center justify-center rounded-md text-white/50 transition-colors hover:text-white touch:h-[44px] touch:w-[36px]"
            onClick={() => setIsExpanded(!isExpanded)}
          >
            <span className={cn('text-[10px] transition-transform', isExpanded && 'rotate-180')}>▼</span>
          </button>
        )}
      </div>

      {hasMore && isExpanded && (
        <div className="mb-1 mt-2 flex flex-wrap gap-1.5">
          {!isDriver && <Button onClick={() => handOver(id)}>Hand over the playback</Button>}
          {isHost && (
            <>
              <Button onClick={() => mutePerson(id, person.canDraw)}>
                {person.canDraw ? 'No drawing' : 'Let draw again'}
              </Button>
              <ConfirmButton label="Remove" question="Really remove?" onConfirm={() => kickPerson(id)} />
            </>
          )}
        </div>
      )}
    </li>
  )
}

const People = () => {
  const people = useLive(state => state.people)
  const selfId = useLive(state => state.selfId)
  const self = people.filter(({ id }) => id === selfId)
  const others = people.filter(({ id }) => id !== selfId)
  return (
    <ul className="-mx-2 max-h-[264px] overflow-y-auto short:max-h-none short:overflow-visible max-md:max-h-[40vh]">
      {[...self, ...others].map(person => (
        <PersonRow key={person.id} person={person} />
      ))}
    </ul>
  )
}

const DirectorButtons = () => {
  const isHost = useLive(selectIsHost)
  const isDriver = useLive(selectIsDriver)
  const isAlone = useLive(state => state.people.length < 2)
  const driver = useLive(state => selectDriver(state)?.name)
  const selfId = useLive(state => state.selfId)
  if (!isHost && !isDriver) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      <Button disabled={isAlone} onClick={gatherEveryone}>
        Bring everyone here
      </Button>
      {isHost && !isDriver && selfId && (
        <Button className="max-w-full truncate" onClick={() => handOver(selfId)}>
          Take the playback back{driver ? ` from ${driver}` : ''}
        </Button>
      )}
    </div>
  )
}

const HostRules = () => {
  const isHost = useLive(selectIsHost)
  const isLocked = useLive(state => !!state.room?.drawLocked)
  const isClosed = useLive(state => !!state.room?.closed)
  if (!isHost) {
    return isLocked ? <div className="mt-3 text-xs text-white/50">Only the host draws right now.</div> : null
  }
  return (
    <>
      <Title>For everyone</Title>
      <Switch label="Only I draw" hint="The others can still point." isOn={isLocked} onChange={lockDrawing} />
      <Switch label="Nobody new" hint="Who is in already can come back." isOn={isClosed} onChange={closeDoor} />
    </>
  )
}

const Drawings = () => {
  const fileInput = useRef<HTMLInputElement>(null)
  return (
    <>
      <Title>Drawings</Title>
      <div className="flex flex-wrap gap-1.5">
        <Button onClick={saveBoardFile}>Save to a file</Button>
        <Button onClick={() => fileInput.current?.click()}>Load a file</Button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={({ target }) => {
            const [file] = target.files ?? []
            if (file) void openBoardFile(file)
            target.value = '' // so that the same file can be picked again
          }}
        />
      </div>
    </>
  )
}

const OwnProfile = ({ onDone }: { onDone: () => void }) => {
  const self = useLive(selectSelf)
  const profile = useProfile(self)
  const { who } = profile
  const save = () => {
    if (!who) return
    void setProfile(who)
    onDone()
  }
  // It opens at the end of the list, where most of it would be out of sight
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.scrollIntoView({ block: 'nearest' }), [])
  return (
    <div ref={box} className="mt-2 scroll-mb-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <ProfileFields profile={profile} autoFocus onSubmit={save} onCancel={onDone} />
      <div className="mt-3 flex gap-1.5">
        <Button kind="primary" disabled={!who} onClick={save}>
          Save
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  )
}

const Running = ({ isOpen }: { isOpen: boolean }) => {
  const isReconnecting = useLive(state => state.status === 'reconnecting')
  const upload = useLive(state => state.upload)
  const [isEditing, setIsEditing] = useState(false)
  useEffect(() => {
    if (!isOpen) setIsEditing(false)
  }, [isOpen])

  return (
    <>
      {isReconnecting && (
        <div className="mb-3 rounded-lg bg-amber-400/15 px-3 py-2 text-xs text-amber-200" role="status">
          Connection lost. Trying again ... What you draw meanwhile is sent later.
        </div>
      )}

      <InviteLink />

      {upload !== undefined && (
        <div className="relative mt-3 overflow-hidden rounded-lg bg-white/10 px-3 py-2 text-xs">
          <div className="absolute inset-y-0 left-0 bg-white/20" style={{ width: `${upload}%` }} />
          <span className="relative">Sending the demo to the others ... {upload}%</span>
        </div>
      )}

      <Title>People</Title>
      <People />
      <DirectorButtons />
      <HostRules />
      <Drawings />

      <Title>You</Title>
      {isEditing ? (
        <OwnProfile onDone={() => setIsEditing(false)} />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <Button onClick={() => setIsEditing(true)}>Change name and colour</Button>
          <ConfirmButton label="Leave session" question="Really leave?" onConfirm={leaveSession} />
        </div>
      )}
    </>
  )
}

/** The toolbar button and panel of a session: start, link, people, rights, leave. */
export const SessionPanel = memo(() => {
  const isOpen = useStore(state => state.ui.activePanels.includes(UIPanelType.SESSION))
  const isLive = useLive(isInSession)
  const people = useLive(state => state.people.length)
  const isMobile = useIsMobile()

  const togglePanel = () => {
    for (const name of Object.values(UIPanelType)) {
      if (name !== UIPanelType.SESSION) toggleUIPanelAction(name, false)
    }
    toggleUIPanelAction(UIPanelType.SESSION)
  }

  return (
    <div className="flex items-start">
      <TogglePanelButton
        label={isLive ? `Session, ${people} ${people === 1 ? 'person' : 'people'}` : 'Watch together'}
        active={isOpen}
        className={cn(isLive && 'flex-col gap-0.5')}
        onClick={togglePanel}
      >
        <PeopleIcon />
        {isLive && <span className="text-[9px] font-bold leading-none">{people}</span>}
      </TogglePanelButton>

      <TogglePanel
        showCloseButton
        isOpen={isOpen}
        // Beside the toolbar's lowest buttons a phone on its side has no room left for it
        className="bg-pp-panel/90 short:fixed short:left-[3.75rem] short:top-2"
        onClickClose={togglePanel}
      >
        <div className="w-[min(380px,calc(100vw-2rem))] pb-2 pt-6 max-md:w-auto max-md:pt-0">
          <div className="mb-3 mr-8 px-6 text-sm font-semibold">
            {isLive ? `Session (${people})` : 'Watch together'}
          </div>
          <div
            className={cn(
              'px-6 pb-4',
              !isMobile &&
                'max-h-[min(70vh,calc(100vh-22rem))] overflow-y-auto overscroll-contain short:max-h-[calc(100vh-6rem)]'
            )}
          >
            {isLive ? <Running isOpen={isOpen} /> : <StartForm isOpen={isOpen} />}
          </div>
        </div>
      </TogglePanel>
    </div>
  )
})

export default SessionPanel
