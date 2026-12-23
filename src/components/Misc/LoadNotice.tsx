import { motion } from 'framer-motion'

import { useInstance } from '@zus/store'
import { clearNotice } from '@utils/notice'

/** Shows the load notice (see @utils/notice): a wait such as the demos.tf lookup, or a load that failed. */
export const LoadNotice = () => {
  const notice = useInstance(state => state.notice)

  if (!notice) return null

  return (
    <div className="ui-layer hud-keep top-24 items-start justify-center px-4">
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="relative max-w-md rounded-lg bg-pp-panel/90 px-5 py-3 text-center"
        role={notice.state === 'error' ? 'alert' : 'status'}
      >
        {notice.state === 'status' && <div>{notice.message}</div>}

        {notice.state === 'error' && (
          <>
            <div className="px-5 font-bold">{notice.title}</div>
            <div className="mt-1 break-words text-sm opacity-70">{notice.message}</div>
            {notice.link && (
              <a
                href={notice.link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block text-sm underline opacity-90 hover:opacity-100"
              >
                {notice.link.label}
              </a>
            )}
            <button
              type="button"
              className="absolute right-1 top-1 inline-flex h-8 w-8 items-center justify-center text-lg leading-none opacity-60 hover:opacity-100"
              aria-label="Dismiss"
              onClick={clearNotice}
            >
              ×
            </button>
          </>
        )}
      </motion.div>
    </div>
  )
}
