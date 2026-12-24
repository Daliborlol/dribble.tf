// A whole session with real browsers: node scripts/live/drive.mjs scripts/live/session.mjs
// (DRIBBLE_DEMOS has to have 1434434.dem and 1426663.dem, both pl_vigil_rc10.)
import fs from 'node:fs'

const SMALL = [900, 560]

/** Runs `fn({ live, board }, arg)` in the page, with what src/live/debug.ts and src/board/debug.ts export. */
const run = (page, fn, arg) =>
  page.evaluate(
    async ([source, arg]) => {
      const [live, board] = await Promise.all([window.__dribble.live(), window.__dribble.board()])
      return await new Function('tools', 'arg', `return (${source})(tools, arg)`)({ live, board }, arg)
    },
    [fn.toString(), arg]
  )

const viewer = page => page.evaluate(() => window.__dribble.getState())
const session = page =>
  run(page, ({ live }) => {
    const { toasts, ...state } = live.useLive.getState()
    return { ...state, toasts: toasts.map(({ text }) => text) }
  })
const ids = page => run(page, ({ board }) => [...board.useBoard.getState().elements.keys()].sort())
const setPlaying = (page, playing) => page.evaluate(playing => window.__dribble.setPlaying(playing), playing)
const goTo = (page, tick) => page.evaluate(tick => window.__dribble.goToTick(tick), tick)

/** A short stroke next to where the camera looks, as the pen would make it. */
const draw = (page, id, changes = {}) =>
  run(
    page,
    async ({ board }, { id, changes }) => {
      const { edit } = board
      const map = (window.__dribble.getState().scene.map ?? '').toLowerCase()
      return edit.putElement({
        id,
        by: edit.ownAuthor(),
        map,
        color: '#f8a300',
        kind: 'stroke',
        shape: 'pen',
        width: 1,
        points: [0, 0, 0, 50, 0, 0, 100, 20, 0],
        ...changes,
      })
    },
    { id, changes }
  )

const paste = (page, text) =>
  page.evaluate(text => {
    const data = new DataTransfer()
    data.setData('text', text)
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  }, text)

export default async ({ open, ready, until, check, sleep, log, shot, demoPath, demoUrl, server, errors }) => {
  const same = async (what, ...pages) => {
    await until(async () => {
      const boards = await Promise.all(pages.map(ids))
      return boards.every(board => JSON.stringify(board) === JSON.stringify(boards[0]))
    }, what)
    check(true, `${what}: ${(await ids(pages[0])).join(' ') || 'an empty board'}`)
  }
  const join = async (name, id, options = {}) => {
    const page = await open({ name, session: id, size: SMALL, ...options })
    const field = page.getByRole('dialog').getByRole('textbox')
    await field.fill(name)
    await field.press('Enter')
    await until(async () => (await session(page)).status === 'online', `${name} is in`)
    return page
  }
  const inSync = async (what, ...pages) => {
    await until(async () => {
      const states = await Promise.all(pages.map(viewer))
      const ticks = states.map(({ playback }) => playback.tick)
      return (
        states.every(({ playback }) => playback.playing === states[0].playback.playing) &&
        Math.max(...ticks) - Math.min(...ticks) < 25
      )
    }, what)
    check(true, what)
  }

  // ─── A file from the host's disk ───
  const host = await open({ name: 'host', size: SMALL })
  await host.locator('input[type=file]').first().setInputFiles(demoPath('1434434'))
  await ready(host)
  await setPlaying(host, false)
  await goTo(host, 4000)
  await draw(host, 'before')
  await run(host, ({ live }) => live.session.startSession({ name: 'Hosty', color: '#f8a300' }))
  await until(async () => (await session(host)).status === 'online', 'the session starts')
  const { sessionId } = await session(host)
  check(await run(host, ({ live }) => live.session.copySessionLink()), 'the link can be copied')
  const link = await host.evaluate(() => navigator.clipboard.readText())
  check(link === `${server.url}/#session=${sessionId}`, `the link is short: ${link}`)

  const anna = await join('Anna', sessionId)
  await ready(anna)
  await inSync('Anna has the host’s file and is where the host is', host, anna)
  check((await viewer(anna)).playback.tick === 4000, 'at tick 4000 exactly')
  await same('what the host drew before came along', host, anna)
  check(!(await anna.url()).includes('demoUrl'), 'her address names only the session')

  // ─── Drawing together ───
  await draw(anna, 'a1')
  await draw(host, 'h1')
  await same('both drawings are on both boards', host, anna)
  await run(anna, ({ board }) => board.edit.removeElements(['h1']))
  await sleep(300)
  await same('Anna cannot erase the host’s', host, anna)
  check((await ids(anna)).includes('h1'), 'h1 is still there')
  await run(host, ({ board }) => board.edit.undoBoard())
  await same('undo takes back one’s own', host, anna)
  check((await ids(anna)).includes('a1') && !(await ids(anna)).includes('h1'), 'and nobody else’s')

  // ─── A third person, late ───
  await setPlaying(host, true)
  const ben = await join('Ben', sessionId)
  await ready(ben)
  await inSync('Ben comes in while it plays', host, anna, ben)
  await same('and has the whole board', host, anna, ben)
  check((await session(host)).people.length === 3, 'three people')
  await shot(host, 'three-people')

  // ─── Rights ───
  await run(host, ({ live }) => live.session.lockDrawing(true))
  await until(() => run(anna, ({ board }) => !!board.useBoard.getState().blocked), 'the lock arrives')
  await draw(anna, 'locked')
  await sleep(300)
  check(
    !(await ids(host)).includes('locked') && !(await ids(anna)).includes('locked'),
    'nobody draws while it is locked'
  )
  const boardOf = page =>
    run(page, ({ board }) => {
      const { canUndo } = board.useBoard.getState()
      board.edit.undoBoard()
      return { canUndo, count: board.useBoard.getState().elements.size }
    })
  const locked = await boardOf(anna)
  check(!locked.canUndo, 'nor undoes')
  await run(host, ({ live }) => live.session.lockDrawing(false))
  await until(() => run(anna, ({ board }) => !board.useBoard.getState().blocked), 'the lock is gone')
  check((await boardOf(anna)).canUndo, 'and Anna’s last step was kept for afterwards')
  await run(anna, ({ board }) => board.edit.redoBoard())

  // ─── Handing over ───
  const annaId = (await session(anna)).selfId
  const hostId = (await session(host)).selfId
  await run(host, ({ live }, id) => live.session.handOver(id), annaId)
  await until(async () => (await session(anna)).room.driverId === annaId, 'Anna drives')
  await goTo(anna, 9000)
  await setPlaying(anna, false)
  await until(
    async () => (await viewer(ben)).playback.tick === (await viewer(anna)).playback.tick,
    'Ben is where Anna is'
  )
  await until(
    async () => (await viewer(host)).playback.tick === (await viewer(anna)).playback.tick,
    'and so is the host'
  )
  await goTo(host, 100)
  await sleep(400)
  check((await viewer(anna)).playback.tick >= 9000 && !(await session(host)).isSynced, 'the host only moved alone')
  await run(host, ({ live }) => live.playback.syncAgain())
  await run(host, ({ live }, id) => live.session.handOver(id), hostId)
  await until(async () => (await session(host)).room.driverId === hostId, 'the host takes it back')

  // ─── Everyone here ───
  await goTo(anna, 200)
  await until(async () => !(await session(anna)).isSynced, 'Anna is somewhere else in the demo')
  await run(host, ({ live }) => live.session.gatherEveryone())
  await until(async () => !!(await session(ben)).gather, 'Ben is asked')
  await run(ben, ({ live }) => live.session.answerGather(false))
  await until(async () => (await session(anna)).followingId === hostId, 'Anna follows after the countdown')
  await inSync('and is at the moment that the host shows', host, anna)
  check(!(await session(ben)).followingId, 'Ben said no')
  await run(anna, ({ live }) => live.follow.stopFollowing())

  // ─── A connection that breaks ───
  await anna.context().setOffline(true)
  await run(anna, ({ live }) => {
    // Offline mode leaves an open socket alone
    window.dispatchEvent(new Event('offline'))
    return live.useLive.getState().status
  })
  await server.stop('SIGKILL')
  await until(async () => (await session(host)).status === 'reconnecting', 'the server is gone')
  await anna.context().setOffline(false)
  await draw(anna, 'offline')
  await draw(host, 'alone')
  await sleep(1200)
  await server.start()
  await until(
    async () => (await Promise.all([host, anna, ben].map(session))).every(({ status }) => status === 'online'),
    'everyone is back',
    40_000
  )
  await same('what was drawn meanwhile is on all boards', host, anna, ben)
  check((await ids(ben)).includes('offline') && (await ids(ben)).includes('alone'), 'both of them')
  check(
    (await session(host)).selfId === hostId && (await session(host)).room.hostId === hostId,
    'the host is still the host'
  )
  await setPlaying(host, true)
  await inSync('the playback is shared again', host, anna, ben)
  const allReady = async () => (await session(host)).people.every(({ load }) => load.state === 'ready')
  await until(allReady, 'nobody is shown as loading')

  // ─── More than fits into one message ───
  const LARGE = 60
  await run(
    anna,
    ({ board }, count) => {
      const { edit } = board
      const map = window.__dribble.getState().scene.map.toLowerCase()
      const points = Array.from({ length: 900 }, (_, i) => [1000.5 + i, 2000.5 + i, 300.5]).flat()
      const base = { by: edit.ownAuthor(), map, color: '#40db14', kind: 'stroke', shape: 'pen', width: 1 }
      const strokes = Array.from({ length: count }, (_, i) => ({ ...base, id: `large${i}`, points }))
      edit.replaceElements([], strokes)
      edit.clearOwn()
      edit.undoBoard()
    },
    LARGE
  )
  await until(
    async () => (await ids(host)).filter(id => id.startsWith('large')).length === LARGE,
    'a large undo arrives'
  )
  check((await session(anna)).status === 'online', 'and Anna is still there')
  await run(anna, ({ board }) => board.edit.undoBoard())
  await same('undone once more it is gone', host, anna, ben)
  check(!(await ids(host)).some(id => id.startsWith('large')), 'from all boards')

  // ─── A reload ───
  await anna.reload()
  await until(async () => (await session(anna)).status === 'online', 'Anna is back without a question', 20_000)
  check((await session(anna)).selfId === annaId, 'as herself')
  await ready(anna)
  await inSync('and in sync', host, anna)
  await run(anna, ({ board }) => board.edit.removeElements(['a1']))
  await same('she can still erase her own', host, anna, ben)

  // ─── Another demo, then a map ───
  await host.locator('input[type=file]').first().setInputFiles(demoPath('1426663'))
  await until(async () => (await session(ben)).source?.name === '1426663.dem', 'the next demo is announced', 60_000)
  await until(
    async () => (await session(host)).people.every(({ load }) => load.state === 'ready'),
    'everyone has it',
    90_000
  )
  await inSync('and it waits at the start', host, anna, ben)
  check(!(await viewer(ben)).playback.playing, 'paused until the host plays')
  await same('the board of the map is still there', host, anna, ben)
  await ben.locator('input[type=file]').first().setInputFiles(demoPath('1434434'))
  await sleep(800)
  check(
    (await session(ben)).source.name === '1426663.dem' &&
      (await viewer(ben)).demo.ticks === (await viewer(host)).demo.ticks,
    'Ben cannot open another one'
  )

  // ─── A link to this viewer ───
  await paste(host, `${server.url}/?demoUrl=${encodeURIComponent(demoUrl('1434434'))}&tick=5000`)
  await until(
    async () => (await viewer(ben)).playback.tick === 5000,
    'a pasted link with a moment opens for all',
    90_000
  )
  check((await session(host)).status === 'online', 'and the host is still in the session')
  await until(allReady, 'everyone has that one too', 60_000)

  // ─── A demo picked by someone who loses the playback meanwhile ───
  await run(host, ({ live }, id) => live.session.handOver(id), annaId)
  await until(async () => (await session(anna)).room.driverId === annaId, 'Anna drives again')
  await anna.locator('input[type=file]').first().setInputFiles(demoPath('1426663'))
  await run(host, ({ live }, id) => live.session.handOver(id), hostId)
  await until(async () => (await session(host)).room.driverId === hostId, 'and loses it while her demo loads')
  const hasSame = async () => (await viewer(anna)).demo?.ticks === (await viewer(host)).demo?.ticks
  const isTold = async () => (await session(anna)).toasts.some(text => text.includes('yours was closed'))
  await until(isTold, 'her demo comes too late, and she is told', 60_000)
  await until(async () => (await hasSame()) && (await allReady()), 'she is back on the one of the session', 60_000)
  await inSync('and in step with the host', host, anna)

  // ─── A link to a setup ───
  await host.getByRole('button', { name: 'Setups' }).click()
  await host.getByPlaceholder(/defending/).fill('Hold')
  await host.getByRole('button', { name: 'Save', exact: true }).click()
  await host.getByRole('button', { name: 'Copy link' }).click()
  await until(() => host.evaluate(async () => (await navigator.clipboard.readText()).includes('#s=')), 'a setup link')
  const setupLink = await host.evaluate(() => navigator.clipboard.readText())
  await host.getByRole('button', { name: 'Setups' }).click()
  await paste(host, setupLink)
  const loadAnyway = host.getByRole('button', { name: 'Load anyway' })
  await loadAnyway.waitFor()
  check(!!(await viewer(ben)).demo && (await ids(ben)).includes('alone'), 'a setup link asks before it closes the demo')
  check(host.url().endsWith(`#session=${sessionId}`), 'and the address still names the session')
  await loadAnyway.click()
  await until(
    async () => (await session(ben)).source?.kind === 'map' && !(await viewer(ben)).demo,
    'then it opens for all'
  )
  await until(allReady, 'and nobody waits for anything')
  check(host.url().endsWith(`#session=${sessionId}`), 'and a reload would still lead back in')

  // ─── A demo picked while the connection is down ───
  // The server writes a change 1.5 s later at the latest, and killed before that it comes back with the demo before
  await sleep(2500)
  // Only the host's connection, because the page still needs the server for its files
  await host.evaluate(() => {
    const { WebSocket } = window
    window.WebSocket = class extends WebSocket {
      constructor() {
        super('ws://127.0.0.1:65533')
      }
    }
    window.connectAgain = () => (window.WebSocket = WebSocket)
  })
  await server.stop('SIGKILL')
  await server.start()
  await until(async () => (await session(ben)).status === 'online', 'the others are back')
  check((await session(host)).status === 'reconnecting', 'the host is not')
  const ticksBefore = (await viewer(host)).demo?.ticks
  const input = host.locator('input[type=file]').first()
  await input.evaluate(element => (element.value = '')) // the same file as last time would be no change
  await input.setInputFiles(demoPath('1426663'))
  await until(async () => (await viewer(host)).demo?.ticks !== ticksBefore, 'the host has the other demo', 60_000)
  await sleep(500)
  check((await session(ben)).source?.name !== '1426663.dem', 'which nobody has heard of')
  await host.evaluate(() => window.connectAgain())
  await until(async () => (await session(host)).status === 'online', 'the host is back', 40_000)
  await until(async () => (await session(ben)).source?.name === '1426663.dem', 'the others hear of it', 40_000)
  await until(allReady, 'and get it', 60_000)
  await inSync('everyone is on the same demo', host, anna, ben)

  // ─── Out ───
  await run(host, ({ live }, id) => live.session.kickPerson(id), (await session(ben)).selfId)
  await until(async () => (await session(ben)).ended === 'kicked', 'Ben is out')
  check(!ben.url().includes('session'), 'and so is his address')
  await run(host, ({ live }) => live.session.closeDoor(true))
  await run(anna, ({ live }) => live.session.leaveSession())
  check(
    (await session(anna)).status === 'off' && (await ids(anna)).length === 0,
    'Anna leaves with an empty board of her own'
  )
  check(!!(await viewer(anna)).demo, 'and the demo stays open')
  const left = (await session(anna)).leftSessionId
  check(left === sessionId, 'the way back is kept')
  await run(anna, ({ live }, id) => live.session.openInvitation(id), left)
  await until(async () => (await session(anna)).status === 'online', 'Anna goes back, through the closed door')
  await same('to the same board', host, anna)
  const late = await open({ name: 'Late', session: sessionId, size: SMALL })
  await until(async () => (await session(late)).ended === 'closed', 'someone new hears that the door is closed')
  check(true, 'nobody new gets in')

  const stored = fs.readdirSync(server.dataDir)
  check(stored.length === 1, `one session on the disk: ${stored}`)
  for (const [name, list] of Object.entries(errors)) {
    const real = list.filter(
      text =>
        !/WebSocket connection|ERR_CONNECTION_REFUSED|ERR_INTERNET_DISCONNECTED|502|the demo file did not/.test(text)
    )
    check(real.length === 0, `no errors in ${name}'s browser${real.length ? `: ${real[0].slice(0, 200)}` : ''}`)
  }
}
