import * as actions from './tools/actions'
import * as drafts from './drafts'
import * as edit from './edit'
import { useBoard } from './store'

// What tests need of the drawings: `await window.__dribble.board()`. Loaded only when asked for.

export { actions, drafts, edit, useBoard }
