// What stays on screen when something fails, and small things around it, with real browsers:
//   node scripts/live/drive.mjs scripts/live/boards.mjs
// (DRIBBLE_DEMOS has to have 1434434.dem and 1426663.dem, both pl_vigil_rc10; the third demo is the sample.)
import fs from 'node:fs'
import path from 'node:path'

const SMALL = [900, 560]
/** The map of a page without a demo, and the one of both demos. */
const START_MAP = 'cp_snakewater'
const DEMO_MAP = 'pl_vigil_rc10'

/** Runs `fn(tools, arg)` in the page, with the drawings, the session, the bridge and the stores. */
const run = (page, fn, arg) =>
  page.evaluate(
    async ([source, arg]) => {
      const [live, board] = await Promise.all([window.__dribble.live(), window.__dribble.board()])
      const tools = { live, ...board, bridge: window.__dribble, ...window.__dribble.stores }
      return await new Function('tools', 'arg', `return (${source})(tools, arg)`)(tools, arg)
    },
    [fn.toString(), arg]
  )

const look = page =>
  run(page, ({ useBoard, useInstance, live, bridge }) => {
    const { scene, demo, playback, parser } = bridge.getState()
    const { elements, canUndo, canRedo } = useBoard.getState()
    const { source, status, followingId, selfId } = live.useLive.getState()
    return {
      ...{ map: scene.map, hasDemo: !!demo, ticks: demo?.ticks, playing: playback.playing, parser: parser?.status },
      ...{ ids: [...elements.keys()].sort(), canUndo, canRedo, source, status, followingId, selfId },
      notice: useInstance.getState().notice?.title,
    }
  })

const draw = (page, id) =>
  run(
    page,
    ({ edit, bridge }, id) => {
      const map = bridge.getState().scene.map.toLowerCase()
      const points = [0, 0, 0, 50, 0, 0, 100, 20, 0]
      const stroke = { kind: 'stroke', shape: 'pen', width: 1, color: '#f8a300', points }
      return edit.putElement({ id, by: edit.ownAuthor(), map, ...stroke })
    },
    id
  )

/** Where the RTS camera looks from: heading, distance and orbit point. */
const orbit = page =>
  run(page, ({ useInstance }) => {
    const { theta, phi, radius, target } = useInstance.getState().threeScene.controls.orbit
    return { theta, phi, radius, target: target.toArray() }
  })
const isSameOrbit = (a, b, slack = 1) =>
  Math.abs(a.theta - b.theta) < 0.002 &&
  Math.abs(a.phi - b.phi) < 0.002 &&
  Math.abs(a.radius - b.radius) < slack &&
  a.target.every((value, axis) => Math.abs(value - b.target[axis]) < slack)

/** A place on the screen with a storey under the surface in view. */
const roofIn = page =>
  run(page, ({ bridge }) => {
    for (let y = 150; y < 400; y += 25) {
      for (let x = 250; x < 650; x += 25) {
        const isFree = document.elementFromPoint(x, y)?.tagName === 'CANVAS'
        if (isFree && bridge.hl.probe('board.pick', x, y).storeyBelow) return [x, y]
      }
    }
    throw new Error('no roof in view')
  })

/** Writes down where the camera is in every frame from now on: window.cameraPath. */
const recordCamera = page =>
  run(page, ({ useInstance }) => {
    const { controls } = useInstance.getState().threeScene
    window.cameraPath = []
    const note = () => {
      window.cameraPath.push(controls.object.position.toArray())
      if (window.cameraPath.length < 600) requestAnimationFrame(note)
    }
    note()
  })
const distanceToPath = (at, way) => {
  let nearest = Infinity
  for (let i = 1; i < way.length; i++) {
    const [a, b] = [way[i - 1], way[i]]
    const along = b.map((value, axis) => value - a[axis])
    const length = along.reduce((sum, value) => sum + value * value, 0)
    const share = length && along.reduce((sum, value, axis) => sum + value * (at[axis] - a[axis]), 0) / length
    const t = Math.min(1, Math.max(0, share))
    nearest = Math.min(nearest, Math.hypot(...a.map((value, axis) => value + along[axis] * t - at[axis])))
  }
  return nearest
}

const pasteDemo = (page, url) =>
  page.evaluate(url => {
    const data = new DataTransfer()
    data.setData('text', `${window.location.origin}/?demoUrl=${encodeURIComponent(url)}`)
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  }, url)

const loseContext = page =>
  page.evaluate(() => {
    const canvas = document.querySelector('#main-canvas canvas')
    window.lostContext ??= canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
    window.lostContext.loseContext()
  })
const restoreContext = page => page.evaluate(() => window.lostContext.restoreContext())
const frames = (page, count) => page.evaluate(count => window.__dribble.frames(count), count)

export default async ({ open, ready, until, check, sleep, shot, demoPath, demoUrl, outDir, errors }) => {
  // A demo by its header, which names the map, and nothing that can be read after it
  const broken = path.join(outDir, 'broken.dem')
  fs.writeFileSync(
    broken,
    Buffer.concat([fs.readFileSync(demoPath('1434434')).subarray(0, 1072), Buffer.alloc(200_000, 0xff)])
  )
  const drop = async (page, file) => {
    const input = page.locator('input[type=file]').first()
    await input.evaluate(element => (element.value = '')) // the same file as last time would be no change
    await input.setInputFiles(file)
  }
  const failed = page => until(async () => (await look(page)).notice === "Couldn't load this demo", 'the notice', 90_000)

  // ─── Alone: the board comes back with its undo ───
  const solo = await open({ name: 'solo', size: SMALL })
  await until(async () => (await look(solo)).map === START_MAP, 'the first map')
  await draw(solo, 'one')
  await draw(solo, 'two')
  await run(solo, ({ edit }) => edit.undoBoard())
  await drop(solo, broken)
  await failed(solo)
  const back = await until(async () => {
    const now = await look(solo)
    return now.map === START_MAP && now
  }, 'the map from before')
  check(back.ids.join() === 'one' && back.canUndo && back.canRedo, 'a broken demo leaves the board and its undo')

  // The second file replaces the first while that one shows its own map
  await drop(solo, demoPath('1426663'))
  await until(async () => (await look(solo)).map === DEMO_MAP, 'the map of the demo comes first', 30_000)
  await drop(solo, broken)
  await failed(solo)
  await until(async () => (await look(solo)).map === START_MAP, 'the map from before the first of them')
  await run(solo, ({ edit }) => edit.redoBoard())
  check((await look(solo)).ids.join() === 'one,two', 'redo still knows the stroke from before')
  await run(solo, ({ edit }) => edit.undoBoard())
  await run(solo, ({ edit }) => edit.undoBoard())
  check((await look(solo)).ids.length === 0, 'and undo the others')

  // ─── The graphics context goes twice while the tools are out ───
  await drop(solo, demoPath('1434434'))
  await ready(solo)
  await solo.evaluate(() => window.__dribble.setPlaying(false))
  await run(solo, ({ actions }) => actions.selectTool('pen'))
  await until(() => solo.evaluate(() => window.__dribble.hl.probe('board.tools').ready), 'the tools', 40_000)
  const problems = errors.solo.length
  for (const wait of [0, 40, 250]) {
    await loseContext(solo)
    await sleep(50)
    await restoreContext(solo)
    await sleep(wait)
  }
  await sleep(1500)
  await frames(solo, 30)
  const [x, y] = await roofIn(solo)
  await solo.mouse.move(x, y)
  await frames(solo, 3)
  await solo.keyboard.press('j')
  await until(() => run(solo, ({ useBoard }) => !!useBoard.getState().cut), 'the cut')
  await solo.mouse.down()
  await solo.mouse.move(x + 60, y + 10, { steps: 6 })
  await solo.mouse.up()
  await until(async () => (await look(solo)).ids.length === 1, 'the pen still draws')
  await sleep(1500)
  await frames(solo, 10)
  await shot(solo, 'after-context-losses')
  const drawn = await run(solo, ({ useInstance }) => {
    let root = useInstance.getState().threeScene.__r3f.root.getState()
    while (root.previousRoot) root = root.previousRoot.getState()
    return { calls: root.gl.info.render.frame, isLost: root.gl.getContext().isContextLost() }
  })
  await frames(solo, 10)
  const later = await run(solo, ({ useInstance }) => {
    let root = useInstance.getState().threeScene.__r3f.root.getState()
    while (root.previousRoot) root = root.previousRoot.getState()
    return root.gl.info.render.frame
  })
  check(!drawn.isLost && later > drawn.calls, 'the picture goes on after three lost contexts')
  // three itself throws this when it uses a new shader before the page hears that the context has gone
  const isThree = text => text.includes("reading 'trim'")
  const thrown = errors.solo.slice(problems).filter(text => text.startsWith('page error') && !isThree(text))
  check(thrown.length === 0, `and nothing was thrown meanwhile ${thrown[0] ?? ''}`)
  await solo.context().close()

  // ─── In a session: the map of the session stays ───
  const host = await open({ name: 'host', size: SMALL })
  await run(host, ({ live }) => live.session.startSession({ name: 'Hosty', color: '#f8a300' }))
  await until(async () => (await look(host)).status === 'online', 'the session starts on a map')
  const sessionId = await run(host, ({ live }) => live.useLive.getState().sessionId)
  const guest = await open({ name: 'guest', session: sessionId, size: SMALL })
  const field = guest.getByRole('dialog').getByRole('textbox')
  await field.fill('Anna')
  await field.press('Enter')
  await until(async () => (await look(guest)).status === 'online', 'Anna is in')
  check((await look(guest)).map === START_MAP, 'on the map of the host')

  // Her browser does not get the demo
  const url = demoUrl('1434434')
  await guest.route(url, route => route.abort())
  await pasteDemo(host, url)
  await ready(host)
  await failed(guest)
  await sleep(500)
  const without = await look(guest)
  check(without.map === DEMO_MAP && !without.hasDemo, 'without the demo she stays on the map of the session')
  await draw(host, 'plan')
  await until(async () => (await look(guest)).ids.includes('plan'), 'where she sees what the host draws')
  check(true, 'and sees what is drawn there')

  // A file that fails afterwards has nothing older to bring back
  await run(guest, ({ live }) => live.session.leaveSession())
  await until(async () => (await look(guest)).status === 'off', 'she leaves')
  await drop(guest, broken)
  await until(async () => (await look(guest)).parser === 'loading', 'her own file').catch(() => {})
  await failed(guest)
  await sleep(300)
  check((await look(guest)).map === DEMO_MAP, 'and a broken file of her own changes nothing')

  // ─── Following: a click that slips is no turn, a drag takes over from the watched view ───
  await guest.unroute(url)
  await run(guest, ({ live }, id) => live.session.openInvitation(id), sessionId)
  await until(async () => (await look(guest)).status === 'online', 'she comes back')
  await ready(guest)
  const hostId = (await look(host)).selfId
  await run(guest, ({ live }, id) => live.follow.followPerson(id), hostId)
  // Close to the ground, where the start of a turn moves the orbit point
  await host.mouse.move(450, 280)
  for (let i = 0; i < 8; i++) {
    await host.mouse.wheel(0, -240)
    await sleep(120)
  }
  await sleep(1500)
  const watched = await orbit(host)
  await until(async () => isSameOrbit(await orbit(guest), watched, 3), 'the guest sees what the host sees')
  await guest.mouse.move(450, 240)
  await guest.mouse.down()
  await guest.mouse.move(452, 241)
  await guest.mouse.up()
  await sleep(300)
  const isStillThere = (await look(guest)).followingId === hostId && isSameOrbit(await orbit(guest), watched, 3)
  check(isStillThere, 'a click that slips a little does not leave the host')
  await guest.mouse.down()
  await guest.mouse.move(552, 241, { steps: 10 })
  await sleep(800)
  await guest.mouse.up()
  const own = await orbit(guest)
  check(!(await look(guest)).followingId, 'a drag does')
  const turned = watched.theta - own.theta
  const expected = (100 * 0.6 * 2 * Math.PI) / SMALL[1]
  check(Math.abs(turned - expected) < 0.02, `and turns the view by all of its 100 pixels (${turned.toFixed(3)})`)
  check(isSameOrbit(await orbit(host), watched), 'the host saw nothing of it')

  // ─── Following someone who starts to turn right above a floor ───
  // Their orbit point is far under it, and comes to the floor with the first pixels of the turn
  await run(guest, ({ live }, id) => live.follow.followPerson(id), hostId)
  await run(host, ({ bridge, useInstance, useStore }) => {
    const { hit } = bridge.hl.probe('board.pick', 450, 280)
    const { min } = useStore.getState().scene.bounds
    const { controls } = useInstance.getState().threeScene
    const floor = controls.target.clone().set(hit.point[0] - min.x, hit.point[1] - min.y, hit.point[2] - min.z)
    const back = floor.clone().set(0.5, 0, Math.sqrt(0.75))
    controls.setLookAt(
      floor.clone().addScaledVector(back, 44),
      floor.clone().addScaledVector(back, -268)
    )
  })
  await sleep(1500)
  await Promise.all([host, guest].map(recordCamera))
  await host.mouse.move(450, 300)
  await host.mouse.down()
  await host.mouse.move(480, 300, { steps: 8 })
  await sleep(1200)
  await host.mouse.up()
  const [led, followed] = await Promise.all([host, guest].map(page => page.evaluate(() => window.cameraPath)))
  const strayed = Math.max(...followed.map(at => distanceToPath(at, led)))
  const moved = Math.max(...led.map(at => distanceToPath(at, [led[0], led[0]])))
  check(moved > 30, `the host backs off as the turn begins (${moved.toFixed(0)} units)`)
  check(strayed < 6, `and the guest's camera stays on the same way (${strayed.toFixed(1)} units off)`)

  // ─── The keyboard after a click on the toolbar ───
  await host.evaluate(() => window.__dribble.setPlaying(false))
  await host.getByRole('button', { name: /session|together/i }).first().click()
  await sleep(300)
  await host.keyboard.press('Space')
  await until(async () => (await look(host)).playing, 'Space plays with the session panel open')
  const isPanelOpen = await run(host, ({ useStore }) => useStore.getState().ui.activePanels.length > 0)
  check(isPanelOpen, 'and the panel stays open')
  await shot(host, 'session-panel')
  await shot(guest, 'guest')

  // ─── From one demo to one of another map, which the guest does not get ───
  const otherUrl = demoUrl('i52_snakewater_gc')
  await guest.route(otherUrl, route => route.abort())
  check((await look(guest)).hasDemo, 'the guest has the first demo')
  await pasteDemo(host, otherUrl)
  const other = await until(async () => {
    const now = await look(host)
    return now.map !== DEMO_MAP && now.hasDemo && now
  }, 'the host opens another demo', 60_000)
  await failed(guest)
  await sleep(500)
  const waiting = await look(guest)
  check(waiting.map === other.map && !waiting.hasDemo, `without it the guest is on its map too (${waiting.map})`)

  for (const [name, list] of Object.entries(errors)) {
    const real = list.filter(text => !/could not be read|parse demo|failed to download|Couldn't|WebGL|context|parser|RuntimeError|Network Error|reading 'trim'/i.test(text))
    check(real.length === 0, `no errors in ${name}'s browser${real.length ? `: ${real[0].slice(0, 300)}` : ''}`)
  }
}
