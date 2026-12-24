import { useEffect, useRef, useState } from 'react'

import { CheckIcon } from '@components/Misc/Icons'
import { cn } from '@utils/styling'

import { readIdentity, type Identity } from '../identity'
import { LIVE_LIMITS, parseName, PERSON_COLORS } from '../shared/protocol'
import { inkOn } from './people'

/** The name and colour being typed, starting with what this browser remembers. `who` is there once the name is one. */
export const useProfile = (current?: Identity) => {
  const [name, setName] = useState(current?.name ?? '')
  const [color, setColor] = useState(current?.color)
  const isTouched = useRef(!!current)

  useEffect(() => {
    if (isTouched.current) return
    let isGone = false
    void readIdentity().then(stored => {
      // Someone who types faster than the storage answers keeps what they typed
      if (isGone || isTouched.current) return
      setName(stored.name ?? '')
      setColor(stored.color)
    })
    return () => {
      isGone = true
    }
  }, [])

  const parsed = parseName(name)
  const who: Identity | null = parsed ? { name: parsed, ...(color ? { color } : {}) } : null
  return {
    name,
    color,
    who,
    setName: (next: string) => {
      isTouched.current = true
      setName([...next].slice(0, LIVE_LIMITS.nameLength).join(''))
    },
    setColor: (next: string) => {
      isTouched.current = true
      setColor(next)
    },
  }
}

// Without a name for each, the build fails
const COLOR_NAMES: Record<(typeof PERSON_COLORS)[number], string> = {
  '#f8a300': 'Orange',
  '#40db14': 'Green',
  '#f800d7': 'Pink',
  '#9671d8': 'Purple',
  '#19d3c5': 'Turquoise',
  '#ffe14d': 'Yellow',
  '#ff8f6b': 'Salmon',
  '#b6ff5c': 'Lime',
  '#ffffff': 'White',
  '#c79a6b': 'Tan',
}

type Profile = ReturnType<typeof useProfile>

export const ProfileFields = ({
  profile: { name, color, setName, setColor },
  autoFocus,
  onSubmit,
  onCancel,
}: {
  profile: Profile
  autoFocus?: boolean
  onSubmit: () => void
  /** Esc in the name field. */
  onCancel?: () => void
}) => (
  <>
    <input
      type="text"
      value={name}
      autoFocus={autoFocus}
      placeholder="Your name"
      aria-label="Your name"
      autoComplete="nickname"
      enterKeyHint="go"
      // Below 16 px, iOS zooms the page to the field and leaves it so
      className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm outline-none transition-colors focus:border-white/30 touch:text-[16px]"
      onChange={({ target }) => setName(target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') onSubmit()
        if (event.key === 'Escape') {
          event.stopPropagation()
          if (onCancel) onCancel()
          else event.currentTarget.blur()
        }
      }}
    />

    <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Your colour">
      {PERSON_COLORS.map(option => (
        <button
          key={option}
          type="button"
          title={COLOR_NAMES[option]}
          aria-label={COLOR_NAMES[option]}
          aria-pressed={option === color}
          className={cn(
            'flex h-[26px] w-[26px] items-center justify-center rounded-full transition-transform hover:scale-110 touch:h-[36px] touch:w-[36px]',
            option === color && 'outline outline-2 outline-offset-2 outline-white'
          )}
          style={{ backgroundColor: option, color: inkOn(option) }}
          onClick={() => setColor(option)}
        >
          {option === color && <CheckIcon strokeWidth="3" />}
        </button>
      ))}
    </div>
  </>
)
