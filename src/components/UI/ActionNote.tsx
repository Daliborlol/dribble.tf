import { useState } from 'react'
import { motion } from 'framer-motion'

import { useStore } from '@zus/store'

import { EventHistoryText } from './EventHistoryText'

// Text stays a moment to be read, and until a hidden bar has faded in; the icons of play and seek do not
const TEXT_S = 1.6
const ICON_S = 0.6

type ActionNoteProps = {
  className?: string
  /** A text that already stands somewhere else. */
  except?: string | null
}

/** What the last key or tool has done, or why it did nothing. The playback bar shows it, or the drawing bar over it. */
export const ActionNote = ({ className, except }: ActionNoteProps) => {
  const note = useStore(state => state.eventHistory[0])
  const seconds = note?.value ? TEXT_S : ICON_S
  // One bar takes over from the other: what is over by then does not come again
  const [seen] = useState(() =>
    note && Date.now() - note.timestamp > seconds * 1000 ? note : undefined
  )
  if (!note || note === seen || (except && note.value === except)) return null

  return (
    <div className={className}>
      <motion.div
        key={`${note.type}.${note.timestamp}`}
        className="pointer-events-none inline-block rounded-3xl bg-black/70 p-2"
        initial={{ opacity: 1, y: 4 }}
        animate={{ opacity: note.value ? [1, 1, 0] : 0, y: 0 }}
        transition={{ duration: seconds }}
      >
        <EventHistoryText {...note} />
      </motion.div>
    </div>
  )
}
