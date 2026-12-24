import React from 'react'

import { ViewerPage } from '@pages/ViewerPage'
import { LoadNotice } from '@components/Misc/LoadNotice'
import {
  bootstrapSharedSetupFromHashAction,
  loadEmptySceneMapAction,
  loadSetupsAction,
  loadSettingsAction,
  startAtTickAction,
} from '@zus/actions'
import { getState } from '@zus/store'
import { openSessionLink, parseSessionHash, showSessionInAddress } from '@live/link'
import { useLive } from '@live/store'
import { loadUrlDemoAction, resolveUrlDemoAction } from '@utils/embed'
import { openPastedMatchLink } from '@utils/matchLink'

// Completely disable right clicks cause it's kinda annoying when interacting with UI elements,
// except in text fields, where the menu has paste and spellcheck
const blockContextMenu = (event: MouseEvent) => {
  const target = event.target as HTMLElement | null
  if (target?.closest?.('input, textarea, [contenteditable="true"]')) return
  event.preventDefault()
}

// Opening a session or setup link in a tab that already shows the viewer only changes the hash
const openHashLink = async () => {
  if (!(await openSessionLink())) await bootstrapSharedSetupFromHashAction()
  // In a session the address goes on naming it, or a reload would leave it
  const { sessionId } = useLive.getState()
  if (sessionId && !parseSessionHash(window.location.hash)) showSessionInAddress(sessionId)
}

class App extends React.Component {
  state = {
    isReady: false,
  }

  //
  // ─── LIFECYCLE ──────────────────────────────────────────────────────────────────
  //

  async componentDidMount() {
    window.addEventListener('contextmenu', blockContextMenu)
    window.addEventListener('paste', openPastedMatchLink)

    await loadSettingsAction()
    await loadSetupsAction()

    // A link into a live session: the session says what is on screen, whatever else the address names
    const session = await openSessionLink()
    const sharedSetup = session ? null : await bootstrapSharedSetupFromHashAction()

    // A demo may be requested by URL (?demo= / ?demoUrl=) — see @utils/embed. Resolving it
    // first means the empty scene boots straight into that demo's map, instead of
    // downloading the default map's model and discarding it seconds later.
    const urlDemo = session ? null : await resolveUrlDemoAction()

    await loadEmptySceneMapAction(
      session?.map ?? urlDemo?.map ?? sharedSetup?.map ?? getState().scene.map
    )

    this.setState({ isReady: true })
    window.addEventListener('hashchange', openHashLink)

    // Only once the viewer is mounted — the download progress overlay lives there.
    if (urlDemo) {
      const loaded = await loadUrlDemoAction(urlDemo)
      if (loaded?.tick) startAtTickAction(loaded.tick)
    }
  }

  componentWillUnmount() {
    window.removeEventListener('contextmenu', blockContextMenu)
    window.removeEventListener('paste', openPastedMatchLink)
    window.removeEventListener('hashchange', openHashLink)
  }

  //
  // ─── RENDER ─────────────────────────────────────────────────────────────────────
  //

  render() {
    return this.state.isReady ? <ViewerPage /> : <LoadNotice />
  }
}

export default App
