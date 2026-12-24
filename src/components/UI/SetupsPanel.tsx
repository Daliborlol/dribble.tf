import { useEffect, useMemo, useState } from 'react'

import { TogglePanel, TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import { SetupsIcon, FaTrashIcon } from '@components/Misc/Icons'

import { getState, useStore } from '@zus/store'
import {
  applySetupAction,
  applySetupByIdAction,
  clearPendingSharedSetupAction,
  copySetupShareUrlAction,
  deleteSetupAction,
  loadSetupsAction,
  renameSetupAction,
  saveCurrentSetupAction,
  setSetupDraftNameAction,
  toggleUIPanelAction,
  updateSetupFromCurrentAction,
} from '@zus/actions'
import { focusMainCanvas } from '@utils/misc'
import { lossOf } from '@utils/setupLoss'
import { cn } from '@utils/styling'

const ALL_SETUP_MAPS = '__all_setup_maps__'

const countOf = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`

const Loss = ({ text }: { text: string }) => (
  <div className="mb-2 text-xs text-amber-200" role="status">
    {text}
  </div>
)

const Answers = ({ onLoad, onCancel }: { onLoad: () => void; onCancel: () => void }) => (
  <>
    <button
      className="rounded-md bg-red-500/60 px-2.5 py-1.5 font-medium transition-colors hover:bg-red-500/70"
      onClick={onLoad}
    >
      Load anyway
    </button>
    <button className="rounded-md bg-white/10 px-2.5 py-1.5 transition-colors hover:bg-white/15" onClick={onCancel}>
      Cancel
    </button>
  </>
)

export const SetupsPanel = () => {
  const isOpen = useStore(state => state.ui.activePanels.includes('Setups'))
  const draftName = useStore(state => state.setups.draftName)
  const setups = useStore(state => state.setups.items)
  // From a link that was opened in a session: it waits for an answer when the others lose something by it
  const linked = useStore(state => state.setups.pendingSharedSetup)
  const linkedLoss = linked ? lossOf(linked.map) : null
  const [editingSetupId, setEditingSetupId] = useState<string>()
  const [editingName, setEditingName] = useState('')
  const [selectedMap, setSelectedMap] = useState(ALL_SETUP_MAPS)
  // The setup whose link was copied without its drawings
  const [shortLinkId, setShortLinkId] = useState<string>()

  // Loading it takes something from the others in the session, which is asked first
  const [asking, setAsking] = useState<{ id: string; loss: string }>()

  const setupMapOptions = useMemo(() => {
    const setupCountsByMap = new Map<string, number>()

    setups.forEach(setup => {
      setupCountsByMap.set(setup.map, (setupCountsByMap.get(setup.map) ?? 0) + 1)
    })

    return Array.from(setupCountsByMap.entries()).sort(([leftMap], [rightMap]) =>
      leftMap.localeCompare(rightMap)
    )
  }, [setups])

  const filteredSetups = useMemo(() => {
    if (selectedMap === ALL_SETUP_MAPS) return setups
    return setups.filter(setup => setup.map === selectedMap)
  }, [selectedMap, setups])

  const setupCountLabel =
    selectedMap === ALL_SETUP_MAPS ? setups.length : `${filteredSetups.length}/${setups.length}`

  // Setups may have been saved in another tab since this one read them
  useEffect(() => {
    setAsking(undefined)
    if (!isOpen) {
      // Closed without an answer
      const { pendingSharedSetup } = getState().setups
      if (pendingSharedSetup && lossOf(pendingSharedSetup.map)) clearPendingSharedSetupAction()
      return
    }
    loadSetupsAction()
    document.addEventListener('visibilitychange', loadSetupsAction)
    return () => document.removeEventListener('visibilitychange', loadSetupsAction)
  }, [isOpen])

  useEffect(() => {
    if (!editingSetupId) return
    if (!setups.some(setup => setup.id === editingSetupId)) {
      setEditingSetupId(undefined)
      setEditingName('')
    }
  }, [editingSetupId, setups])

  useEffect(() => {
    if (selectedMap === ALL_SETUP_MAPS) return
    if (setupMapOptions.some(([map]) => map === selectedMap)) return

    setSelectedMap(ALL_SETUP_MAPS)
  }, [selectedMap, setupMapOptions])

  const toggleUIPanel = () => {
    toggleUIPanelAction('Settings', false)
    toggleUIPanelAction('About', false)
    toggleUIPanelAction('MatchKillfeed', false)
    toggleUIPanelAction('Bookmarks', false)
    toggleUIPanelAction('Session', false)
    toggleUIPanelAction('Setups')
  }

  const saveSetup = async () => {
    const setup = await saveCurrentSetupAction(draftName)
    if (!setup) return
    if (selectedMap !== ALL_SETUP_MAPS && selectedMap !== setup.map) {
      setSelectedMap(setup.map)
    }
    setSetupDraftNameAction('')
    focusMainCanvas()
  }

  const loadSetup = async (setupId: string) => {
    setAsking(undefined)
    const didApply = await applySetupByIdAction(setupId)
    if (!didApply) return
    focusMainCanvas()
  }

  const loadLinked = async () => {
    if (linked && (await applySetupAction(linked, { fromShared: true }))) focusMainCanvas()
  }

  const onClickLoad = (setup: { id: string; map: string }) => {
    const loss = lossOf(setup.map)
    if (loss) setAsking({ id: setup.id, loss })
    else loadSetup(setup.id)
  }

  const updateSetup = async (setupId: string) => {
    const setup = await updateSetupFromCurrentAction(setupId)
    if (!setup) return
    if (selectedMap !== ALL_SETUP_MAPS && selectedMap !== setup.map) {
      setSelectedMap(setup.map)
    }
  }

  const copySetupLink = async (setupId: string) => {
    const link = await copySetupShareUrlAction(setupId)
    setShortLinkId(link && !link.hasAllDrawings ? setupId : undefined)
  }

  const commitRename = async () => {
    if (!editingSetupId) return
    const nextName = await renameSetupAction(editingSetupId, editingName)
    if (!nextName) return
    setEditingSetupId(undefined)
    setEditingName('')
  }

  return (
    <div className="flex items-start">
      <TogglePanelButton label="Setups" active={isOpen} onClick={toggleUIPanel}>
        <SetupsIcon />
      </TogglePanelButton>

      <TogglePanel showCloseButton isOpen={isOpen} onClickClose={toggleUIPanel}>
        <div className="w-[min(400px,calc(100vw-2rem))] px-6 pb-6 pt-6">
          <div className="mb-4 mr-8 flex items-center justify-between">
            <div className="text-sm font-semibold">Setups ({setupCountLabel})</div>
          </div>

          <div className="mb-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={draftName}
                placeholder="defending mid with disadvantage"
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm outline-none transition-colors focus:border-white/30"
                onChange={event => setSetupDraftNameAction(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    saveSetup()
                  }
                }}
              />

              <button
                className={cn(
                  'shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  draftName.trim()
                    ? 'bg-white text-black hover:bg-white/90'
                    : 'cursor-not-allowed bg-white/10 text-white/40'
                )}
                disabled={!draftName.trim()}
                onClick={saveSetup}
              >
                Save
              </button>
            </div>
          </div>

          {setups.length > 0 && (
            <label className="-mt-1 mb-5 block">
              <select
                value={selectedMap}
                className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm outline-none transition-colors focus:border-white/30"
                onChange={event => {
                  setSelectedMap(event.target.value)
                  setEditingSetupId(undefined)
                  setEditingName('')
                }}
              >
                <option value={ALL_SETUP_MAPS}>All maps ({setups.length})</option>
                {setupMapOptions.map(([map, count]) => (
                  <option key={map} value={map}>
                    {map} ({count})
                  </option>
                ))}
              </select>
            </label>
          )}

          {linked && linkedLoss && (
            <div className="mb-3 rounded-xl border border-amber-200/40 bg-white/[0.03] p-3">
              <div className="font-medium">{linked.name}</div>
              <div className="mb-2 mt-1 text-xs text-white/45">{linked.map} · from a link</div>
              <Loss text={linkedLoss} />
              <div className="flex flex-wrap gap-2 text-xs">
                <Answers onLoad={loadLinked} onCancel={clearPendingSharedSetupAction} />
              </div>
            </div>
          )}

          <div className="max-h-[min(60vh,calc(100vh-20rem))] overflow-y-auto">
            {setups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 px-4 py-5 text-center text-xs text-white/40">
                No setups yet. Save the current map board to reuse or share it later.
              </div>
            ) : filteredSetups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 px-4 py-5 text-center text-xs text-white/40">
                No setups saved for {selectedMap}.
              </div>
            ) : (
              filteredSetups.map(setup => {
                const isEditing = editingSetupId === setup.id

                return (
                  <div
                    key={setup.id}
                    className="mb-2 rounded-xl border border-white/10 bg-white/[0.03] p-3"
                  >
                    {isEditing ? (
                      <div className="mb-3">
                        <input
                          autoFocus
                          type="text"
                          value={editingName}
                          className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm outline-none transition-colors focus:border-white/30"
                          onChange={event => setEditingName(event.target.value)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') {
                              commitRename()
                            }
                            if (event.key === 'Escape') {
                              setEditingSetupId(undefined)
                              setEditingName('')
                            }
                          }}
                        />
                      </div>
                    ) : (
                      <div className="mb-3">
                        <div className="font-medium">{setup.name}</div>
                        <div className="mt-1 text-xs text-white/45">
                          {setup.map} · {countOf(setup.stickers.length, 'sticker')}
                          {setup.drawings && ` · ${countOf(setup.drawings.length, 'drawing')}`}
                        </div>
                        {shortLinkId === setup.id && (
                          <div className="mt-1 text-xs text-amber-200" role="status">
                            Link copied without the drawings: with them it would be too long.
                          </div>
                        )}
                      </div>
                    )}

                    {asking?.id === setup.id && <Loss text={asking.loss} />}

                    <div className="flex flex-wrap gap-2 text-xs">
                      {asking?.id === setup.id ? (
                        <Answers onLoad={() => loadSetup(setup.id)} onCancel={() => setAsking(undefined)} />
                      ) : isEditing ? (
                        <>
                          <button
                            className="rounded-md bg-white px-2.5 py-1.5 font-medium text-black transition-colors hover:bg-white/90"
                            onClick={commitRename}
                          >
                            Save name
                          </button>
                          <button
                            className="rounded-md bg-white/10 px-2.5 py-1.5 transition-colors hover:bg-white/15"
                            onClick={() => {
                              setEditingSetupId(undefined)
                              setEditingName('')
                            }}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="rounded-md bg-white px-2.5 py-1.5 font-medium text-black transition-colors hover:bg-white/90"
                            onClick={() => onClickLoad(setup)}
                          >
                            Load
                          </button>
                          <button
                            className="rounded-md bg-white/10 px-2.5 py-1.5 transition-colors hover:bg-white/15"
                            onClick={() => updateSetup(setup.id)}
                          >
                            Update
                          </button>
                          <button
                            className="rounded-md bg-white/10 px-2.5 py-1.5 transition-colors hover:bg-white/15"
                            onClick={() => copySetupLink(setup.id)}
                          >
                            Copy link
                          </button>
                          <button
                            className="rounded-md bg-white/10 px-2.5 py-1.5 transition-colors hover:bg-white/15"
                            onClick={() => {
                              setEditingSetupId(setup.id)
                              setEditingName(setup.name)
                            }}
                          >
                            Rename
                          </button>
                          <button
                            className="rounded-md bg-red-500/15 px-2.5 py-1.5 text-red-200 transition-colors hover:bg-red-500/25"
                            onClick={() => deleteSetupAction(setup.id)}
                            aria-label={`Delete setup ${setup.name}`}
                          >
                            <span className="flex items-center gap-1.5">
                              <FaTrashIcon className="h-3 w-3" />
                              Delete
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </TogglePanel>
    </div>
  )
}
