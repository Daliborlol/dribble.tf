import { useState } from 'react'

import { resetSettingsAction } from '@zus/actions'

const buttonClasses = 'rounded-xl border px-3 py-1 text-sm transition-colors'

export const ResetSettings = () => {
  const [confirming, setConfirming] = useState(false)

  if (!confirming) {
    return (
      <button
        className={`${buttonClasses} hover:bg-white/10`}
        onClick={() => setConfirming(true)}
      >
        Reset settings
      </button>
    )
  }

  return (
    <div>
      <div className="mb-3 text-sm opacity-80">
        Put every setting back to its default? Setups, bookmarks and the map centres you picked are kept.
      </div>
      <div className="flex gap-2">
        <button
          className={`${buttonClasses} border-red-500/50 bg-red-500/15 text-red-200 hover:bg-red-500/25`}
          onClick={() => {
            resetSettingsAction()
            setConfirming(false)
          }}
        >
          Reset
        </button>
        <button
          className={`${buttonClasses} hover:bg-white/10`}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
