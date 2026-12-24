import React, { useEffect, useRef, useState } from 'react'
import { useDropzone } from 'react-dropzone'
import * as Tooltip from '@radix-ui/react-tooltip'

import { TogglePanel, TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import { FaTrashIcon, TiInfoLargeIcon } from '@components/Misc/Icons'

import { getState, useInstance, useStore } from '@zus/store'
import {
  isDemoPickBlocked,
  toggleShortcutsAction,
  toggleUIPanelAction,
  onUploadDemoAction,
  openRecentDemoAction,
  loadEmptySceneMapAction,
  startAtTickAction,
} from '@zus/actions'
import { getDemoBookmarksKey } from '@utils/bookmarks'
import { getAsset, isTouchScreen } from '@utils/misc'
import { loadUrlDemoAction } from '@utils/embed'
import { openMatchLink, replaceDemoPageUrl } from '@utils/matchLink'
import { clearNotice } from '@utils/notice'
import { RecentDemo, deleteRecentDemo, listRecentDemos } from '@utils/recentDemos'
import { getDurationFromTicks } from '@utils/parser'
import { MAP_NAME_SEARCH_MAP } from '@constants/mappings'
import { SHORTCUTS, TOUCH_CONTROLS } from '@constants/shortcuts'
import { useHlSetting } from '@highlander/extras/hooks'

//
// ─── ABOUT PANEL ────────────────────────────────────────────────────────────────
//

const TFTV_URL = 'https://www.teamfortress.tv/57837/dribble-tf-stv-demo-replay-in-browser'
const GITHUB_URL = `https://www.github.com/bryjch/dribble.tf`

const BASIC_SHORTCUTS = Object.values(SHORTCUTS)
  .flatMap(({ items }) => items)
  .filter(({ basic }) => basic)

/** Opens a demo by link, the same as pasting the link anywhere on the page. */
const DemoLinkField = () => {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="mt-4 text-sm"
      onSubmit={event => {
        event.preventDefault()
        setError(openMatchLink(value))
      }}
    >
      <div className="flex gap-2">
        <input
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="or a link: demos.tf/... or a .dem file"
          aria-label="Link to a demo"
          aria-invalid={!!error}
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-1.5 outline-none transition-colors focus:border-white/30"
          value={value}
          onChange={event => {
            setValue(event.target.value)
            setError(null)
          }}
        />
        <button
          type="submit"
          className="rounded-lg bg-white/10 px-3 py-1.5 transition-all enabled:hover:bg-white enabled:hover:text-black disabled:opacity-40"
          disabled={!value.trim()}
        >
          Open
        </button>
      </div>
      {error && (
        <div className="mt-1 text-xs opacity-70" role="alert">
          {error}
        </div>
      )}
    </form>
  )
}

const formatSize = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`

const formatTime = (ticks: number) => getDurationFromTicks(ticks).formatted

/** The demos this browser keeps (@utils/recentDemos), opened again where playback was left. */
const RecentDemos = ({ isOpen }: { isOpen: boolean }) => {
  const isEnabled = useStore(state => state.settings.ui.recentDemos)
  const openKey = useInstance(({ parsedDemo }) => parsedDemo && getDemoBookmarksKey(parsedDemo))
  const [demos, setDemos] = useState<RecentDemo[]>([])

  const readDemos = async () => setDemos(await listRecentDemos())

  useEffect(() => {
    if (isOpen) readDemos()
  }, [isOpen, isEnabled])

  if (demos.length === 0) return null

  // No width of its own: a long file name is cut and does not widen the panel
  return (
    <div className="mt-10 w-0 min-w-full">
      <div className="mb-2 flex justify-between text-xs opacity-60">
        <p className="font-black uppercase">Recent demos</p>
        <span>{formatSize(demos.reduce((sum, { bytes }) => sum + bytes, 0))} in this browser</span>
      </div>

      {demos.map(({ key, name, map, bytes, ticks, openedAt, left }) => (
        <div key={key} className="-mx-2 flex items-center rounded-lg transition-colors hover:bg-white/10">
          <button
            className="min-w-0 flex-1 px-2 py-1.5 text-left"
            title={`${name}\nOpened ${new Date(openedAt).toLocaleString()}`}
            onClick={async () => {
              await openRecentDemoAction(key)
              readDemos()
            }}
          >
            <div className="truncate text-sm">{name}</div>
            <div className="truncate text-xs text-white/50">
              {map} &middot; {key === openKey && <span className="text-white">open &middot; </span>}
              {left && `${formatTime(left.tick)} / `}
              {formatTime(ticks)} &middot; {formatSize(bytes)}
            </div>
          </button>

          <button
            className="flex-shrink-0 rounded p-3 text-white/25 transition-colors hover:text-white"
            onClick={async () => {
              await deleteRecentDemo(key)
              readDemos()
            }}
            aria-label={`Delete the copy of ${name}`}
            title="Delete this copy"
          >
            <FaTrashIcon className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

export const AboutPanel = () => {
  const isOpen = useStore(state => state.ui.activePanels.includes('About'))
  const highlanderOn = useHlSetting<boolean>('enabled')
  const controls = isTouchScreen()
    ? TOUCH_CONTROLS.filter(({ highlander }) => highlanderOn || !highlander)
    : BASIC_SHORTCUTS

  const {
    open: openFileBrowser,
    getInputProps,
    acceptedFiles,
  } = useDropzone({
    noClick: true,
    noKeyboard: true,
    maxFiles: 1,
    multiple: false,
  })

  const sampleLoading = useRef(false)

  const toggleUIPanel = () => {
    toggleUIPanelAction('Settings', false)
    toggleUIPanelAction('MatchKillfeed', false)
    toggleUIPanelAction('Bookmarks', false)
    toggleUIPanelAction('Setups', false)
    toggleUIPanelAction('Session', false)
    toggleUIPanelAction('About')
  }

  const onClickDropSelectFile = async () => {
    openFileBrowser()
  }

  const onClickSampleDemo = async () => {
    if (sampleLoading.current || isDemoPickBlocked()) return
    sampleLoading.current = true

    // Skip to the juice
    const url = getAsset('/samples/i52_snakewater_gc.dem')
    const loaded = await loadUrlDemoAction({ url, name: 'i52_snakewater_gc.dem', tick: 1000, isSample: true })
    sampleLoading.current = false
    if (loaded) startAtTickAction(loaded.tick)
  }

  const onClickMapName = async (mapName: string) => {
    if (isDemoPickBlocked()) return
    clearNotice()
    await loadEmptySceneMapAction(mapName)
    if (getState().scene.map === mapName && !useInstance.getState().parsedDemo) replaceDemoPageUrl()
  }

  useEffect(() => {
    if (acceptedFiles.length > 0) onUploadDemoAction(acceptedFiles)
  }, [acceptedFiles, onUploadDemoAction])

  return (
    <div className="flex items-start">
      <TogglePanelButton label="About" active={isOpen} onClick={toggleUIPanel}>
        <TiInfoLargeIcon />
      </TogglePanelButton>

      <TogglePanel showCloseButton isOpen={isOpen} onClickClose={toggleUIPanel}>
        <div className="max-h-[75vh] overflow-auto px-8 pb-12 pt-8">
          <div className="flex items-center">
            {/* Logo */}

            <img src="/logo192.png" alt="dribble.tf" className="mr-4 h-16 w-16" />

            <div className="w-full">
              {/* Title */}

              <Tooltip.Provider delayDuration={300}>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <div className="inline-block text-3xl font-bold leading-none tracking-tight">
                      dribble<span>.tf</span>
                    </div>
                  </Tooltip.Trigger>

                  <Tooltip.Portal>
                    <Tooltip.Content side="right" sideOffset={5}>
                      <div className="rounded-lg bg-pp-panel/80 px-4 py-3 text-sm">
                        Demo replay in browser <span className="opacity-30">but less epic</span> 😜
                      </div>
                      <Tooltip.Arrow className="fill-pp-panel/80" />
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
              </Tooltip.Provider>

              {/* External URLs */}

              <div className="flex text-xs">
                <a
                  href={TFTV_URL}
                  target="_blank"
                  rel="noopener referrer"
                  className="inline-block text-right underline opacity-60 transition-all hover:underline hover:opacity-100"
                >
                  teamfortress.tv
                </a>
                <div className="mx-1 opacity-60">/</div>
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noopener referrer"
                  className="inline-block text-left underline opacity-60 transition-all hover:underline hover:opacity-100"
                >
                  Github
                </a>
              </div>
            </div>
          </div>

          {/* Description */}

          <div className="mt-5">
            <p>Watch Team Fortress 2 STV demos in your browser.</p>
          </div>

          {/* Main CTAs */}

          <div className="mt-8 flex items-center justify-center text-sm">
            <input {...getInputProps()} />
            <button
              className="rounded-full border border-dashed px-3.5 py-1 transition-all hover:border-solid hover:bg-black hover:invert"
              onClick={onClickDropSelectFile}
            >
              Drop/select <code>.dem</code> file
            </button>

            <div className="mx-2">/</div>

            <button
              className="flex cursor-pointer items-center rounded-full bg-pp-accent-tertiary px-3.5 py-1 font-medium tracking-wide transition-all hover:bg-white hover:text-pp-accent-tertiary"
              onClick={onClickSampleDemo}
            >
              Load sample demo
            </button>
            {/* Spacer to make button look more balanced */}
            <div className="w-4" />
          </div>

          <DemoLinkField />

          <RecentDemos isOpen={isOpen} />

          {/* Controls */}

          <p className="mb-2 mt-10 text-xs font-black uppercase opacity-60">Controls</p>

          <div className="grid grid-cols-[auto,1fr] gap-y-1">
            {controls.map(({ keys, label }) => (
              <React.Fragment key={`controls-${label}`}>
                <div className="flex items-center">
                  <b className="flex-shrink-0">{keys.join(' / ')}</b>
                  <div className="mx-2 h-px w-full min-w-3 bg-white/10" />
                </div>
                <span>{label}</span>
              </React.Fragment>
            ))}
          </div>

          <button
            className="mt-3 rounded-lg bg-white/10 px-3 py-1.5 text-sm transition-all hover:bg-white/20"
            onClick={toggleShortcutsAction}
          >
            All keys <kbd className="ml-1">?</kbd>
          </button>

          {/* Supported Maps */}

          <p className="mb-2 mt-10 text-xs font-black uppercase opacity-60">Supported Maps</p>

          <div className="grid grid-cols-2 gap-y-1">
            {Object.keys(MAP_NAME_SEARCH_MAP)
              .sort((a, b) => a.localeCompare(b))
              .map(mapName => (
                <div key={`map-${mapName}`} className="flex justify-start">
                  <div
                    className="cursor-pointer hover:underline"
                    onClick={onClickMapName.bind(this, mapName)}
                  >
                    <span className="opacity-50">&bull;</span>
                    &nbsp;&nbsp;{mapName}
                  </div>
                </div>
              ))}
          </div>
        </div>
      </TogglePanel>
    </div>
  )
}
