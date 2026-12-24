import { transport } from '@zus/transport'

import * as follow from './follow'
import * as playback from './playback'
import { poses } from './presence'
import * as session from './session'
import { useLive } from './store'

// What tests need of a session: `await window.__dribble.live()`. Loaded only when asked for.

export { follow, playback, poses, session, transport, useLive }
export const liveDebug = { useLive, session, follow, playback, poses }
