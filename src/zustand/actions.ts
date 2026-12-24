import { cloneDeep, get, merge, clamp, set, sortBy, round, union, without } from 'lodash'
import axios from 'axios'
import * as THREE from 'three'

import { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import type { MapBoundaries } from '@components/Analyse/Data/PositionCache'
import type { ProjectileReader } from '@components/Analyse/Data/ProjectileCache'
import { getMapBoundaries, getMapBoundariesKey } from '@components/Analyse/MapBoundaries'
// @ts-ignore
import { releasePointerLock } from '@components/Controls/SpectatorControls'
import { PLAYBACK_SPEED_OPTIONS } from '@components/UI/PlaybackPanel'

import { getSceneActors, parseMapBoundaries, translatePointBetweenBoundaryMins } from '@utils/scene'
import { playersAt, renderTickOf } from '@utils/tickData'
import { fetchMapWorldBounds } from '@utils/game'
import { focusMainCanvasIfIdle } from '@utils/misc'
import { migrateRtsSettings } from '@utils/rtsSettings'
import { SavedBookmarks, changeSavedBookmarks, getDemoBookmarksKey } from '@utils/bookmarks'
import { getMapFolder } from '@utils/mapAssets'
import { DEMO_HEADER_LENGTH, isDemoFile, readDemoMap } from '@utils/demoFile'
import {
  DemoSource,
  getHeldTick,
  leaveRecentDemo,
  readRecentDemo,
  saveRecentDemo,
} from '@utils/recentDemos'
import { replaceDemoPageUrl } from '@utils/matchLink'
import { clearNotice, reportError } from '@utils/notice'
import { rememberDemoSource } from '@utils/demoSource'
import { lossOf } from '@utils/setupLoss'
import { followHook, isPickBlocked } from '@live/hooks'
import type { BoardElement, Point } from '@live/shared/board'
import {
  canChange,
  changeBoard,
  createElementId,
  ownAuthor,
  putElement,
  rememberSteps,
  removeElements,
  replaceElements,
} from '@board/edit'
import { momentOpacity } from '@board/moments'
import { currentBoardMap, currentMoment } from '@board/scene'
import { useBoard } from '@board/store'
import {
  buildSetupShareUrl,
  cloneSetupCamera,
  createSetupId,
  deserializeSetupFromShareToken,
  getSetupCamera,
  getSetupElements,
  getSetupFromBoard,
  normalizeStoredSetups,
  parseSetupHash,
  removeSetup,
  renameSetup,
  upsertSetup,
} from '@utils/setups'
import { CLASS_ORDER_MAP } from '@constants/mappings'
import { getStickerColor } from '@constants/stickers'
import {
  ControlsMode,
  Download,
  SavedSetup,
  SETUP_STORAGE_VERSION,
  SceneMode,
  SettingsTab,
  StickerDefinition,
  UIPanelType,
} from '@constants/types'
import { StickerDragKind } from './drawing'
import {
  cancelHighlanderExtras,
  isHighlanderExtrasRunning,
  startHighlanderExtras,
} from '@highlander/extras/loadExtras'

import { dispatch, getState, initialState, StoreState, useInstance } from './store'
import { transport, type TransportChange } from './transport'
import { readStored, updateStored } from './persist'
import { isMobile } from 'react-device-detect'

//
// ─── PARSER ─────────────────────────────────────────────────────────────────────
//

// The demo or map picked last wins. A demo load holds the signal beginDemoLoad gave it when the user (or the URL) asked
// for it, before any download or file read, and stops at the next step once the signal is aborted.
let demoLoad: AbortController | undefined
let mapRequest = 0

// A pick can take a while to start: a dropped file on a slow disk must be read first, a setup link waits for the page.
// Each pick is therefore numbered when the user makes it, and lastPick is the newest one that started.
let picks = 0
let lastPick = 0
let sharedSetupPick = 0

// Brings back the map board that a demo load has replaced with its demo's map. A load that supersedes this one takes it
// over. It is only set while such loads run: restoreBoard, a loaded demo and a map or setup picked meanwhile drop it.
let heldBoard: (() => void) | undefined

/** Stops the demo load in progress: its download, its parse worker and everything it would still do. */
const cancelDemoLoad = () => {
  if (!demoLoad) return
  demoLoad.abort()
  demoLoad = undefined
  getState().downloads.forEach(({ type, status, url }) => {
    if (type === 'demo' && status === 'loading') dispatch({ type: 'REMOVE_DOWNLOAD', payload: { url } })
  })
  if (getState().parser.status === 'loading') dispatch({ type: 'PARSE_DEMO_CANCEL' })
}

/** Starts a demo load and stops the older one. Pass the signal to the download and to parseDemoAction. */
export const beginDemoLoad = (pick = ++picks): AbortSignal => {
  lastPick = pick
  cancelDemoLoad()
  mapRequest++ // a map still waiting for its bounds was picked earlier
  demoLoad = new AbortController()
  return demoLoad.signal
}

const reportNoDemoFile = (name = 'The file') =>
  reportError("Couldn't open this file", `${name} is not a SourceTV demo (.dem).`)

/** In a live session only one person picks what everyone sees. */
export const isDemoPickBlocked = () => isPickBlocked(reason => reportError("You can't open this now", reason))

export const onUploadDemoAction = async (files: File[]) => {
  if (isDemoPickBlocked()) return
  const demoFile: File = files[0]
  const pick = ++picks
  let load: AbortSignal | undefined
  let fileBuffer: ArrayBuffer
  clearNotice()

  try {
    // The header first: a file that is no demo or cannot be read must not stop a load in progress
    const header = await demoFile.slice(0, DEMO_HEADER_LENGTH).arrayBuffer()
    if (pick < lastPick) return
    if (!isDemoFile(header)) return reportNoDemoFile(demoFile.name)

    load = beginDemoLoad(pick)
    fileBuffer = await demoFile.arrayBuffer()
  } catch (error) {
    if (load?.aborted) return
    console.error(error)
    reportError(
      "Couldn't open this file",
      `${demoFile.name} could not be read. It may have been moved, or it may still be being written.`
    )
    if (load) restoreBoard() // without its header this file has stopped nothing: the board is the running load's
    return
  }

  const demo = await openDemoFileAction(fileBuffer, load, { name: demoFile.name, file: demoFile })
  if (demo) replaceDemoPageUrl()
}

/** Opens a demo kept in this browser (@utils/recentDemos) where playback was left. */
export const openRecentDemoAction = async (key: string) => {
  if (isDemoPickBlocked()) return
  const load = beginDemoLoad()
  clearNotice()

  // The one on screen is not loaded again, unless its extras failed, which their notice asks for, or the load that this
  // click stopped had already ended their parse
  const { parsedDemo, extrasStatus } = useInstance.getState()
  const isOnScreen = !!parsedDemo && getDemoBookmarksKey(parsedDemo) === key
  const hasExtras =
    extrasStatus === 'ready' || extrasStatus === 'disabled' || isHighlanderExtrasRunning()
  if (isOnScreen && hasExtras) {
    toggleUIPanelAction('About', false)
    const heldTick = getHeldTick(parsedDemo)
    if (heldTick) goToTickAction(heldTick)
    return
  }

  let kept: Awaited<ReturnType<typeof readRecentDemo>>
  try {
    kept = await readRecentDemo({ key })
  } catch (error) {
    if (load.aborted) return
    console.error(error)
    reportError(
      "Couldn't load this demo",
      "This browser's copy of the file could not be read. Try again, or reload the page first."
    )
    restoreBoard()
    return
  }
  if (load.aborted) return
  if (!kept) {
    reportError(
      "Couldn't load this demo",
      'This browser no longer has its copy of the file. Open the file or its link again.'
    )
    restoreBoard()
    return
  }

  // The load that this click stopped has reported the lost extras by now, and they come back with this one
  if (isOnScreen) useInstance.getState().setExtrasStatus('idle', 0)

  const { recent, file, buffer } = kept
  const { name, demoId, demoUrl } = recent
  const demo = await openDemoFileAction(buffer, load, { name, file, demoId, demoUrl })
  if (!demo) return

  replaceDemoPageUrl(recent)
  if (recent.left) startAtTickAction(recent.left.demoTick - demo.startDemoTick)
}

/** Remembers the empty map on screen with its camera and undo steps. The returned function brings it back. */
const rememberBoard = () => {
  const { scene, playback, bookmarks } = getState()
  const camera = useInstance.getState().setupCameraBridge?.capture()
  const restoreSteps = rememberSteps()
  return () => {
    dispatch({
      type: 'RESTORE_BOARD',
      payload: { scene, playback, bookmarks },
    })
    // Drawings belong to their map and are still there; undo is forgotten with every change of the map
    restoreSteps()
    if (camera) useInstance.getState().setupCameraBridge?.apply(camera)
  }
}

/** Call it when a demo load ends without a demo, but not when it was aborted: the newer pick then decides. */
export const restoreBoard = () => {
  heldBoard?.()
  heldBoard = undefined
}

/** The map that a demo load shows stays, also when the demo does not come. */
export const forgetBoard = () => {
  heldBoard = undefined
}

/**
 * Opens a demo file from any source: a drop, the file picker, the sample button or a link. `load` is the signal
 * beginDemoLoad gave this load. Resolves to undefined when the file cannot be loaded, and the load notice then says
 * why, or when another demo or map was picked meanwhile. With a `source` the demo is kept for the recents list.
 */
export const openDemoFileAction = async (
  fileBuffer: ArrayBuffer,
  load: AbortSignal,
  source?: DemoSource
) => {
  if (load.aborted) return undefined

  if (!isDemoFile(fileBuffer)) {
    reportNoDemoFile()
    restoreBoard()
    return undefined
  }

  // Load the demo's map during the parse instead of after it, as a ?demo= link does. A demo that is already open
  // stays on screen until the new one has parsed, and a map board comes back when the file cannot be parsed.
  const map = readDemoMap(fileBuffer)
  if (map && map !== getState().scene.map && !useInstance.getState().parsedDemo) {
    await loadEmptySceneMapAction(map, { keepDemoLoad: true, quiet: true, load })
  }

  try {
    return await parseDemoAction(fileBuffer, load, source)
  } catch (error) {
    if (load.aborted) return undefined
    console.error(error) // parseDemoAction has set the notice
    restoreBoard()
    return undefined
  }
}

/** Resolves with the loaded demo, or with undefined when a newer load replaced this one: do not seek then. */
export const parseDemoAction = async (
  fileBuffer: ArrayBuffer,
  load: AbortSignal = beginDemoLoad(),
  source?: DemoSource
) => {
  if (load.aborted) return undefined

  // D4: the previous demo's extras must not run beside this base parse
  const previousDemo = useInstance.getState().parsedDemo
  const cancelledExtras = cancelHighlanderExtras()
  const wantExtras = getState().settings.highlander?.enabled !== false

  try {
    dispatch({ type: 'PARSE_DEMO_INIT' })

    const parsedDemo = new AsyncParser(fileBuffer, async progress => {
      dispatch({ type: 'PARSE_DEMO_PROGRESS', payload: progress })
    })

    try {
      await parsedDemo.cache(load)
      if (load.aborted) throw load.reason
    } catch (error) {
      if (!load.aborted) {
        const reason = error instanceof Error ? error.message : String(error)
        reportError(
          "Couldn't load this demo",
          `The file could not be read (${reason}). Make sure it is a SourceTV .dem file. If it is, reload the page and try again.`
        )
      }
      throw error
    }

    // Plain values only: the browser keeps logged objects alive, and with them the whole demo
    console.log(`Demo parsed: ${parsedDemo.header.map}, ${parsedDemo.ticks} ticks, ${parsedDemo.entityPlayerMap.size} players`)

    dispatch({ type: 'PARSE_DEMO_SUCCESS' })

    // Before the demo is on screen: whoever hears of it there may ask where it came from
    if (source) rememberDemoSource(parsedDemo, source)
    await loadSceneFromDemoAction(parsedDemo, load)
    if (load.aborted) throw load.reason

    // The base worker hands the file buffer back (contract 3.2). Take it in every case so a disabled
    // Highlander setting does not keep a copy of the file alive on the parser.
    const returnedBuffer = parsedDemo.takeFileBuffer()
    if (source && !source.isTemporary) void saveRecentDemo(parsedDemo, source, returnedBuffer)
    const extrasBuffer = wantExtras ? returnedBuffer : undefined
    if (!wantExtras) useInstance.getState().setExtrasStatus('disabled')
    else if (!extrasBuffer) useInstance.getState().setExtrasStatus('error', 100, 'file buffer not returned by the parser')
    else void startHighlanderExtras(extrasBuffer, parsedDemo)

    return parsedDemo
  } catch (error) {
    // The loaded demo stays on screen, but its extras parse was cancelled and its file buffer went with the
    // worker: give it a terminal status, so the notice says why and nothing waits for 'ready'.
    const instance = useInstance.getState()
    if (previousDemo && instance.parsedDemo === previousDemo) {
      if (cancelledExtras && instance.extrasStatus === 'loading') {
        instance.setExtras(undefined)
        instance.setExtrasStatus('error', 100, `cancelled by the ${load.aborted ? '' : 'failed '}load of another file; reload the demo`)
      } else if (instance.extrasStatus === 'idle') {
        // openRecentDemoAction was loading this demo again for its extras
        instance.setExtrasStatus('error', 100, 'the reload of the demo did not finish; try again')
      }
    }
    if (load.aborted) return undefined
    dispatch({ type: 'PARSE_DEMO_ERROR', payload: error })
    throw error
  }
}

//
// ─── SCENE ──────────────────────────────────────────────────────────────────────
//

// RTS camera offset for maps with neither a hand-tuned override nor a converter camera.
const FALLBACK_CAMERA_OFFSET = { x: 0, y: 700, z: 1400 }

/** Median position of the alive RED and BLU players at `fraction` of the demo (scene coordinates). */
const medianAlivePlayerPosition = (demo: AsyncParser, fraction: number) => {
  const tick = Math.max(1, Math.round((demo.ticks - 1) * fraction))
  const alive = demo
    .getPlayersAtTick(tick)
    .filter(player => player.health > 0 && (player.teamId === 2 || player.teamId === 3))
  if (alive.length === 0) return undefined
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  return {
    x: median(alive.map(player => player.position.x)),
    y: median(alive.map(player => player.position.y)),
    z: median(alive.map(player => player.position.z)),
  }
}

/** World asks for a map only when it changes, so one that failed is asked for again when the user opens it again. */
const retryFailedMap = (mapName: string) => {
  const { mapStatus, retryMap } = useInstance.getState()
  if (mapStatus.state === 'error' && getState().scene.map === mapName) retryMap()
}

const NO_PROJECTILES: ProjectileReader = {
  projectileIds: [],
  getProjectile: () => null,
  getProjectiles: () => [],
  getTypeCode: () => 0,
}
// React has committed the new scene long before, and no frame callback reads the old demo any more
const RELEASE_REPLACED_DEMO_MS = 2000

/**
 * Frees the projectile cache of a demo that has left the screen, 200 to 600 MB when Highlander has not released it
 * (extras off, skipped, failed or not ready yet). The rest is small enough to wait for a garbage collection.
 */
const releaseReplacedDemo = (replaced: AsyncParser | undefined) => {
  if (!replaced) return
  setTimeout(() => {
    if (useInstance.getState().parsedDemo !== replaced) replaced.releaseProjectileCache(NO_PROJECTILES)
  }, RELEASE_REPLACED_DEMO_MS)
}

export const loadSceneFromDemoAction = async (parsedDemo: AsyncParser, load?: AbortSignal) => {
  try {
    toggleUIPanelAction('About', false)
    const mapKey = getMapBoundariesKey(parsedDemo.header.map) ?? parsedDemo.header.map
    const savedRtsCenter = getState().settings.scene.rtsCenters[mapKey]
    const boundaryOverrides: Partial<MapBoundaries> = getMapBoundaries(parsedDemo.header.map) ?? {}
    const modelWorldBounds = await fetchMapWorldBounds(parsedDemo.header.map)
    if (load?.aborted) return
    const sceneBoundaries = { ...boundaryOverrides, ...parsedDemo.world }
    const referenceBoundaryMin = modelWorldBounds?.boundaryMin ?? sceneBoundaries.boundaryMin
    // Camera: saved centre, then the hand-tuned override, then the converter's automatic camera
    // (conversion.json camera, relative to its worldBounds.boundaryMin like the other two).
    const rtsCenter =
      savedRtsCenter ?? boundaryOverrides.rtsCenter ?? modelWorldBounds?.camera?.rtsCenter
    const cameraOffset =
      boundaryOverrides.cameraOffset ??
      modelWorldBounds?.camera?.cameraOffset ??
      FALLBACK_CAMERA_OFFSET
    const sceneRtsCenter = rtsCenter
      ? translatePointBetweenBoundaryMins(
          rtsCenter,
          referenceBoundaryMin,
          sceneBoundaries.boundaryMin
        )
      : medianAlivePlayerPosition(parsedDemo, 0.1) // unsupported map: centre on the players

    heldBoard = undefined
    leaveRecentDemo()

    // Remember to update the non-redux instances!
    releaseReplacedDemo(useInstance.getState().parsedDemo)
    useInstance.getState().setParsedDemo(parsedDemo)
    cancelHighlanderExtras()
    useInstance.getState().setExtras(undefined)
    useInstance.getState().setExtrasStatus('idle', 0)
    useInstance.getState().setPovCameraOverride(undefined)
    useInstance.getState().setFocusedObject(undefined)
    useInstance.getState().setLastFocusedPOV(undefined)
    useInstance.getState().setMapCenterPickerActive(false)
    useInstance.getState().setScoreboardOpen(false)
    retryFailedMap(parsedDemo.header.map)

    dispatch({
      type: 'LOAD_SCENE_FROM_PARSER',
      payload: {
        scene: {
          players: parsedDemo.entityPlayerMap,
          map: parsedDemo.header.map,
          bounds: parseMapBoundaries({
            ...sceneBoundaries,
            cameraOffset,
            ...(sceneRtsCenter ? { rtsCenter: sceneRtsCenter } : {}),
          }),
          controls: {
            mode: 'rts',
          },
        },
        playback: {
          playing: true,
          speed: 1,
          tick: 1,
          maxTicks: parsedDemo.ticks - 1,
          intervalPerTick: parsedDemo.intervalPerTick,
        },
      },
    })

    if (getState().ui.activePanels.length === 0) focusMainCanvasIfIdle()
    // Not awaited: the Highlander extras start once this action resolves
    void restoreBookmarks(parsedDemo)
  } catch (error) {
    console.error(error)
  }
}

/**
 * Shows a map without a demo. `keepDemoLoad`: a map that is not the user's last pick lets a demo load go on. `quiet`:
 * no notice when the map's data does not load, because the demo load asks for it again. `load`: the demo load that
 * brings the map with it, which must win over no map the user has picked since.
 */
export const loadEmptySceneMapAction = async (
  mapName: string,
  { keepDemoLoad = false, quiet = false, load }: { keepDemoLoad?: boolean; quiet?: boolean; load?: AbortSignal } = {}
) => {
  try {
    const request = load ? mapRequest : ++mapRequest
    if (!keepDemoLoad) lastPick = ++picks
    // Try to get world bounds from conversion.json (derived from BSP),
    // then merge with any hardcoded camera/control offsets
    const worldBounds = await fetchMapWorldBounds(mapName)
    if (request !== mapRequest || load?.aborted) return // a demo or map picked since
    const overrides = getMapBoundaries(mapName)
    // A map without converted geometry has nothing to place: the default map's bounds only give the camera a start, and
    // World reports the map as missing (MapNotice)
    const defaultBoundaries = getMapFolder(mapName)
      ? null
      : getMapBoundaries(initialState.scene.map)

    const boundaries: MapBoundaries | null = worldBounds
      ? {
          ...overrides,
          boundaryMin: worldBounds.boundaryMin,
          boundaryMax: worldBounds.boundaryMax,
          cameraOffset:
            overrides?.cameraOffset ?? worldBounds.camera?.cameraOffset ?? FALLBACK_CAMERA_OFFSET,
        }
      : overrides ?? defaultBoundaries
    const mapKey = getMapBoundariesKey(mapName) ?? mapName
    const savedRtsCenter = getState().settings.scene.rtsCenters[mapKey]
    const rtsCenter = savedRtsCenter ?? overrides?.rtsCenter ?? worldBounds?.camera?.rtsCenter
    const boundariesWithCenter = rtsCenter && boundaries ? { ...boundaries, rtsCenter } : boundaries

    if (!boundariesWithCenter?.boundaryMin || !boundariesWithCenter?.boundaryMax) {
      // Every converted map has a conversion.json, so its request failed; other bounds would misplace the geometry
      if (quiet) return
      reportError(
        "Couldn't load this map",
        `The data of ${mapName} did not load. Try again, or reload the page.`
      )
      return
    }

    if (!keepDemoLoad) cancelDemoLoad()
    // The first load of a chain holds the board, a later one finds only the map of the load before it
    heldBoard = load ? heldBoard ?? rememberBoard() : undefined
    leaveRecentDemo()

    // Remember to update the non-redux instances!
    releaseReplacedDemo(useInstance.getState().parsedDemo)
    useInstance.getState().setParsedDemo(undefined)
    cancelHighlanderExtras()
    useInstance.getState().setExtras(undefined)
    useInstance.getState().setExtrasStatus('idle', 0)
    useInstance.getState().setPovCameraOverride(undefined)
    useInstance.getState().setFocusedObject(undefined)
    useInstance.getState().setLastFocusedPOV(undefined)
    useInstance.getState().setMapCenterPickerActive(false)
    useInstance.getState().setScoreboardOpen(false)
    retryFailedMap(mapName)

    dispatch({
      type: 'LOAD_SCENE_FROM_PARSER',
      payload: {
        scene: {
          ...initialState.scene,
          map: mapName,
          bounds: parseMapBoundaries(boundariesWithCenter),
        },
        playback: initialState.playback,
      },
    })
  } catch (error) {
    console.error(error)
  }
}

export const changeControlsModeAction = async (
  mode: ControlsMode,
  options: { direction: 'next' | 'prev' } = { direction: 'next' }
) => {
  try {
    if (mode === ControlsMode.POV) {
      // In order to determine which POV we should follow next, we have to figure out the
      // players at the current tick & what classes they currently are. This information isn't
      // available in the THREE.js scene directly, so we need to call getPlayersAtTick() and
      // then "append" that information to each scene Actor. This definitely seems suboptimal,
      // but this action should not be called super frequently so we'll just let it slide.
      const tick = getState().playback.tick
      const demo = useInstance.getState().parsedDemo
      if (!demo) return
      let playersThisTick = demo.getPlayersAtTick(tick)

      let actors = getSceneActors(useInstance.getState().threeScene)

      // Append the current selected class to the Actor
      actors.forEach(actor => {
        const player = playersThisTick.find(
          player => player.user.entityId === actor.userData.entityId
        )
        actor.userData.classId = player?.classId || 0
      })

      // Sort by teams then class order
      actors = sortBy(actors, [o => o.userData.team, o => CLASS_ORDER_MAP[o.userData.classId]])

      const focusedObject = useInstance.getState().focusedObject
      const lastFocusedPOV = useInstance.getState().lastFocusedPOV

      const currentIndex = focusedObject ? actors.findIndex(({ id }) => id === focusedObject.id) : 0
      let nextIndex: number, nextActor: THREE.Object3D

      switch (options.direction) {
        case 'prev':
          nextIndex = (currentIndex + actors.length - 1) % actors.length
          break

        case 'next':
        default:
          nextIndex = (currentIndex + 1) % actors.length
          break
      }

      nextActor = actors[nextIndex]

      // Player transitioned from RTS to POV
      // So we should go back to the POV of the last person they spectated
      if (focusedObject === undefined) {
        // unless he left the scene since (disconnected, or a seek to before he joined)
        const lastId = lastFocusedPOV?.userData?.entityId
        const entityId = actors.some(actor => actor.userData.entityId === lastId)
          ? lastId
          : actors[0]?.userData?.entityId
        jumpToPlayerPOVCamera(entityId, { resume: true })
        return
      }

      // Player transitioned from POV to POV
      // So we should spectate to the POV of the next person
      if (nextActor) {
        jumpToPlayerPOVCamera(nextActor.userData.entityId)
        return
      }

      // No actors found in the scene
      // Just reset back to RTS camera
      jumpToRtsCamera()
    }

    if (mode === ControlsMode.SPECTATOR) {
      jumpToSpectatorCamera()
    }

    if (mode === ControlsMode.RTS) {
      jumpToRtsCamera()
    }
  } catch (error) {
    console.error(error)
  }
}

// Counts the POV picks a user makes (lists, killfeed, next/prev, bridge), so Actors can tell a pick of the player
// shown as a stand-in from its own re-resolved focus. A count of UI events, no demo or store snapshot (rule 12.3).
let povPicks = 0
export const getPovPicks = () => povPicks

// Right after a seek the scene still holds the old tick's actors, and React mounts the new ones some frames later
const ACTOR_MOUNT_FRAMES = 30
// Every camera jump takes a number, so a POV jump that waits for its actor gives way to a newer one
let cameraJumps = 0

/**
 * `resume: true` returns to the last POV (RTS or spectator to POV) and does not count as a pick. `follow: true` is a
 * live session showing someone else's view: any other call is the user's own and ends the following.
 */
export const jumpToPlayerPOVCamera = async (
  entityId: number,
  options: { resume?: boolean; follow?: boolean } = {}
) => {
  try {
    if (!options.follow) followHook.takeOver?.()
    const jump = ++cameraJumps
    const demo = useInstance.getState().parsedDemo
    const findActor = () =>
      getSceneActors(useInstance.getState().threeScene).find(
        ({ userData }) => userData.entityId === entityId
      )
    const isDrawnNow = () =>
      !!demo && playersAt(demo, renderTickOf(getState().playback.tick)).byEntity.has(entityId)

    let actor = findActor()
    for (let frame = 0; !actor && frame < ACTOR_MOUNT_FRAMES && isDrawnNow(); frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (jump !== cameraJumps || useInstance.getState().parsedDemo !== demo) return null
      actor = findActor()
    }

    if (!actor) return null

    if (!options.resume) povPicks++
    useInstance.getState().setFocusedObject(actor)
    useInstance.getState().setLastFocusedPOV(actor)

    dispatch({ type: 'CHANGE_CONTROLS_MODE', payload: 'pov' })
  } catch (error) {
    console.error(error)
  }
}

export const jumpToSpectatorCamera = async (options: { follow?: boolean } = {}) => {
  try {
    if (!options.follow) followHook.takeOver?.()
    cameraJumps++
    dispatch({ type: 'CHANGE_CONTROLS_MODE', payload: 'spectator' })

    useInstance.getState().setFocusedObject(undefined)
    useInstance.getState().setPovCameraOverride(undefined)
  } catch (error) {
    console.error(error)
  }
}

export const jumpToRtsCamera = async (options: { follow?: boolean } = {}) => {
  try {
    if (!options.follow) followHook.takeOver?.()
    cameraJumps++
    dispatch({ type: 'CHANGE_CONTROLS_MODE', payload: 'rts' })

    useInstance.getState().setFocusedObject(undefined)
    useInstance.getState().setPovCameraOverride(undefined)
  } catch (error) {
    console.error(error)
  }
}

/** The RTS camera back to the map overview. jumpToRtsCamera leaves the view alone when it is on already (debugBridge). */
export const resetRtsCameraAction = () => {
  const { controls } = useInstance.getState().threeScene as THREE.Scene & { controls?: any }
  if (controls?.name === ControlsMode.RTS) controls.reset()
}

export const changeSceneModeAction = async (mode: SceneMode | 'next') => {
  if (mode === 'next') {
    const currMode = getState().settings.scene.mode
    const currIndex = Object.values(SceneMode).findIndex(value => value === currMode)
    if (currIndex !== -1) {
      const nextIndex = (currIndex + 1) % Object.values(SceneMode).length
      const nextMode = Object.values(SceneMode)[nextIndex]
      if (nextMode) {
        mode = nextMode
      }
    }
  }

  if (mode) {
    await updateSettingsOptionAction('scene.mode', mode)
    addEventHistoryAction('changeMaterial', mode)
  }
}

//
// ─── PLAYBACK ───────────────────────────────────────────────────────────────────
//

/**
 * Play, pause, seek or speed as the user asks for it. In a live session it may be swallowed (transport.gate), and then
 * this is false: show no note about it.
 */
const requestTransport = (change: TransportChange): boolean => {
  const { maxTicks } = getState().playback
  const next = { ...change }
  if (next.tick !== undefined) {
    next.tick = clamp(Math.round(next.tick) || 1, 1, maxTicks)
    // Playback pauses once it has reached the last tick
    if (next.tick >= maxTicks) next.playing = false
  }
  if (useInstance.getState().parsedDemo && transport.gate && !transport.gate(next)) return false
  dispatch({ type: 'SET_TRANSPORT', payload: next })
  return true
}

/** Changes the transport for a live session: no gate, no note, and nothing without a demo. */
export const applyTransportAction = (change: TransportChange) => {
  if (!useInstance.getState().parsedDemo) return
  const { playback } = getState()
  const next = { ...change }
  if (next.tick !== undefined) next.tick = clamp(Math.round(next.tick) || 1, 1, playback.maxTicks)
  // Every dispatch runs all selectors of the page
  const isSame = (Object.keys(next) as (keyof TransportChange)[]).every(
    key => next[key] === undefined || next[key] === playback[key]
  )
  if (!isSame) dispatch({ type: 'SET_TRANSPORT', payload: next })
}

/** Seeks, as asked for by the user. False when a live session did not let it through. */
export const goToTickAction = (tick: number): boolean => {
  try {
    return requestTransport({ tick })
  } catch (error) {
    console.error(error)
    return false
  }
}

/** The playback loop's own step. */
export const advancePlaybackAction = (tick: number) => {
  const { maxTicks } = getState().playback
  dispatch({ type: 'GO_TO_TICK', payload: tick })
  // Automatically pause playback once it has reached the last tick
  if (tick >= maxTicks) dispatch({ type: 'TOGGLE_PLAYBACK', payload: false })
}

/** Where a demo that has just loaded starts. In a live session everyone starts where the others are. */
export const startAtTickAction = (tick: number) => {
  if (!transport.gate) goToTickAction(tick)
}

export const playbackJumpAction = async (direction: string) => {
  try {
    if (!useInstance.getState().parsedDemo) return

    const PLAYBACK_JUMP_TICK_INCREMENT = 50
    const tick = getState().playback.tick

    switch (direction) {
      case 'seekBackward':
        if (goToTickAction(tick - PLAYBACK_JUMP_TICK_INCREMENT)) addEventHistoryAction('seekBackward')
        break

      case 'seekForward':
        if (goToTickAction(tick + PLAYBACK_JUMP_TICK_INCREMENT)) addEventHistoryAction('seekForward')
        break

      case 'previousTick':
        if (goToTickAction(tick - 1)) addEventHistoryAction('previousTick')
        break

      case 'nextTick':
        if (goToTickAction(tick + 1)) addEventHistoryAction('nextTick')
        break

      default:
        break
    }
  } catch (error) {
    console.error(error)
  }
}

export const togglePlaybackAction = async (playing = undefined) => {
  try {
    if (!useInstance.getState().parsedDemo) return

    // Use {playing} value if provided - otherwise use the inverse of current value
    const isPlaying = playing !== undefined ? playing : !getState().playback.playing
    const isAtEnd = getState().playback.maxTicks === getState().playback.tick

    // Pressing play when at the end of playback should trigger restart
    const change = { playing: isPlaying, ...(isAtEnd ? { tick: 1 } : {}) }
    if (requestTransport(change)) addEventHistoryAction(isPlaying ? 'play' : 'pause')
  } catch (error) {
    console.error(error)
  }
}

/** Play or pause without the note over the playback bar. */
export const setPlayingAction = (playing: boolean) => requestTransport({ playing })

export const changePlaySpeedAction = async (speed: 'faster' | 'slower' | number) => {
  try {
    if (!useInstance.getState().parsedDemo) return

    // Provide the option to pass strings "faster" or "slower" as the {speed} param instead
    // which will simply cycle the options as defined in PlaybackPanel
    const currentSpeed = getState().playback.speed
    const currentIndex = PLAYBACK_SPEED_OPTIONS.findIndex(({ value }) => value === currentSpeed)
    const prevIndex = clamp(currentIndex - 1, 0, PLAYBACK_SPEED_OPTIONS.length - 1)
    const nextIndex = clamp(currentIndex + 1, 0, PLAYBACK_SPEED_OPTIONS.length - 1)

    const next =
      speed === 'faster'
        ? PLAYBACK_SPEED_OPTIONS[prevIndex].value
        : speed === 'slower'
          ? PLAYBACK_SPEED_OPTIONS[nextIndex].value
          : speed
    if (!requestTransport({ speed: next }) || typeof speed === 'number') return
    addEventHistoryAction('changePlaySpeed', next + '× speed')
  } catch (error) {
    console.error(error)
  }
}

let forceShowPanelTimer: ReturnType<typeof setTimeout> | undefined

export const forceShowPanelAction = async (forceShowPanel?: boolean) => {
  try {
    if (forceShowPanel === undefined) {
      forceShowPanel = !getState().playback.forceShowPanel
    }

    dispatch({ type: 'FORCE_SHOW_PANEL', payload: forceShowPanel })

    // One timer: an earlier tap's would hide the panel partway through the next showing
    clearTimeout(forceShowPanelTimer)
    forceShowPanelTimer = setTimeout(() => dispatch({ type: 'FORCE_SHOW_PANEL', payload: false }), 1500)
  } catch (error) {
    console.error(error)
  }
}

//
// ─── SETTINGS ───────────────────────────────────────────────────────────────────
//

export const loadSettingsAction = async () => {
  try {
    const defaultSettings = getState().settings
    const settings = await readStored<StoreState['settings']>('settings')

    // Always default to untextured on mobile devices because textured scene takes up
    // a lot of memory - and risk the device's browser crashing.
    if (settings && isMobile) {
      settings.scene.mode = SceneMode.UNTEXTURED
    }
    if (settings?.controls) migrateRtsSettings(settings.controls)

    dispatch({
      type: 'LOAD_SETTINGS',
      payload: { settings: merge(cloneDeep(defaultSettings), settings) },
    })
  } catch (error) {
    console.error(error)
  }
}

/** `option` is a path like 'ui.showChat', or its keys when one of them can hold a dot. */
export const updateSettingsOptionAction = async (option: string | string[], value: any) => {
  try {
    dispatch({ type: 'UPDATE_SETTINGS_OPTION', payload: { option, value } })

    updateStored<StoreState['settings']>('settings', stored =>
      set(stored ?? cloneDeep(getState().settings), option, value)
    ).catch(console.error)
  } catch (error) {
    console.error(error)
  }
}

/** Every setting back to its default, except the map centres the user picked by hand. */
export const resetSettingsAction = async () => {
  try {
    const defaultsWith = (rtsCenters: StoreState['settings']['scene']['rtsCenters']) => {
      const settings = cloneDeep(initialState.settings)
      settings.scene.rtsCenters = rtsCenters
      return settings
    }
    const { rtsCenters } = getState().settings.scene

    dispatch({ type: 'LOAD_SETTINGS', payload: { settings: defaultsWith(rtsCenters) } })
    addEventHistoryAction('resetSettings', 'Settings reset')

    updateStored<StoreState['settings']>('settings', stored =>
      defaultsWith({ ...rtsCenters, ...stored?.scene?.rtsCenters })
    ).catch(console.error)
  } catch (error) {
    console.error(error)
  }
}

export const toggleMapCenterPickerAction = async (active?: boolean) => {
  try {
    const nextActive =
      active !== undefined ? active : !useInstance.getState().mapCenterPickerActive
    useInstance.getState().setMapCenterPickerActive(nextActive)
  } catch (error) {
    console.error(error)
  }
}

export const setSceneRtsCenterAction = async (point: { x: number; y: number; z: number }) => {
  try {
    const nextCenter = new THREE.Vector3(point.x, point.y, point.z)
    const mapName = getState().scene.map
    const mapKey = getMapBoundariesKey(mapName) ?? mapName
    const sceneBoundaryMin = getState().scene.bounds.min

    dispatch({ type: 'SET_SCENE_RTS_CENTER', payload: nextCenter })
    useInstance.getState().setMapCenterPickerActive(false)

    const modelWorldBounds = await fetchMapWorldBounds(mapName)
    const settingsCenter = modelWorldBounds
      ? translatePointBetweenBoundaryMins(
          point,
          sceneBoundaryMin,
          modelWorldBounds.boundaryMin
        )
      : point

    // A workshop map has a dot in its name
    await updateSettingsOptionAction(['scene', 'rtsCenters', mapKey], settingsCenter)
  } catch (error) {
    console.error(error)
  }
}

// Provide an action to easily toggle boolean setting options
export const toggleSettingsOptionAction = async (option: string) => {
  try {
    const settings = getState().settings
    const previousValue = get(settings, option)

    if (previousValue === undefined) return null

    await updateSettingsOptionAction(option, !previousValue)
  } catch (error) {
    console.error(error)
  }
}

//
// ─── SETUPS ─────────────────────────────────────────────────────────────────────
//

export const loadSetupsAction = async () => {
  try {
    const setups = await readStored<SavedSetup[]>('setups')
    dispatch({ type: 'LOAD_SETUPS', payload: normalizeStoredSetups(setups) })
  } catch (error) {
    console.error(error)
  }
}

/** Stores one change to the setups, then shows the stored list, which may hold setups saved in other tabs. */
const persistSetups = async (change: (setups: SavedSetup[]) => SavedSetup[]) => {
  try {
    const stored = await updateStored<SavedSetup[]>('setups', stored =>
      change(Array.isArray(stored) ? stored.filter(Boolean) : [])
    )
    dispatch({ type: 'LOAD_SETUPS', payload: normalizeStoredSetups(stored) })
  } catch (error) {
    console.error(error)
    addEventHistoryAction('setupsNotStored', 'Setups could not be stored in this browser')
  }
}

export const setSetupDraftNameAction = async (name: string) => {
  try {
    dispatch({ type: 'SET_SETUP_DRAFT_NAME', payload: name })
  } catch (error) {
    console.error(error)
  }
}

export const bootstrapSharedSetupFromHashAction = async () => {
  try {
    const token = parseSetupHash(window.location.hash)
    if (!token) return null

    const setup = deserializeSetupFromShareToken(token)
    if (!setup) {
      console.warn('Ignoring invalid or unsupported shared setup URL.')
      return null
    }

    sharedSetupPick = ++picks
    dispatch({ type: 'SET_PENDING_SHARED_SETUP', payload: setup })
    dispatch({ type: 'SET_SETUP_DRAFT_NAME', payload: setup.name })
    // The link may be opened while any panel is open, and two open panels cover each other
    Object.values(UIPanelType).forEach(name =>
      dispatch({ type: 'SET_UI_PANEL_INACTIVE', payload: { name } })
    )
    // Below this width (useIsMobile) the panel is a sheet that covers the board
    if (window.innerWidth >= 768 || lossOf(setup.map)) {
      dispatch({ type: 'SET_UI_PANEL_ACTIVE', payload: { name: UIPanelType.SETUPS } })
    }
    return setup
  } catch (error) {
    console.error(error)
    return null
  }
}

export const clearPendingSharedSetupAction = async () => {
  try {
    dispatch({ type: 'CLEAR_PENDING_SHARED_SETUP' })
  } catch (error) {
    console.error(error)
  }
}

/** What is drawn on this map and shows now, for a setup. */
const captureBoard = (): Pick<SavedSetup, 'map' | 'origin' | 'stickers' | 'drawings'> => {
  const { map, bounds } = getState().scene
  // A setup opens without a demo: what is pinned to a moment comes along while it shows, and is pinned no more
  const shown = elementsOnMap().filter(({ moment }) => momentOpacity(moment) > 0)
  return { map, origin: bounds.min.toArray(), ...getSetupFromBoard(shown, bounds.min) }
}

export const captureCurrentSetupAction = async (name: string): Promise<SavedSetup | null> => {
  try {
    const trimmedName = name.trim()
    if (!trimmedName) return null

    const camera = useInstance.getState().setupCameraBridge?.capture()
    if (!camera) {
      console.warn('Unable to capture setup camera because the viewer camera bridge is missing.')
      return null
    }

    const timestamp = Date.now()

    return {
      id: createSetupId(),
      version: SETUP_STORAGE_VERSION,
      name: trimmedName,
      ...captureBoard(),
      camera: cloneSetupCamera(camera),
      createdAt: timestamp,
      updatedAt: timestamp,
    }
  } catch (error) {
    console.error(error)
    return null
  }
}

export const saveCurrentSetupAction = async (name = getState().setups.draftName) => {
  try {
    const setup = await captureCurrentSetupAction(name)
    if (!setup) return null

    dispatch({ type: 'SAVE_SETUP', payload: setup })
    void persistSetups(setups => upsertSetup(setups, setup))
    addEventHistoryAction('saveSetup', setup.name)
    return setup
  } catch (error) {
    console.error(error)
    return null
  }
}

export const renameSetupAction = async (id: string, name: string) => {
  try {
    const trimmedName = name.trim()
    if (!trimmedName) return null

    const existingSetup = getSetupById(id)
    if (!existingSetup) return null

    const change = { id, name: trimmedName, updatedAt: Date.now() }
    dispatch({
      type: 'RENAME_SETUP',
      payload: { ...change, previousName: existingSetup.name },
    })
    void persistSetups(setups => renameSetup(setups, change))

    addEventHistoryAction('renameSetup', trimmedName)
    return trimmedName
  } catch (error) {
    console.error(error)
    return null
  }
}

export const updateSetupFromCurrentAction = async (id: string) => {
  try {
    const existingSetup = getSetupById(id)
    if (!existingSetup) return null

    const camera = useInstance.getState().setupCameraBridge?.capture()
    if (!camera) return null

    const nextSetup: SavedSetup = {
      ...existingSetup,
      ...captureBoard(),
      camera: cloneSetupCamera(camera),
      updatedAt: Date.now(),
    }

    dispatch({ type: 'UPDATE_SETUP', payload: nextSetup })
    void persistSetups(setups => upsertSetup(setups, nextSetup))
    addEventHistoryAction('updateSetup', existingSetup.name)
    return nextSetup
  } catch (error) {
    console.error(error)
    return null
  }
}

export const deleteSetupAction = async (id: string) => {
  try {
    const existingSetup = getSetupById(id)
    if (!existingSetup) return

    dispatch({ type: 'DELETE_SETUP', payload: id })
    void persistSetups(setups => removeSetup(setups, id))
    addEventHistoryAction('deleteSetup', existingSetup.name)
  } catch (error) {
    console.error(error)
  }
}

export const applySetupAction = async (
  setup: SavedSetup,
  options: { fromShared?: boolean } = {}
) => {
  try {
    if (isDemoPickBlocked()) {
      dispatch({ type: 'CLEAR_PENDING_SHARED_SETUP' })
      return false
    }

    const setupCameraBridge = useInstance.getState().setupCameraBridge
    if (!setupCameraBridge) {
      console.warn('Unable to apply setup because the viewer camera bridge is missing.')
      return false
    }

    clearNotice()

    const currentMap = getState().scene.map
    const parsedDemo = useInstance.getState().parsedDemo
    // The page's own URL can name a setup and a demo: the setup shows while the demo loads
    const keepDemoLoad = options.fromShared && sharedSetupPick < lastPick

    if (parsedDemo || currentMap !== setup.map) {
      await loadEmptySceneMapAction(setup.map, { keepDemoLoad })

      // Not loaded: the scene on screen is still the one from before, and the setup does not belong on it
      if (useInstance.getState().parsedDemo || getState().scene.map !== setup.map) {
        dispatch({ type: 'CLEAR_PENDING_SHARED_SETUP' })
        return false
      }
    } else {
      mapRequest++
      heldBoard = undefined
      if (!keepDemoLoad) {
        lastPick = ++picks
        cancelDemoLoad()
      }
    }

    const sceneOrigin = getState().scene.bounds.min
    const map = currentBoardMap()
    // New ids: the same setup may be on the board already, in a session as someone else's
    const elements = getSetupElements(setup, sceneOrigin, () => ({
      id: createElementId(),
      by: ownAuthor(),
      map,
    }))
    replaceElements(
      elementsOnMap().filter(canChange).map(({ id }) => id),
      elements
    )
    dispatch({ type: 'APPLY_SETUP', payload: { name: setup.name } })
    setupCameraBridge.apply(getSetupCamera(setup, sceneOrigin))
    dispatch({ type: 'CLEAR_PENDING_SHARED_SETUP' })
    // A shared one is what the address bar names
    if (!options.fromShared) replaceDemoPageUrl()

    addEventHistoryAction(options.fromShared ? 'loadSharedSetup' : 'loadSetup', setup.name)
    return true
  } catch (error) {
    console.error(error)
    return false
  }
}

export const applySetupByIdAction = async (id: string, options: { fromShared?: boolean } = {}) => {
  try {
    const setup = getSetupById(id)
    if (!setup) return false
    return applySetupAction(setup, options)
  } catch (error) {
    console.error(error)
    return false
  }
}

/** Copies the link and says whether the drawings are in it. Null when nothing was copied. */
export const copySetupShareUrlAction = async (setupOrId: SavedSetup | string) => {
  try {
    const setup = typeof setupOrId === 'string' ? getSetupById(setupOrId) : setupOrId
    if (!setup || !navigator.clipboard) return null

    const link = buildSetupShareUrl(setup)
    await navigator.clipboard.writeText(link.url)
    addEventHistoryAction('copySetupLink', setup.name)
    return link
  } catch (error) {
    console.error(error)
    return null
  }
}

//
// ─── UI ─────────────────────────────────────────────────────────────────────────
//

export const toggleUIPanelAction = async (name: UIPanelType, active?: boolean) => {
  try {
    // Use {active} value if provided - otherwise use the inverse of current value
    const isActive = active !== undefined ? active : !getState().ui.activePanels.includes(name)

    if (isActive) {
      dispatch({ type: 'SET_UI_PANEL_ACTIVE', payload: { name: name } })
    } else {
      dispatch({ type: 'SET_UI_PANEL_INACTIVE', payload: { name: name } })
    }
  } catch (error) {
    console.error(error)
  }
}

export const popUIPanelAction = async () => {
  try {
    dispatch({ type: 'POP_UI_PANEL' })
  } catch (error) {
    console.error(error)
  }
}

export const setSettingsTabAction = async (tab: SettingsTab) => {
  try {
    dispatch({ type: 'SET_SETTINGS_TAB', payload: tab })
  } catch (error) {
    console.error(error)
  }
}

/** Opens the settings on the Keys tab, or closes them when that is what they show. */
export const toggleShortcutsAction = async () => {
  try {
    const { activePanels, settingsTab, keysShown, hudHidden } = getState().ui
    const isShowing =
      !hudHidden &&
      activePanels.includes(UIPanelType.SETTINGS) &&
      (keysShown || settingsTab === 'keys')

    if (isShowing) {
      dispatch({ type: 'SET_UI_PANEL_INACTIVE', payload: { name: UIPanelType.SETTINGS } })
      return
    }

    // The spectator camera holds the cursor that scrolls the list
    releasePointerLock()

    without(activePanels, UIPanelType.SETTINGS).forEach(name =>
      dispatch({ type: 'SET_UI_PANEL_INACTIVE', payload: { name } })
    )
    dispatch({ type: 'SET_UI_PANEL_ACTIVE', payload: { name: UIPanelType.SETTINGS, keys: true } })
  } catch (error) {
    console.error(error)
  }
}

export const setHudHiddenAction = async (hidden: boolean) => {
  try {
    // Tab still opens the scoreboard over a hidden HUD, so one that a click left open has to close
    if (hidden) useInstance.getState().setScoreboardOpen(false)
    dispatch({ type: 'SET_HUD_HIDDEN', payload: hidden })
  } catch (error) {
    console.error(error)
  }
}

//
// ─── DRAWING ────────────────────────────────────────────────────────────────────
//

/** Everything on the board that belongs to this map. */
const elementsOnMap = (): BoardElement[] => {
  const map = currentBoardMap()
  return [...useBoard.getState().elements.values()].filter(element => element.map === map)
}

export const setDrawingBrushColorAction = async (color: string) => {
  try {
    dispatch({ type: 'SET_DRAWING_BRUSH_COLOR', payload: color })
  } catch (error) {
    console.error(error)
  }
}

export const setDrawingBrushRadiusAction = async (radius: number) => {
  try {
    dispatch({ type: 'SET_DRAWING_BRUSH_RADIUS', payload: radius })
  } catch (error) {
    console.error(error)
  }
}

export const setStickersPanelOpenAction = async (open: boolean) => {
  try {
    if (open) releasePointerLock()

    dispatch({ type: 'SET_STICKERS_PANEL_OPEN', payload: open })
  } catch (error) {
    console.error(error)
  }
}

export const selectStickerAction = (stickerId?: string) =>
  useBoard.setState({ selectedId: stickerId })

export const startStickerDragAction = async (payload: {
  kind: StickerDragKind
  stickerId?: string
  sticker?: StickerDefinition
  screenX: number
  screenY: number
}) => {
  try {
    dispatch({ type: 'START_STICKER_DRAG', payload })
  } catch (error) {
    console.error(error)
  }
}

export const cancelStickerDragAction = async () => {
  try {
    dispatch({ type: 'CANCEL_STICKER_DRAG' })
  } catch (error) {
    console.error(error)
  }
}

/** Puts a sticker on the board. The position is in Source units. */
export const addStickerAction = (sticker: StickerDefinition, position: Point) => {
  const { isPinning } = useBoard.getState()
  const moment = isPinning ? currentMoment() : null
  const id = createElementId()
  const isAdded = putElement({
    kind: 'sticker',
    id,
    by: ownAuthor(),
    map: currentBoardMap(),
    color: getStickerColor(sticker),
    ...(moment ? { moment } : {}),
    position,
    sticker,
  })
  if (isAdded) selectStickerAction(id)
}

export const moveStickerAction = (id: string, position: Point) => {
  const element = useBoard.getState().elements.get(id)
  // Someone may have removed it during the drag
  if (element?.kind !== 'sticker') return
  if (element.position.every((value, axis) => value === position[axis])) return
  changeBoard({ do: 'put', elements: [{ ...element, position }] })
}

/** Removes the stickers of this map that one may change. The drawings stay. */
export const clearStickersAction = () =>
  removeElements(
    elementsOnMap()
      .filter(element => element.kind === 'sticker' && canChange(element))
      .map(({ id }) => id)
  )

//
// ─── BOOKMARKS ──────────────────────────────────────────────────────────────────
//

// Kept per demo under the storage key 'bookmarks'. Without a demo they last as long as the scene.

const restoreBookmarks = async (demo: AsyncParser) => {
  try {
    const saved = await readStored<SavedBookmarks>('bookmarks')
    if (useInstance.getState().parsedDemo !== demo) return

    const { maxTicks } = getState().playback
    const ticks = (saved?.[getDemoBookmarksKey(demo)]?.demoTicks ?? [])
      .map(demoTick => demoTick - demo.startDemoTick)
      .filter(tick => tick >= 1 && tick <= maxTicks)
    if (ticks.length > 0) dispatch({ type: 'RESTORE_BOOKMARKS', payload: ticks })
  } catch (error) {
    console.error(error)
  }
}

const persistBookmarks = (
  change: (demoTicks: number[], toDemoTick: (tick: number) => number) => number[]
) => {
  const demo = useInstance.getState().parsedDemo
  if (!demo) return

  const { startDemoTick } = demo
  const saveAs = { key: getDemoBookmarksKey(demo), map: demo.header.map }
  updateStored<SavedBookmarks>('bookmarks', saved =>
    changeSavedBookmarks(saved, saveAs, demoTicks => change(demoTicks, tick => tick + startDemoTick))
  ).catch(console.error)
}

export const toggleBookmarkAction = async (tick?: number) => {
  try {
    if (!useInstance.getState().parsedDemo) return

    const currentTick = tick ?? getState().playback.tick
    const bookmarks = getState().bookmarks

    if (bookmarks.includes(currentTick)) {
      removeBookmarkAction(currentTick)
      addEventHistoryAction('removeBookmark', `Tick ${currentTick}`)
    } else {
      dispatch({ type: 'ADD_BOOKMARK', payload: currentTick })
      persistBookmarks((demoTicks, toDemoTick) => union(demoTicks, [toDemoTick(currentTick)]))
      addEventHistoryAction('addBookmark', `Tick ${currentTick}`)
    }
  } catch (error) {
    console.error(error)
  }
}

export const removeBookmarkAction = async (tick: number) => {
  try {
    dispatch({ type: 'REMOVE_BOOKMARK', payload: tick })
    persistBookmarks((demoTicks, toDemoTick) => without(demoTicks, toDemoTick(tick)))
  } catch (error) {
    console.error(error)
  }
}

export const clearBookmarksAction = async () => {
  try {
    dispatch({ type: 'CLEAR_BOOKMARKS' })
    persistBookmarks(() => [])
    addEventHistoryAction('clearBookmarks', 'Bookmarks cleared')
  } catch (error) {
    console.error(error)
  }
}

// ─── EVENT HISTORY ───────────────────────────────────────────────────────────

export const addEventHistoryAction = async (type: string, value?: string) => {
  try {
    dispatch({ type: 'ADD_EVENT_HISTORY', payload: { type, value, timestamp: Date.now() } })
  } catch (error) {
    console.error(error)
  }
}

// ─── DOWNLOADS ────────────────────────────────────────────────────────────────

export const addDownloadAction = async ({
  type,
  name,
  url,
}: Pick<Download, 'type' | 'name' | 'url'>) => {
  try {
    dispatch({
      type: 'ADD_DOWNLOAD',
      payload: { type, name, url, status: 'loading', progress: 0 },
    })
  } catch (error) {
    console.error(error)
  }
}

export const updateDownloadAction = async (
  url: string,
  { progress, size, received }: Pick<Download, 'progress' | 'size' | 'received'>
) => {
  try {
    if (received) {
      dispatch({ type: 'UPDATE_DOWNLOAD', payload: { url, received } })
    }

    if (size) {
      dispatch({ type: 'UPDATE_DOWNLOAD', payload: { url, size } })
    }

    if (progress) {
      dispatch({ type: 'UPDATE_DOWNLOAD', payload: { url, progress: round(progress, 1) } })

      if (progress >= 100) {
        dispatch({ type: 'UPDATE_DOWNLOAD', payload: { url, status: 'success' } })
      }
    }
  } catch (error) {
    console.error(error)
  }
}

/**
 * Ends a download. Call it on success and on failure: without a Content-Length the progress never reaches 100.
 * An url without an entry is ignored.
 */
export const finishDownloadAction = (url: string, status: 'success' | 'error' = 'success') => {
  dispatch({
    type: 'UPDATE_DOWNLOAD',
    payload: { url, status, ...(status === 'success' ? { progress: 100 } : {}) },
  })
}

/** Downloads a file with its progress in the downloads overlay. Rejects with the axios error. */
export const downloadFileAction = async (
  download: Pick<Download, 'type' | 'name' | 'url'>,
  signal?: AbortSignal
): Promise<ArrayBuffer> => {
  const { url } = download
  await addDownloadAction(download)
  try {
    // XHR (axios) rather than fetch and a reader: joining the chunks would hold a large demo in memory twice
    const { data } = await axios.get<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
      withCredentials: false,
      signal,
      onDownloadProgress: event => {
        updateDownloadAction(url, {
          progress: event.progress ? event.progress * 100 : 0,
          size: event.total,
          received: event.total ? undefined : event.loaded,
        })
      },
    })
    finishDownloadAction(url)
    return data
  } catch (error) {
    // cancelDemoLoad has removed an aborted entry, and a new download of the same file may already show there
    if (!signal?.aborted) finishDownloadAction(url, 'error')
    throw error
  }
}

function getSetupById(id: string): SavedSetup | undefined {
  return getState().setups.items.find(setup => setup.id === id)
}
