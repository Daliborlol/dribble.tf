import { useEffect, useMemo } from 'react'
import { useGLTF } from '@react-three/drei'
import { motion } from 'framer-motion'

import { IoArrowForwardSharpIcon } from '@components/Misc/Icons'
import { GlobalKeyHandler } from '@components/Misc/GlobalKeyHandler'
import { DemoDropzone } from '@components/Misc/DemoDropzone'
import { LoadNotice } from '@components/Misc/LoadNotice'
import { DemoDrawing } from '@components/Misc/DemoDrawing'
import { ErrorBoundary, FailurePanel } from '@components/Misc/ErrorBoundary'
import { DemoViewer } from '@components/DemoViewer'
import {
  POVCameraTipPanel,
  SpectatorCameraTipPanel,
  RtsCameraTipPanel,
} from '@components/UI/CameraTipPanels'
import { HudHidden } from '@components/UI/HudHidden'

import { useStore, useInstance } from '@zus/store'
import { applySetupAction } from '@zus/actions'
import { useIsMobile } from '@utils/hooks'
import { isTouchScreen } from '@utils/misc'

const Viewer = () => {
  const parser = useStore(state => state.parser)
  const parsedDemo = useInstance(state => state.parsedDemo)
  const loadedMap = useStore(state => state.scene.map)
  const setupCameraBridge = useInstance(state => state.setupCameraBridge)
  const pendingSharedSetup = useStore(state => state.setups.pendingSharedSetup)
  const isMobile = useIsMobile()

  // Select the Map itself (the reducer replaces it on every download change, other updates keep it): a selector that
  // builds a new array re-rendered this page and DemoDrawing on every store update, i.e. every tick
  const downloads = useStore(state => state.downloads)
  const loadingDownloads = useMemo(
    () => Array.from(downloads.values()).filter(({ status }) => status === 'loading'),
    [downloads]
  )

  //
  // ─── LIFECYCLE ──────────────────────────────────────────────────────────────────
  //

  // Preload any assets here
  useEffect(() => {
    const preloadAssets: string[] = [
      // Maybe load player models
    ]

    useGLTF.preload(preloadAssets)
  }, [])

  useEffect(() => {
    if (!pendingSharedSetup || !setupCameraBridge) return
    applySetupAction(pendingSharedSetup, { fromShared: true })
  }, [pendingSharedSetup, setupCameraBridge])

  //
  // ─── RENDER ─────────────────────────────────────────────────────────────────────
  //

  return (
    // The visible height where the browser knows it (100vh reaches behind a phone's address bar), and the box every
    // .ui-layer is placed in, so the HUD and the canvas share a centre
    <div className="relative h-screen w-screen antialiased supports-[height:100dvh]:h-dvh">
      <GlobalKeyHandler />

      <DemoViewer demo={parsedDemo} map={loadedMap} />

      {/* Downloads overlay */}
      {loadingDownloads.length > 0 && (
        <div className="ui-layer hud-keep m-4 items-start justify-center">
          <div className="flex flex-col gap-2">
            {loadingDownloads.map(download => (
              <motion.div
                key={download.url}
                initial={{ opacity: 0, y: -2 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3 }}
                className="pointer-events-none relative overflow-hidden rounded-lg bg-pp-panel/80 px-4 py-3"
              >
                <div
                  className="absolute inset-0 right-[unset] bg-white/30"
                  style={{ width: `${download.progress.toFixed(1)}%` }}
                />

                <div className="flex items-center">
                  <div className="animate-bounce">
                    <IoArrowForwardSharpIcon className="mr-2 rotate-90" />
                  </div>

                  <div>
                    <div className="text-xs uppercase opacity-50">
                      Downloading {download.type}
                      {download.size && `- ${(download.size / (1024 * 1024)).toFixed(2)}MB`}
                    </div>

                    <div>
                      {download.name} ...{' '}
                      {download.received
                        ? `${(download.received / (1024 * 1024)).toFixed(1)}MB`
                        : `${download.progress.toFixed(1)}%`}
                    </div>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      )}

      {/* Parsing demo overlay */}
      <div className="ui-layer hud-keep top-20 items-start justify-center">
        <motion.div
          className="pointer-events-none inline-flex rounded-lg bg-pp-panel/80 px-5 py-2"
          animate={parser.status === 'loading' ? { opacity: 1, y: 0 } : { opacity: 0, y: -20 }}
          transition={{ duration: 0.2 }}
          initial={false}
        >
          <div>Parsing demo ... {parser.progress}%</div>
        </motion.div>
      </div>

      {/* A demo or map that does not load */}
      <LoadNotice />

      {/* Camera tip panels overlays - they list the mouse and the keys, so not on touch screens. The About panel and the
          Keys tab have the gestures; here they would cover the RED column */}
      {!isMobile && !isTouchScreen() && (
        <div className="ui-layer pointer-events-none bottom-0 right-0 items-end justify-end overflow-hidden p-4 [&>div]:pointer-events-none">
          <POVCameraTipPanel />
          <SpectatorCameraTipPanel />
          <RtsCameraTipPanel />
        </div>
      )}

      {/* Drawing overlay */}
      <div className="ui-layer hud-keep">
        <DemoDrawing />
      </div>

      {/* Dropzone overlay */}
      <div className="ui-layer hud-keep">
        <DemoDropzone />
      </div>

      <HudHidden />
    </div>
  )
}

// The parsed demo lives in the store: a retry shows it again without another parse
const ViewerPage = () => (
  <ErrorBoundary
    name="Viewer"
    fallback={(error, retry) => (
      <FailurePanel className="h-screen" title="The viewer stopped working" error={error} onRetry={retry} />
    )}
  >
    <Viewer />
  </ErrorBoundary>
)

export { ViewerPage }
