import { set, cloneDeep, clamp, uniq, without, sortedUniq, sortBy } from 'lodash'

import { StoreState, StoreAction, useInstance } from './store'
import { SavedSetup } from '@constants/types'
import { removeSetup, renameSetup, upsertSetup } from '@utils/setups'
import { createInitialStickerDragState } from './drawing'

const reducers = (state: StoreState, action: StoreAction) => {
  switch (action.type) {
    //
    // ─── PARSER ──────────────────────────────────────────────────────
    //

    case 'PARSE_DEMO_INIT':
      return {
        ...state,
        parser: { ...state.parser, status: 'loading', progress: 0, error: null },
      }

    case 'PARSE_DEMO_PROGRESS':
      return {
        ...state,
        parser: { ...state.parser, progress: action.payload },
      }

    case 'PARSE_DEMO_SUCCESS':
      return {
        ...state,
        parser: { ...state.parser, status: 'done', progress: 100 },
      }

    case 'PARSE_DEMO_CANCEL':
      return {
        ...state,
        parser: { ...state.parser, status: 'done', error: null },
      }

    case 'PARSE_DEMO_ERROR':
      return {
        ...state,
        parser: { ...state.parser, status: 'done', error: action.payload },
      }

    //
    // ─── SCENE ───────────────────────────────────────────────────────
    //

    case 'LOAD_SCENE_FROM_PARSER':
      return {
        ...state,
        scene: action.payload.scene,
        playback: action.payload.playback,
        drawing: closeStickers(state.drawing),
        bookmarks: [],
      }

    // The controls stay as they are: the camera of the board is applied after this, as a setup's is
    case 'RESTORE_BOARD':
      return {
        ...state,
        scene: { ...action.payload.scene, controls: state.scene.controls },
        playback: action.payload.playback,
        bookmarks: action.payload.bookmarks,
        drawing: closeStickers(state.drawing),
      }

    case 'CHANGE_CONTROLS_MODE':
      /**
       * There is a severe problem with @react-three/postprocessing Selection and Select
       * components that cause our custom Controls to never dispose properly when switching
       * modes. Even though they are no longer on the scene, they never seem to "unmount"
       *
       * To workaround this, we manually call dispose() on these controls before switching
       * to the next one. Not sure if the issue is with our custom controls or the postprocessing
       * implementation of Selection/Select - but those components seem straightforward, so
       * really not sure where the issue lies.
       */
      const currentControls = (useInstance.getState().threeScene as any).controls
      if (currentControls && action.payload !== currentControls.name) {
        currentControls.dispose?.()
      }

      return {
        ...state,
        scene: {
          ...state.scene,
          controls: { ...state.scene.controls, mode: action.payload },
        },
      }

    case 'SET_SCENE_RTS_CENTER':
      return {
        ...state,
        scene: {
          ...state.scene,
          bounds: {
            ...state.scene.bounds,
            defaultRtsCenter: action.payload.clone(),
          },
        },
      }

    //
    // ─── PLAYBACK ────────────────────────────────────────────────────
    //

    case 'GO_TO_TICK':
      return {
        ...state,
        // Whole ticks only: a fraction (?tick=1000.5) finds no projectiles
        playback: {
          ...state.playback,
          tick: clamp(Math.round(action.payload) || 1, 1, state.playback.maxTicks),
        },
      }

    case 'PLAYBACK_END_REACHED':
      return { ...state, playback: { ...state.playback, playing: false } }

    // Tick, playing and speed at once: a pause at a tick must not show the tick before it
    case 'SET_TRANSPORT':
      return {
        ...state,
        playback: { ...state.playback, ...action.payload },
      }

    case 'TOGGLE_PLAYBACK':
      return { ...state, playback: { ...state.playback, playing: action.payload } }

    case 'CHANGE_PLAY_SPEED':
      return { ...state, playback: { ...state.playback, speed: action.payload } }

    case 'FORCE_SHOW_PANEL':
      return { ...state, playback: { ...state.playback, forceShowPanel: action.payload } }

    //
    // ─── SETTINGS ────────────────────────────────────────────────────
    //

    case 'LOAD_SETTINGS':
      return { ...state, settings: action.payload.settings }

    case 'UPDATE_SETTINGS_OPTION':
      return {
        ...state,
        settings: set(cloneDeep(state.settings), action.payload.option, action.payload.value),
      }

    //
    // ─── SETUPS ──────────────────────────────────────────────────────
    //

    case 'LOAD_SETUPS':
      return {
        ...state,
        setups: {
          ...state.setups,
          items: sortSavedSetups(action.payload ?? []),
        },
      }

    case 'SET_SETUP_DRAFT_NAME':
      return {
        ...state,
        setups: {
          ...state.setups,
          draftName: action.payload,
        },
      }

    // The setup actions store the same change (persistSetups)
    case 'SAVE_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          items: sortSavedSetups(upsertSetup(state.setups.items, action.payload)),
          draftName: action.payload.name,
        },
      }

    case 'UPDATE_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          items: sortSavedSetups(upsertSetup(state.setups.items, action.payload)),
        },
      }

    case 'RENAME_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          items: sortSavedSetups(renameSetup(state.setups.items, action.payload)),
          draftName:
            state.setups.draftName === action.payload.previousName
              ? action.payload.name
              : state.setups.draftName,
        },
      }

    case 'DELETE_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          items: removeSetup(state.setups.items, action.payload),
        },
      }

    case 'SET_PENDING_SHARED_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          pendingSharedSetup: action.payload,
        },
      }

    case 'CLEAR_PENDING_SHARED_SETUP':
      return {
        ...state,
        setups: {
          ...state.setups,
          pendingSharedSetup: undefined,
        },
      }

    case 'APPLY_SETUP':
      return {
        ...state,
        drawing: closeStickers(state.drawing),
        setups: { ...state.setups, draftName: action.payload.name },
      }

    //
    // ─── UI ──────────────────────────────────────────────────────────
    //

    case 'SET_UI_PANEL_ACTIVE':
      return {
        ...state,
        ui: {
          ...state.ui,
          activePanels: uniq([...state.ui.activePanels, action.payload.name]),
          keysShown: !!action.payload.keys,
          hudHidden: false, // it would open unseen
        },
      }

    case 'SET_UI_PANEL_INACTIVE':
      return {
        ...state,
        ui: { ...state.ui, activePanels: without(state.ui.activePanels, action.payload.name) },
      }

    case 'POP_UI_PANEL':
      return {
        ...state,
        ui: {
          ...state.ui,
          activePanels: state.ui.activePanels.slice(0, state.ui.activePanels.length - 1),
        },
      }

    case 'SET_SETTINGS_TAB':
      return { ...state, ui: { ...state.ui, settingsTab: action.payload, keysShown: false } }

    case 'SET_HUD_HIDDEN':
      return { ...state, ui: { ...state.ui, hudHidden: action.payload } }

    case 'SET_DRAWING_BRUSH_COLOR':
      return {
        ...state,
        drawing: { ...state.drawing, brushColor: action.payload },
      }

    case 'SET_DRAWING_BRUSH_RADIUS':
      return {
        ...state,
        drawing: { ...state.drawing, brushRadius: action.payload },
      }

    case 'SET_STICKERS_PANEL_OPEN':
      return {
        ...state,
        drawing: {
          ...state.drawing,
          stickersPanelOpen: action.payload,
        },
      }

    case 'START_STICKER_DRAG':
      return {
        ...state,
        drawing: {
          ...state.drawing,
          stickerDrag: {
            active: true,
            kind: action.payload.kind,
            stickerId: action.payload.stickerId,
            sticker: action.payload.sticker,
            screenX: action.payload.screenX,
            screenY: action.payload.screenY,
          },
        },
      }

    case 'CANCEL_STICKER_DRAG':
      return {
        ...state,
        drawing: {
          ...state.drawing,
          stickerDrag: createInitialStickerDragState(),
        },
      }

    //
    // ─── EVENT HISTORY ───────────────────────────────────────────────
    //

    case 'ADD_EVENT_HISTORY':
      return {
        ...state,
        eventHistory: [action.payload, ...state.eventHistory].slice(0, 10),
      }

    //
    // ─── DOWNLOADS ───────────────────────────────────────────────────
    //

    case 'ADD_DOWNLOAD': {
      const downloads = new Map(state.downloads)
      downloads.set(action.payload.url, action.payload)
      return { ...state, downloads }
    }

    case 'REMOVE_DOWNLOAD': {
      const downloads = new Map(state.downloads)
      downloads.delete(action.payload.url)
      return { ...state, downloads }
    }

    case 'UPDATE_DOWNLOAD': {
      const downloads = new Map(state.downloads)
      const download = downloads.get(action.payload.url)

      if (download) {
        downloads.set(action.payload.url, { ...download, ...action.payload })
      }

      return { ...state, downloads }
    }

    //
    // ─── BOOKMARKS ────────────────────────────────────────────────────
    //

    case 'ADD_BOOKMARK':
      return {
        ...state,
        bookmarks: sortedUniq(sortBy([...state.bookmarks, action.payload])),
      }

    case 'RESTORE_BOOKMARKS':
      return {
        ...state,
        bookmarks: sortedUniq(sortBy([...state.bookmarks, ...action.payload])),
      }

    case 'REMOVE_BOOKMARK':
      return {
        ...state,
        bookmarks: state.bookmarks.filter(t => t !== action.payload),
      }

    case 'CLEAR_BOOKMARKS':
      return {
        ...state,
        bookmarks: [],
      }

    //
    // ─── DEFAULT ─────────────────────────────────────────────────────
    //

    default:
      return state
  }
}

/** Another scene: the palette closes and a drag ends. The stickers themselves stay on the board, by map. */
function closeStickers(drawing: StoreState['drawing']): StoreState['drawing'] {
  return { ...drawing, stickersPanelOpen: false, stickerDrag: createInitialStickerDragState() }
}

function sortSavedSetups(setups: SavedSetup[]): SavedSetup[] {
  return [...setups].sort((left, right) => right.updatedAt - left.updatedAt)
}

export default reducers
