import { useInstance } from '@zus/store'
import type { Notice } from '@constants/types'

//
// ─── LOAD NOTICE ────────────────────────────────────────────────────────────────
//
// The one message box for a demo or map that does not load, in place of a blocking alert().
// <LoadNotice> shows it until the user closes it, picks the next thing to load or another
// message takes its place. Clear it at that pick, not later: a message that arrives while a
// demo loads is about something else, such as a second file that is no demo.
//
//   reportError(title, message, link?)   say what went wrong; log the error itself with console.error
//   showStatus(message)                  a wait without an overlay of its own; end it with clearNotice()
//   clearNotice()
//

export const reportError = (title: string, message: string, link?: Notice['link']) =>
  useInstance.getState().setNotice({ state: 'error', title, message, link })

export const showStatus = (message: string) =>
  useInstance.getState().setNotice({ state: 'status', message })

export const clearNotice = () => useInstance.getState().setNotice(undefined)
