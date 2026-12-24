import { Component, createRef, memo, useRef, useEffect, useState, useCallback, Suspense } from 'react'

// THREE related imports
import * as THREE from 'three'
import { Canvas, useFrame, useThree, extend } from '@react-three/fiber'
import { PerspectiveCamera } from '@react-three/drei'
import { EffectComposer, Outline, Selection } from '@react-three/postprocessing'
import { BlendFunction } from 'postprocessing'

// Scene items
import { RtsControls } from '@components/Controls/RtsControls'
// @ts-ignore
import { SpectatorControls } from '@components/Controls/SpectatorControls'
import { CanvasKeyHandler } from '@components/Scene/CanvasKeyHandler'
import { Lights } from '@components/Scene/Lights'
import { Actors } from '@components/Scene/Actors'
import { Projectiles } from '@components/Scene/Projectiles'
import { World } from '@components/Scene/World'
import { Skybox } from '@components/Scene/Skybox'
import { clearStickerAtlas, Stickers, StickersFallback } from '@components/Scene/Stickers'
import { AsyncParser } from './Analyse/Data/AsyncParser'

// UI Panels
import { AboutPanel } from '@components/UI/AboutPanel'
import { SettingsPanel } from '@components/UI/SettingsPanel'
import { PlaybackPanel } from '@components/UI/PlaybackPanel'
import { ChatHud } from '@components/UI/ChatHud'
import { FocusedPlayer } from '@components/UI/FocusedPlayer'
import { MatchKillfeedPanel } from '@components/UI/MatchKillfeedPanel'
import { BookmarksPanel } from '@components/UI/BookmarksPanel'
import { SetupsPanel } from '@components/UI/SetupsPanel'
import { FpsCounter } from '@components/UI/FpsCounter'
import { Crosshair } from '@components/UI/Crosshair'
import { MapOffsetDebugPanel } from '@components/UI/MapOffsetDebugPanel'
import { CameraButton } from '@components/UI/CameraButton'

// Highlander roots (contract section 6.4)
import { HighlanderScene } from '@highlander/scene/HighlanderScene'
import { HighlanderHud } from '@highlander/hud/HighlanderHud'
import { ControlsAutoHide } from '@highlander/view/AutoHide'
import { HudLayout } from '@highlander/hud/HudLayout'

import { motion } from 'framer-motion'
import { AiFillFastForwardIcon } from '@components/Misc/Icons'
import { DemoDrawing } from '@components/Misc/DemoDrawing'
import { ErrorBoundary, FailurePanel, FaultNotice } from '@components/Misc/ErrorBoundary'

// Actions & utils
import { useStore, getState, useInstance } from '@zus/store'
import { transport } from '@zus/transport'
import {
  changeControlsModeAction,
  advancePlaybackAction,
  forceShowPanelAction,
  jumpToRtsCamera,
  playbackJumpAction,
  setSceneRtsCenterAction,
} from '@zus/actions'
import { isPerfLoggingEnabled, isTouchScreen, readJsHeapMemoryMb } from '@utils/misc'
import { useIsMobile } from '@utils/hooks'
import '@utils/fileLoader'
import { cn } from '@utils/styling'
import { ControlsMode, SavedSetupCamera } from '@constants/types'
import { canZoomThrough } from '@utils/playerSpots'
import { getWorldIntersectionFromScreen } from '@utils/raycast'
import { getOrbitLimits } from '@utils/scene'
import { MAX_FRAME_MS } from '@utils/tickData'
import { followHook, type FollowedView } from '@live/hooks'
import { hasLiveServer, LiveRoot, SessionButton } from '@live/LiveRoot'
import { BoardCanvas } from '@board/BoardCanvas'
import { BoardHud } from '@board/BoardHud'
import { sourceToScene } from '@board/scene'
import { getActiveTool, selectActiveTool, useBoard } from '@board/store'
import { useIsBarCompact } from '@board/ui/layout'

//
// ─── THREE SETTINGS & ELEMENTS ──────────────────────────────────────────────────
//

// Modify default UP axis to be consistent with game coordinates
THREE.Object3D.DEFAULT_UP.set(0, 0, 1)
THREE.Cache.enabled = true

// The cache holds the raw files of one map at a time, so a render mode change finds them, and never a blob: entry:
// GLTFLoader gives every embedded image a URL of its own and revokes it, so its bitmap could never be found again.
const addToCache = THREE.Cache.add
let cachedMapFolder: string | undefined
THREE.Cache.add = function (key: string, file: unknown) {
  if (key.startsWith('blob:')) return
  const folder = /\/maps\/([^/]+)\//.exec(key)?.[1]
  if (folder && folder !== cachedMapFolder) {
    cachedMapFolder = folder
    THREE.Cache.clear()
  }
  addToCache.call(THREE.Cache, key, file)
}

// Basic controls for our scene
extend({ RtsControls, SpectatorControls })

const SPECTATOR_CAMERA_OFFSET = new THREE.Vector3(0, 45, 150)
// From a player's POV to the RTS camera: this far behind him, and this many radians from straight above
const RTS_POV_DISTANCE = 1000
const RTS_POV_ANGLE = 0.9
const TAP_MAX_TRAVEL_PX = 10
const ENABLE_DEBUG_MAP_OFFSET = false
const MARKER_COLOR = '#37ff5f'

// Children of the per-tick render whose props never change between ticks (X1): DemoViewer re-renders on every store
// update, about once per frame while playing. Each reads its own state through hooks, so skipping the parent's
// re-render changes nothing they draw.
//
// Only components whose store selectors return primitives, props or immutably updated state can be wrapped.
const MemoLights = memo(Lights)
const MemoCanvasKeyHandler = memo(CanvasKeyHandler)
const MemoWorld = memo(World)
const MemoStickers = memo(Stickers)
const MemoSkybox = memo(Skybox)
const MemoFpsCounter = memo(FpsCounter)
const MemoPlaybackPanel = memo(PlaybackPanel)

/**
 * The player-outline pass. Memoized (X1): @react-three/postprocessing's EffectComposer rebuilds its passes in a
 * layout effect keyed on `children`, so re-rendering it with fresh JSX children on every tick removed and re-added
 * the outline pass every frame (addPass, configure) even while outlines were off.
 */
const OutlineComposer = memo(({ enabled, antialias }: { enabled: boolean; antialias: boolean }) => (
  // the library's default target (8x MSAA, half float) cost 8 ms of main thread a frame on the 680M with outlines on
  <EffectComposer enabled={enabled} autoClear={false} multisampling={antialias ? 4 : 0} frameBufferType={THREE.UnsignedByteType}>
    <Outline blendFunction={BlendFunction.SCREEN} visibleEdgeColor={0xffffff} hiddenEdgeColor={0xffffff} xRay={true} />
  </EffectComposer>
))

const roundOffset = (x: number, y: number, z: number) => ({
  x: Math.round(x),
  y: Math.round(y),
  z: Math.round(z),
})

const getFocusedViewTransform = (focusedObject?: THREE.Object3D) => {
  if (!focusedObject) return null

  const focusAnchor =
    focusedObject.getObjectByName('povCamera') ?? focusedObject.getObjectByName('playerAim')

  if (!focusAnchor) return null

  focusAnchor.updateWorldMatrix(true, false)

  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const direction = new THREE.Vector3()

  focusAnchor.getWorldPosition(position)
  focusAnchor.getWorldQuaternion(quaternion)
  direction.set(0, 0, -1).applyQuaternion(quaternion).normalize()

  return { position, quaternion, direction }
}

// Someone else's view must fit into this screen: a narrower one looks wider up and down, so that nothing at the sides is
// missing. Past this many degrees the picture would bend too much.
const MAX_FOLLOW_FOV = 110
const fovToContain = ({ fov, aspect }: FollowedView, ownAspect: number) => {
  if (aspect <= ownAspect) return fov
  const half = Math.atan((Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect) / ownAspect)
  return Math.min(Math.max(fov, MAX_FOLLOW_FOV), THREE.MathUtils.radToDeg(half * 2))
}

const takeOverCamera = () => followHook.takeOver?.()

// This component is messy af but whatever yolo
const Controls = () => {
  const cameraRef = useRef<THREE.PerspectiveCamera>(null)
  const controlsRef = useRef<RtsControls>(null)
  const spectatorRef = useRef<any>()
  const pendingSetupCameraRef = useRef<SavedSetupCamera | null>(null)
  const skipSpectatorAutoEnableRef = useRef(false)
  // const [spectatorRef, setSpectatorRef] = useState()
  const { gl, scene, set } = useThree()

  const settings = useStore(state => state.settings)
  const controlsMode = useStore(state => state.scene.controls.mode)
  const bounds = useStore(state => state.scene.bounds)
  const isBrushOn = useBoard(state => selectActiveTool(state) === 'screen')
  const stickerDragActive = useStore(state => state.drawing.stickerDrag.active)
  const focusedObject = useInstance(state => state.focusedObject)
  const lastFocusedPOV = useInstance(state => state.lastFocusedPOV)
  const povCameraOverride = useInstance(state => state.povCameraOverride)
  // A tool that draws on the map has the left button and one finger; the flat brush has the whole screen
  const hasPointerTool = useBoard(state => {
    const tool = selectActiveTool(state)
    return tool !== null && tool !== 'screen'
  })

  // Keep a reference of our scene in the store's instances for easy access
  useEffect(() => {
    useInstance.getState().setThreeScene(scene)
  }, [scene])

  // Update the default camera when necessary. The POV camera override (F4: spectated, chase and death
  // cameras) only applies in POV mode with a focused player, so it never leaks into RTS or spectator.
  useEffect(() => {
    const pov =
      controlsMode === 'pov' && focusedObject
        ? (povCameraOverride ?? focusedObject.getObjectByName('povCamera'))
        : undefined
    const nextCamera = pov ?? (scene as any)?.camera

    if (nextCamera) {
      set({ camera: nextCamera as THREE.PerspectiveCamera })
    }
  }, [focusedObject, povCameraOverride, controlsMode]) // eslint-disable-line react-hooks/exhaustive-deps

  // Update controls & camera position when necessary
  useEffect(() => {
    if (!cameraRef.current) return

    // Depending on whether there was a previous focused object, we either:
    // - reposition our Controls where that object was
    // - reposition our Controls to the center of the scene
    const focusedView = getFocusedViewTransform(lastFocusedPOV)
    const newPos = focusedView?.position ?? bounds.defaultRtsCenter
    let cameraOffset = bounds.defaultCameraOffset

    if (focusedView && controlsMode === 'spectator') {
      cameraOffset = SPECTATOR_CAMERA_OFFSET.clone().applyQuaternion(focusedView.quaternion)
    }

    cameraRef.current.position.copy(newPos).add(cameraOffset)
    cameraRef.current.near = 10
    cameraRef.current.far = settings.ui.viewDistance || 15000

    if (controlsMode === 'rts' && controlsRef.current) {
      const controls = controlsRef.current
      controls.setBounds(getOrbitLimits(bounds))

      // The map's overview is what R and a second 3 go back to
      controls.setLookAt(
        bounds.defaultRtsCenter.clone().add(bounds.defaultCameraOffset),
        bounds.defaultRtsCenter
      )
      controls.saveState()

      // From a POV: orbit the player's feet, from behind him
      if (focusedView && lastFocusedPOV) {
        const { x, y } = focusedView.direction
        controls.setOrbit({
          target: lastFocusedPOV.getWorldPosition(new THREE.Vector3()),
          radius: RTS_POV_DISTANCE,
          theta: Math.hypot(x, y) > 1e-3 ? Math.atan2(-y, -x) : 0,
          phi: RTS_POV_ANGLE,
        })
      }
    }

    if (controlsMode === 'spectator' && spectatorRef.current) {
      if (focusedView) {
        cameraRef.current.quaternion.copy(focusedView.quaternion)
      } else {
        cameraRef.current.lookAt(bounds.defaultRtsCenter)
      }

      // Set before enable(): Firefox ignores an exitPointerLock() while its lock request is still pending
      spectatorRef.current.allowPointerLock = !isBrushOn
      spectatorRef.current.listen()
      // Watching someone else's flight must not take the mouse
      if (skipSpectatorAutoEnableRef.current || followHook.isActive) {
        spectatorRef.current.disable()
        skipSpectatorAutoEnableRef.current = false
      } else {
        spectatorRef.current.enable()
      }
    }
  }, [cameraRef.current, lastFocusedPOV, bounds, controlsMode])

  useEffect(() => {
    if (!cameraRef.current) return
    cameraRef.current.far = settings.ui.viewDistance || 15000
    cameraRef.current.updateProjectionMatrix()
  }, [settings.ui.viewDistance])

  useEffect(() => {
    if (!controlsRef.current) return
    controlsRef.current.enabled = !stickerDragActive
  }, [stickerDragActive, controlsMode])

  useEffect(() => {
    if (!spectatorRef.current) return

    spectatorRef.current.allowPointerLock = !isBrushOn

    if (isBrushOn && spectatorRef.current.isEnabled()) {
      spectatorRef.current.disable()
    }
  }, [controlsMode, isBrushOn])

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.pointerTool = hasPointerTool
    spectatorRef.current?.setPointerTool(hasPointerTool)
  }, [hasPointerTool, controlsMode, cameraRef.current])

  const captureSetupCamera = useCallback((): SavedSetupCamera | null => {
    if (!cameraRef.current) return null

    if (controlsMode === ControlsMode.RTS && controlsRef.current) {
      return {
        mode: 'rts',
        position: vector3ToTuple(cameraRef.current.position),
        target: vector3ToTuple(controlsRef.current.target),
      }
    }

    if (controlsMode === ControlsMode.SPECTATOR) {
      return {
        mode: 'spectator',
        position: vector3ToTuple(cameraRef.current.position),
        quaternion: quaternionToTuple(cameraRef.current.quaternion),
      }
    }

    const focusedView = getFocusedViewTransform(focusedObject)
    if (!focusedView) {
      return {
        mode: 'spectator',
        position: vector3ToTuple(cameraRef.current.position),
        quaternion: quaternionToTuple(cameraRef.current.quaternion),
      }
    }

    return {
      mode: 'spectator',
      position: vector3ToTuple(focusedView.position),
      quaternion: quaternionToTuple(focusedView.quaternion),
    }
  }, [controlsMode, focusedObject])

  const tryApplyPendingSetupCamera = useCallback(() => {
    if (!pendingSetupCameraRef.current || !cameraRef.current) return false

    // A setup that loaded its map gets here before this component has rendered the new scene. The camera reset above
    // would then undo it, so it waits for the effect below, which runs after the reset.
    const { bounds: liveBounds, controls } = getState().scene
    if (liveBounds !== bounds || controls.mode !== controlsMode) return false

    const pendingCamera = pendingSetupCameraRef.current

    if (pendingCamera.mode === 'rts') {
      if (controlsMode !== ControlsMode.RTS || !controlsRef.current) return false

      controlsRef.current.setLookAt(
        new THREE.Vector3(...pendingCamera.position),
        new THREE.Vector3(...pendingCamera.target)
      )
      pendingSetupCameraRef.current = null
      return true
    }

    if (controlsMode !== ControlsMode.SPECTATOR) return false

    spectatorRef.current?.disable()
    cameraRef.current.position.set(...pendingCamera.position)
    cameraRef.current.quaternion.set(...pendingCamera.quaternion)
    cameraRef.current.updateMatrixWorld()
    pendingSetupCameraRef.current = null
    return true
  }, [bounds, controlsMode])

  const applySetupCamera = useCallback(
    (camera: SavedSetupCamera) => {
      pendingSetupCameraRef.current = camera

      if (getState().scene.controls.mode !== camera.mode) {
        if (camera.mode === 'spectator') skipSpectatorAutoEnableRef.current = true
        changeControlsModeAction(camera.mode)
        return
      }

      tryApplyPendingSetupCamera()
    },
    [tryApplyPendingSetupCamera]
  )

  useEffect(() => {
    useInstance.getState().setSetupCameraBridge({
      capture: captureSetupCamera,
      apply: applySetupCamera,
    })

    return () => {
      useInstance.getState().setSetupCameraBridge(undefined)
    }
  }, [applySetupCamera, captureSetupCamera])

  useEffect(() => {
    tryApplyPendingSetupCamera()
  }, [bounds, controlsMode, tryApplyPendingSetupCamera])

  // The view of someone else in a live session. It has to be the mode that is on: following changes the mode first.
  const showFollowedView = (view: FollowedView) => {
    const camera = cameraRef.current
    if (!camera || view.mode !== controlsMode) return
    if (view.mode === 'rts' && view.orbit && controlsRef.current) {
      const { target, ...orbit } = view.orbit
      controlsRef.current.followOrbit({ ...orbit, target: sourceToScene(target) })
    } else if (view.mode === 'spectator' && spectatorRef.current) {
      spectatorRef.current.stop()
      sourceToScene(view.position, camera.position)
      camera.quaternion.set(...view.quaternion)
    }
  }

  useFrame(({ size }, delta) => {
    const view = followHook.sample?.()
    if (view) showFollowedView(view)

    if (controlsRef.current) controlsRef.current.update(delta)
    if (spectatorRef.current) spectatorRef.current.update(delta)

    const camera = cameraRef.current
    if (camera) {
      const fov = view ? fovToContain(view, size.width / size.height) : settings.camera.fov
      if (Math.abs(camera.fov - fov) > 0.01) {
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
      if (view) camera.updateMatrixWorld()
    }

    if (
      ENABLE_DEBUG_MAP_OFFSET &&
      controlsMode === 'rts' &&
      controlsRef.current &&
      cameraRef.current
    ) {
      useInstance.getState().setMapOffsetDebug({
        cameraOffset: roundOffset(
          cameraRef.current.position.x - bounds.defaultRtsCenter.x,
          cameraRef.current.position.y - bounds.defaultRtsCenter.y,
          cameraRef.current.position.z - bounds.defaultRtsCenter.z
        ),
      })
    }
  })

  return (
    <>
      <PerspectiveCamera
        ref={cameraRef}
        name="freeCamera"
        attach="camera"
        makeDefault
        {...settings.camera}
      />

      {controlsMode === 'rts' && cameraRef.current && (
        // @ts-ignore
        <rtsControls
          ref={controlsRef}
          name="rts"
          attach="controls"
          args={[cameraRef.current, gl.domElement, scene]}
          canZoomThrough={canZoomThrough}
          onTakeOver={takeOverCamera}
          {...settings.controls.rts}
        />
      )}

      {controlsMode === 'spectator' && cameraRef.current && (
        // @ts-ignore
        <spectatorControls
          ref={spectatorRef}
          name="spectator"
          attach="controls"
          args={[cameraRef.current, gl.domElement]}
          onTakeOver={takeOverCamera}
          lookSpeed={settings.controls.lookSpeed}
          moveSpeed={settings.controls.moveSpeed}
        />
      )}
    </>
  )
}

const PerfProbe = memo(({ enabled }: { enabled: boolean }) => {
  const { gl } = useThree()

  useFrame(() => {
    if (!enabled) return

    useInstance.getState().setRuntimePerf({
      renderCalls: gl.info.render.calls,
      renderTriangles: gl.info.render.triangles,
    })
  })

  return null
})

const MapCenterMarker = () => {
  const center = useStore(state => state.scene.bounds.defaultRtsCenter)
  const pickerActive = useInstance(state => state.mapCenterPickerActive)

  return (
    <group position={[center.x, center.y, center.z + 3]}>
      <mesh rotation={[Math.PI / 2, 0, 0]} renderOrder={20}>
        <torusGeometry args={[44, 5, 16, 64]} />
        <meshBasicMaterial
          color={MARKER_COLOR}
          transparent
          opacity={pickerActive ? 1 : 0.85}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>

      <mesh renderOrder={20}>
        <boxGeometry args={[54, 8, 4]} />
        <meshBasicMaterial
          color={MARKER_COLOR}
          transparent
          opacity={pickerActive ? 1 : 0.85}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>

      <mesh rotation={[0, 0, Math.PI / 2]} renderOrder={20}>
        <boxGeometry args={[54, 8, 4]} />
        <meshBasicMaterial
          color={MARKER_COLOR}
          transparent
          opacity={pickerActive ? 1 : 0.85}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>
    </group>
  )
}

// Double-tap seek for phones and tablets (YouTube-style)
const DOUBLE_TAP_SEEK_TICKS = 50
const DOUBLE_TAP_TIMEOUT = 300
const TAP_MAX_MS = 350

const DoubleTapSeek = memo(() => {
  const active = useIsMobile() || isTouchScreen()
  const [ripple, setRipple] = useState<{ side: 'left' | 'right'; key: number } | null>(null)

  // The taps are read from the window: a layer over the scene would take the camera's touches
  useEffect(() => {
    if (!active) return
    let start: { x: number; y: number; time: number } | null = null
    let last: { side: 'left' | 'right'; time: number } | null = null

    const onPointerDown = (event: PointerEvent) => {
      // A second finger is not primary and clears the start: a pinch is no tap
      const onScene = event.target instanceof Element && !!event.target.closest('#main-canvas')
      // With a drawing tool on, one finger draws
      start =
        onScene && event.isPrimary && event.pointerType === 'touch' && !getActiveTool()
          ? { x: event.clientX, y: event.clientY, time: performance.now() }
          : null
    }

    const onPointerUp = (event: PointerEvent) => {
      const time = performance.now()
      const tapped =
        start &&
        event.isPrimary &&
        time - start.time < TAP_MAX_MS &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) < TAP_MAX_TRAVEL_PX
      start = null
      if (!tapped || !useInstance.getState().parsedDemo) {
        last = null
        return
      }

      const side = event.clientX < window.innerWidth / 2 ? 'left' : 'right'
      if (last && last.side === side && time - last.time < DOUBLE_TAP_TIMEOUT) {
        last = null
        playbackJumpAction(side === 'right' ? 'seekForward' : 'seekBackward')
        setRipple({ side, key: time })
      } else {
        last = { side, time }
      }
    }

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
    }
  }, [active])

  if (!active) return null

  return (
    <div className="ui-layer pointer-events-none z-10">
      {/* Ripple feedback */}
      {ripple && (
        <div
          className={cn(
            'pointer-events-none absolute inset-y-0 flex items-center justify-center',
            ripple.side === 'left' ? 'left-0 w-1/2' : 'right-0 w-1/2'
          )}
        >
          <motion.div
            key={ripple.key}
            className="flex flex-col items-center gap-1 rounded-full bg-black/30 px-6 py-4"
            initial={{ opacity: 0.9, scale: 0.8 }}
            animate={{ opacity: 0, scale: 1.1 }}
            transition={{ duration: 0.6 }}
          >
            <AiFillFastForwardIcon
              width="2rem"
              height="2rem"
              className={ripple.side === 'left' ? 'rotate-180' : ''}
            />
            <span className="text-sm font-bold">
              {ripple.side === 'left' ? '-' : '+'}
              {DOUBLE_TAP_SEEK_TICKS} ticks
            </span>
          </motion.div>
        </div>
      )}
    </div>
  )
})

// FocusedPlayer wrapper - adjusts positioning for mobile
const FocusedPlayerLayer = memo((props: { demo: AsyncParser; intervalPerTick: number }) => {
  const isMobile = useIsMobile()
  // The bar of the drawing tools, or of the selected drawing, stands above the playback bar
  const hasDrawBar = useBoard(state => state.isOpen || state.selectedId !== undefined)
  const isBarCompact = useIsBarCompact()
  if (hasDrawBar && isBarCompact) return null // it takes this place
  return (
    <div
      className={cn(
        // no text to select: a stroke on the map may be drawn across it
        'ui-layer select-none items-end justify-center',
        // on phones above the playback bar and its button row
        isMobile ? 'bottom-[max(12vh,10.5rem)]' : hasDrawBar ? 'bottom-[max(20vh,268px)]' : 'bottom-[20vh]'
      )}
    >
      <FocusedPlayer {...props} />
    </div>
  )
})

// Panel toolbar - functional component so we can use useIsMobile hook. Memoized (X1): its only prop is a boolean,
// and the panels read their own state, so the per-tick DemoViewer render no longer re-renders the settings,
// about, setups, match killfeed and bookmarks panels.
const PanelToolbar = memo(({ hasDemoLoaded }: { hasDemoLoaded: boolean }) => {
  const isMobile = useIsMobile()
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches

  if (isMobile) {
    return (
      <div className="ui-layer hl-autohide m-3 items-start justify-start">
        <div className="flex items-center">
          <SettingsPanel />
          <AboutPanel />
          <SetupsPanel />
          {hasDemoLoaded && <MatchKillfeedPanel />}
          {hasDemoLoaded && <BookmarksPanel />}
          <SessionButton />
          <CameraButton />
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="ui-layer hl-autohide m-4 items-start justify-start">
        <SettingsPanel />
      </div>

      <div className="ui-layer hl-autohide justift-start m-4 mt-16 items-start">
        <AboutPanel />
      </div>

      <div className="ui-layer hl-autohide justift-start m-4 mt-28 items-start">
        <SetupsPanel />
      </div>

      {hasDemoLoaded && (
        <div className="ui-layer hl-autohide m-4 mt-40 items-start justify-start">
          <MatchKillfeedPanel />
        </div>
      )}

      {hasDemoLoaded && (
        <div className="ui-layer hl-autohide m-4 mt-52 items-start justify-start">
          <BookmarksPanel />
        </div>
      )}

      {hasLiveServer && (
        <div
          className={cn(
            'ui-layer hl-autohide m-4 items-start justify-start',
            // The two buttons above it are there with a demo only
            hasDemoLoaded ? 'mt-64' : 'mt-40'
          )}
        >
          <SessionButton />
        </div>
      )}

      {/* The camera modes have keys only; without a keyboard POV would have no way back */}
      {coarsePointer && (
        <div
          className={cn(
            'ui-layer hl-autohide m-4 items-start justify-start',
            hasLiveServer ? 'mt-[19rem]' : 'mt-64'
          )}
        >
          <CameraButton />
        </div>
      )}
    </>
  )
})

//
// ─── COMPONENT ──────────────────────────────────────────────────────────────────
//
type DemoViewerProps = {
  demo?: AsyncParser
  map: string
}

class DemoViewer extends Component<DemoViewerProps> {
  // A context attribute: fixed when the canvas is created, so the setting applies after a page reload
  private readonly antialias = useStore.getState().settings.ui.antialias !== false

  settingsSub = function () {}
  uiLayers = createRef<HTMLDivElement>()

  // Perf logging
  perfLoggingEnabled = isPerfLoggingEnabled()
  perfLogTimer = 0

  // Timing variables for animation loop
  elapsedTime = 0
  lastSpeed = getState().playback.speed
  lastTimestamp = 0
  animationFrame = 0
  tapStart: { x: number; y: number } | null = null

  // Only the settings: playback.tick changes on every frame, and no render depends on it here (react-perf)
  state = {
    settings: getState().settings,
  }

  //
  // ─── LIFECYCLE ──────────────────────────────────────────────────────────────────
  //

  componentDidMount() {
    this.animate(0)

    // These zustand subscribers are necessary because useStore.getState doesn't
    // update correctly in React class components. Unfortunately I've decided to
    // keep this component as a class component instead of converting to a functional
    // component -- because it seems to be SUPER PAINFUL trying to get the animate()
    // requestAnimationFrame stuff working correctly as a functional component
    // (it ends up annihilating the fps and some other buggy behaviour)
    this.settingsSub = useStore.subscribe((state, prev) => {
      if (state.settings !== prev.settings) this.setState({ settings: state.settings })
    })
  }

  componentWillUnmount() {
    this.settingsSub()
    // A second viewer (after a retry) would otherwise play next to this one, at twice the speed
    cancelAnimationFrame(this.animationFrame)
  }

  //
  // ─── ANIMATION LOOP ─────────────────────────────────────────────────────────────
  //

  // TODO: it may be better to try using THREE.js Clock for playback instead
  // of this requestAnimationFrame() implementation
  // https://threejs.org/docs/#api/en/core/Clock
  animate = (timestamp: number) => {
    const { playback } = getState()

    const intervalPerTick = playback.intervalPerTick || 0.015
    // A live session lets the loop run a little faster or slower to catch up with the others
    const speed = playback.speed * transport.rate
    const millisPerTick = 1000 * intervalPerTick * (1 / speed)
    const frameDelta = timestamp - this.lastTimestamp

    // The part of a tick waited for so far stays the same part at another speed
    this.elapsedTime *= this.lastSpeed / speed
    this.lastSpeed = speed
    this.elapsedTime += THREE.MathUtils.clamp(frameDelta, 0, MAX_FRAME_MS)

    if (playback.playing) {
      if (this.elapsedTime >= millisPerTick) {
        const ticksToAdvance = Math.floor(this.elapsedTime / millisPerTick)
        this.elapsedTime -= ticksToAdvance * millisPerTick
        advancePlaybackAction(playback.tick + ticksToAdvance)
      }
      // Written in place: nothing selects frameProgress (Gotchas: Determinism), and a set() would run every useInstance
      // selector of the page once per frame
      useInstance.getState().frameProgress = Math.min(this.elapsedTime / millisPerTick, 0.999)
    } else {
      useInstance.getState().frameProgress = 0
      this.elapsedTime = 0
    }

    if (this.perfLoggingEnabled) {
      this.perfLogTimer += frameDelta
      if (this.perfLogTimer >= 5000) {
        this.perfLogTimer = 0
        const heapMb = readJsHeapMemoryMb()
        const { runtimePerf } = useInstance.getState()
        console.log(
          `[Perf] tick=${playback.tick}` +
            ` calls=${runtimePerf.renderCalls}` +
            ` triangles=${runtimePerf.renderTriangles}` +
            ` visibleChunks=${runtimePerf.visibleChunkCount}` +
            ` cluster=${runtimePerf.currentCluster ?? 'all'}` +
            (heapMb !== undefined ? ` heap=${heapMb.toFixed(1)}MB` : '')
        )
      }
    }

    this.lastTimestamp = timestamp

    this.animationFrame = requestAnimationFrame(this.animate)
  }

  onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // A second finger is not primary: the gesture is a pinch then, and neither finger's release a tap
    this.tapStart = event.isPrimary ? { x: event.clientX, y: event.clientY } : null
  }

  onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = this.tapStart
    this.tapStart = null
    const pointerMoved =
      !start ||
      Math.abs(event.clientX - start.x) >= TAP_MAX_TRAVEL_PX ||
      Math.abs(event.clientY - start.y) >= TAP_MAX_TRAVEL_PX

    if (useInstance.getState().mapCenterPickerActive) {
      if (pointerMoved) {
        return
      }

      const scene = useInstance.getState().threeScene
      const camera = (scene as THREE.Scene & { camera?: THREE.Camera }).camera
      const domElement = event.currentTarget.querySelector('canvas')

      if (!camera || !domElement) {
        return
      }

      const point = getWorldIntersectionFromScreen({
        camera,
        domElement,
        scene,
        screenX: event.clientX,
        screenY: event.clientY,
      })

      if (point) {
        setSceneRtsCenterAction({ x: point.x, y: point.y, z: point.z })
      }

      return
    }

    // A press for a sticker or a drawing tool is no tap on the scene
    if (getState().drawing.stickerDrag.active || getActiveTool()) {
      return
    }

    if (!pointerMoved) {
      forceShowPanelAction()
    }
  }

  //
  // ─── RENDER ─────────────────────────────────────────────────────────────────────
  //

  render() {
    const { settings } = this.state
    const { demo, map } = this.props
    // Not the demo itself: React and the DOM keep the props of an earlier render, some for as long as the page is open.
    // The parts that are given the demo, or that the Highlander switch can mount while one is shown, have it in their
    // key (see HighlanderScene).
    const demoId = demo?.id ?? 0
    // Cap Retina/high-density DPR so fill-rate does not erase later draw-call wins.
    const canvasDpr =
      typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 1.25)

    return (
      <div className="h-full w-full">
        <ErrorBoundary
          name="3D view"
          resetKey={demoId}
          // The POV camera and the focused player belong to the scene that is gone
          onRetry={() => {
            jumpToRtsCamera()
            useInstance.getState().setLastFocusedPOV(undefined)
          }}
          fallback={(error, retry) => (
            <FailurePanel title="The 3D view stopped working" error={error} onRetry={retry} />
          )}
        >
          <Canvas
            id="main-canvas"
            gl={{ alpha: true, antialias: this.antialias }}
            dpr={canvasDpr}
            // Every touch on the scene is the camera's; in POV mode no controls are there to keep the browser from
            // panning and zooming the page
            style={{ touchAction: 'none' }}
            onCreated={({ scene, gl, internal }) => {
              // r3f has just replaced this `internal` by a copy, but the useThree listeners of the first components keep
              // it for good, and with it the list of frame callbacks both share, those of the first demo's actors too
              internal.subscribers = []

              // The root never moves. Composing its matrix every frame would mark it dirty, and three's scene update
              // then forces every descendant, the frozen world included.
              scene.matrixAutoUpdate = false

              // Force tabIndex (r3f seems to ignore it if provided in props) as this is how
              // we can ensure separation of Global and Canvas-only keyboard events when certain
              // elements are in focus (e.g. when menu is open, we don't want to trigger Canvas events)
              // https://github.com/pmndrs/react-three-fiber/issues/1238
              gl.domElement.setAttribute('tabindex', '0')
            }}
            onContextMenu={e => e.preventDefault()}
            onPointerDown={this.onPointerDown}
            onPointerUp={this.onPointerUp}
          >
            {/* Base scene elements */}

            <ErrorBoundary name="Lights" notify resetKey={demoId}>
              <MemoLights map={map} />
            </ErrorBoundary>
            <Controls />
            <PerfProbe enabled={this.perfLoggingEnabled} />
            <MemoCanvasKeyHandler />

            {/* World Map */}

            <ErrorBoundary name="Map" notify resetKey={map}>
              <Suspense fallback={null}>
                <MemoWorld map={map} mode={settings.scene.mode} />
              </Suspense>
            </ErrorBoundary>

            {ENABLE_DEBUG_MAP_OFFSET && <MapCenterMarker />}

            <ErrorBoundary name="Stickers" notify resetKey={map} onRetry={clearStickerAtlas} fallback={<StickersFallback />}>
              <Suspense fallback={<StickersFallback />}>
                <MemoStickers />
              </Suspense>
            </ErrorBoundary>

            {/* Drawings, their tools and the people of a live session */}

            <BoardCanvas />

            {/* Skybox */}

            <ErrorBoundary name="Skybox" notify resetKey={map}>
              <MemoSkybox map={map} showBackground={settings.ui.showSkybox} />
            </ErrorBoundary>

            {/* Actors */}

            <Suspense fallback={null}>
              <Selection>
                <ErrorBoundary name="Players" notify resetKey={demoId}>
                  <Actors />
                </ErrorBoundary>

                <ErrorBoundary name="Player outlines" notify>
                  <OutlineComposer enabled={settings.ui.playerOutlines} antialias={this.antialias} />
                </ErrorBoundary>
              </Selection>
            </Suspense>

            {/* Projectiles */}

            <ErrorBoundary name="Projectiles" notify resetKey={demoId}>
              <Projectiles intervalPerTick={demo?.intervalPerTick ?? 0.015} />
            </ErrorBoundary>

            {/* Highlander scene layers */}

            <HighlanderScene />
          </Canvas>
        </ErrorBoundary>

        {/* Normal React (non-THREE.js) UI elements */}

        {settings.ui.showStats && <MemoFpsCounter />}

        <div className="ui-layer hud-keep pointer-events-none items-center justify-center">
          <Crosshair />
        </div>

        {/* The flat brush: over the scene, under the HUD, whose buttons it must not cover */}
        <div className="ui-layer hud-keep">
          <DemoDrawing />
        </div>

        <div className="ui-layers" ref={this.uiLayers}>
          <DoubleTapSeek />

          <ControlsAutoHide target={this.uiLayers} />

          <ErrorBoundary name="Playback bar" notify resetKey={demoId}>
            <div className="ui-layer hl-autohide mb-4 items-end justify-center text-center">
              <MemoPlaybackPanel />
            </div>
          </ErrorBoundary>

          {ENABLE_DEBUG_MAP_OFFSET && (
            <div className="ui-layer m-4 items-start justify-end">
              <div className="flex flex-col items-end gap-2">
                <MapOffsetDebugPanel />
              </div>
            </div>
          )}

          {demo && (
            <ErrorBoundary key={`chat-${demoId}`} name="Chat" notify>
              {/* phones have the player strip there */}
              <div className="ui-layer m-4 items-end justify-start max-md:hidden">
                <ChatHud parser={demo} />
              </div>
            </ErrorBoundary>
          )}

          {/* Killfeed and player statuses */}
          <ErrorBoundary key={`lists-${demoId}`} name="Killfeed and player lists" notify>
            <HudLayout demo={demo} intervalPerTick={demo?.intervalPerTick ?? 0.015} />
          </ErrorBoundary>

          {demo && (
            <ErrorBoundary key={`followed-${demoId}`} name="Followed player" notify>
              <FocusedPlayerLayer demo={demo} intervalPerTick={demo?.intervalPerTick ?? 0.015} />
            </ErrorBoundary>
          )}

          <ErrorBoundary key={`highlander-${demoId}`} name="Highlander HUD" notify>
            <HighlanderHud />
          </ErrorBoundary>

          <BoardHud />
          <LiveRoot />

          <ErrorBoundary name="Panels" notify resetKey={demoId}>
            <PanelToolbar hasDemoLoaded={!!demo} />
          </ErrorBoundary>

          <FaultNotice />
        </div>
      </div>
    )
  }
}

export { DemoViewer }

function vector3ToTuple(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z]
}

function quaternionToTuple(quaternion: THREE.Quaternion): [number, number, number, number] {
  return [quaternion.x, quaternion.y, quaternion.z, quaternion.w]
}

//
// ─── DATA FOR DEBUGGING ─────────────────────────────────────────────────────────
//

export const TEST_PROJECTILES = [
  {
    entityId: 4,
    position: new THREE.Vector3(-100, 50, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    teamNumber: 2,
    type: 'stickybomb',
  },
  {
    entityId: 5,
    position: new THREE.Vector3(-100, -50, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    teamNumber: 3,
    type: 'stickybomb',
  },
  {
    entityId: 6,
    position: new THREE.Vector3(-100, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    teamNumber: 3,
    type: 'rocket',
  },
  {
    entityId: 7,
    position: new THREE.Vector3(-100, 100, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    teamNumber: 2,
    type: 'pipebomb',
  },
  {
    entityId: 8,
    position: new THREE.Vector3(-100, -100, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    teamNumber: 3,
    type: 'pipebomb',
  },
]

export const TEST_ACTORS = [
  {
    position: { x: 0, y: 0, z: 0 },
    viewAngles: { x: 0, y: 0, z: 0 },
    classId: 1,
    health: 125,
    team: '',
    user: { name: 'None', entityId: 1 },
  },
  {
    position: { x: 0, y: 200, z: 0 },
    viewAngles: { x: 0, y: 0, z: 0 },
    classId: 1,
    health: 125,
    team: 'red',
    user: { name: 'Red', entityId: 2 },
  },
  {
    position: { x: 0, y: -200, z: 0 },
    viewAngles: { x: 0, y: 0, z: 0 },
    classId: 1,
    health: 125,
    team: 'blue',
    user: { name: 'Blue', entityId: 3 },
  },
]
