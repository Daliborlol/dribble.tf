import { cn } from '@utils/styling'
import type { Shortcut } from '@constants/shortcuts'
import { useHlSetting } from '@highlander/extras/hooks'

/** One line of a shortcut list: what it does, then its keys. Greyed while Highlander is off and it needs it. */
export const ShortcutRow = ({ shortcut }: { shortcut: Shortcut }) => {
  const highlanderOn = useHlSetting<boolean>('enabled')
  const inert = shortcut.highlander && !highlanderOn

  return (
    <div
      className={cn('mb-1 flex items-center last:mb-0', inert && 'opacity-40')}
      title={inert ? 'Needs the Highlander features (Settings, General)' : undefined}
    >
      <span className="flex-1 pr-2">{shortcut.label}</span>
      {shortcut.keys.map(key => (
        <kbd key={key} className="ml-1 whitespace-nowrap">
          {key}
        </kbd>
      ))}
    </div>
  )
}
