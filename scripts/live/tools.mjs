// The drawing tools with real mice, keys, fingers and a pen: node scripts/live/drive.mjs scripts/live/tools.mjs
// (DRIBBLE_DEMOS has to have 1434434.dem.) What strokes become on the map is tested in stroke.test.ts.

const TICK = 9000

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

const frames = (page, count = 3) => page.evaluate(count => window.__dribble.frames(count), count)

const look = page =>
  run(page, ({ useBoard, drafts, bridge, useInstance }) => {
    const { isOpen, selectedId, cut, elements } = useBoard.getState()
    const { playback, scene } = bridge.getState()
    const { boostWithShift, pointerTool } = useInstance.getState().threeScene.controls ?? {}
    const { press, isWaiting, isWriting } = bridge.hl.probe('board.tools')
    return {
      ...{ isOpen, selectedId, cut, press, isWaiting, isWriting, boostWithShift, pointerTool },
      ...{ playing: playback.playing, tick: playback.tick, mode: scene.controlsMode },
      elements: [...elements.values()],
      drafts: drafts.drafts.size,
      pings: drafts.pings.length,
    }
  })

/** Where the camera that draws the picture stands, and 1000 units in front of it. */
const view = page =>
  run(page, ({ useInstance }) => {
    let root = useInstance.getState().threeScene.__r3f.root.getState()
    while (root.previousRoot) root = root.previousRoot.getState()
    const { elements } = root.camera.matrixWorld
    const at = elements.slice(12, 15)
    return [...at, ...at.map((value, axis) => value - elements[8 + axis] * 1000)]
  })
/** A camera that comes to rest creeps for a while. */
const isSameView = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 1)

/** A row of places on the screen with a floor under them, all on one level: a way to draw along. */
const findWay = page =>
  run(page, ({ bridge }) => {
    const floorAt = (x, y) => {
      const { hit } = bridge.hl.probe('board.pick', x, y)
      return hit?.isFloor && document.elementFromPoint(x, y)?.tagName === 'CANVAS' ? hit.point[2] : NaN
    }
    const { innerWidth: width, innerHeight: height } = window
    for (let y = Math.round(height * 0.6); y > height * 0.25; y -= 15) {
      for (let x = Math.round(width * 0.34); x < width * 0.6; x += 20) {
        const heights = [0, 30, 60, 90, 120].map(along => floorAt(x + along, y))
        if (heights.every(Number.isFinite) && Math.max(...heights) - Math.min(...heights) < 24) {
          return [0, 60, 120].map(along => [x + along, y])
        }
      }
    }
    throw new Error('no floor in view')
  })

/** Where points of a drawing are on the screen. */
const onScreen = (page, points) =>
  run(
    page,
    ({ bridge, useStore, useInstance }, points) => {
      let root = useInstance.getState().threeScene.__r3f.root.getState()
      while (root.previousRoot) root = root.previousRoot.getState()
      const { camera, size } = root
      const { min } = useStore.getState().scene.bounds
      return points.map(([x, y, z]) => {
        const at = camera.position
          .clone()
          .set(x - min.x, y - min.y, z - min.z)
          .project(camera)
        return [((at.x + 1) / 2) * size.width, ((1 - at.y) / 2) * size.height]
      })
    },
    points
  )

const away = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by)
const firstOf = ({ points }) => points.slice(0, 3)
const lastOf = ({ points }) => points.slice(-3)

export default async ({ open, ready, until, check, log, shot, sleep }) => {
  const use = (page, tool) => run(page, ({ actions }, tool) => actions.selectTool(tool), tool)
  const wipe = page =>
    run(page, ({ edit, actions }) => {
      edit.clearAll()
      actions.clearCut()
      actions.closeDrawing()
    })
  const toolsAreReady = page =>
    until(() => page.evaluate(() => window.__dribble.hl.probe('board.tools').ready), 'tools', 40_000)
  const press = async (page, [x, y]) => {
    await page.mouse.move(x, y)
    await frames(page, 2)
    await page.mouse.down()
  }
  const drag = async (page, way) => {
    await press(page, way[0])
    for (const [x, y] of way.slice(1)) await page.mouse.move(x, y, { steps: 6 })
    await frames(page, 2)
    await page.mouse.up()
    await frames(page, 2)
  }
  /** No stroke, no draft, no paused picture and no camera without its boost stays behind. Gives the drawings. */
  const isClean = async (page, what, { playing = false } = {}) => {
    const now = await until(async () => {
      const now = await look(page)
      const isLeft = now.press || now.drafts || now.isWaiting || now.isWriting || now.boostWithShift === false
      return !isLeft && now.playing === playing && now
    }, `${what}: nothing left behind`)
    return now.elements
  }

  // ─── The first press, before the code of the tools is there ───
  const page = await open({ name: 'mouse', demo: '1434434', size: [1100, 680] })
  await page.evaluate(tick => {
    window.__dribble.setPlaying(false)
    return window.__dribble.goToTick(tick)
  }, TICK)
  await page.evaluate(() => window.__dribble.hl.waitReady())
  // A press waits a second for the map too, and with an asset pack that takes longer after the start
  await until(
    () => run(page, ({ useInstance }) => useInstance.getState().threeScene.controls.treesReady),
    'a map to draw on',
    40_000
  )
  await page.route(/assets\/BoardTools/, async route => {
    await sleep(300)
    await route.continue()
  })
  await page.mouse.move(450, 330)
  const untouched = await view(page)
  await page.keyboard.press('6')
  await page.mouse.down()
  await page.mouse.move(520, 340, { steps: 4 })
  await page.mouse.up()
  await toolsAreReady(page)
  await until(async () => (await look(page)).elements.length === 1, 'the stroke from before the tools')
  check((await isClean(page, 'the first press'))[0].shape === 'pen', 'the first press waits for the tools')
  check(isSameView(untouched, await view(page)), 'and does not turn the camera, however soon after the key')

  // ─── Every tool in every camera mode ───
  const soldier = await page.evaluate(
    () => window.__dribble.listPlayers().find(({ alive, className }) => alive && className === 'soldier').entityId
  )
  const toMode = async mode => {
    await page.evaluate(([mode, player]) => window.__dribble.setControlsMode(mode, { player }), [mode, soldier])
    await until(async () => (await look(page)).mode === mode, mode)
    if (mode === 'spectator') await page.mouse.click(550, 340, { button: 'right' }) // lets go of the mouse
    await frames(page, 20)
  }
  for (const mode of ['rts', 'spectator', 'pov']) {
    await toMode(mode)
    const way = await findWay(page).catch(() => null)
    if (!way) {
      log(`${mode}: no floor in view`)
      continue
    }
    const before = await view(page)
    const wrong = []
    for (const tool of ['arrow', 'pen', 'arc', 'sightline', 'circle', 'area']) {
      await wipe(page)
      await use(page, tool)
      await drag(page, tool === 'area' ? [...way, [way[1][0], way[1][1] - 30]] : way)
      const [drawing, ...more] = await isClean(page, `${mode} ${tool}`)
      const [start] = drawing ? await onScreen(page, [firstOf(drawing)]) : []
      const isThere = drawing && more.length === 0 && drawing.points.every(Number.isFinite)
      // A circle begins on its rim, and a sightline at the eyes
      const isAtPress = tool === 'circle' || tool === 'sightline' || (start && away(start, way[0]) < 8)
      if (!isThere || !isAtPress) wrong.push(`${tool} ${start}`)
    }
    check(wrong.length === 0, `${mode}: all shapes begin where the press was ${wrong}`)
    check(isSameView(before, await view(page)), `${mode}: and the camera stayed`)
  }

  // ─── What hangs in the air before a player's eyes ───
  await toMode('pov')
  await wipe(page)
  await run(page, ({ edit, bridge, useInstance, useStore }) => {
    let root = useInstance.getState().threeScene.__r3f.root.getState()
    while (root.previousRoot) root = root.previousRoot.getState()
    const { elements: m } = root.camera.matrixWorld
    const { min } = useStore.getState().scene.bounds
    const { innerWidth: width, innerHeight: height } = window
    const { hit } = bridge.hl.probe('board.pick', width / 2, height / 2)
    const ahead = Math.min(250, (hit?.distance ?? 250) * 0.6)
    const at = (right, up) =>
      [min.x, min.y, min.z].map(
        (corner, i) => corner + m[12 + i] - m[8 + i] * ahead + m[i] * right + (i === 2 ? up : 0)
      )
    // Over the card of the player
    const points = [at(-ahead / 5, ahead / 12), at(0, ahead / 6), at(ahead / 5, ahead / 12)].flat()
    const map = bridge.hl.probe('map.status').folder ?? useStore.getState().scene.map
    const look = { color: '#f8a300', kind: 'stroke', shape: 'arc', width: 1 }
    edit.putElement({ id: 'arc', by: edit.ownAuthor(), map, points, ...look })
  })
  await run(page, ({ useBoard }) => useBoard.setState({ selectedId: 'arc' }))
  await frames(page)
  const [flying] = (await look(page)).elements
  const quarter = firstOf(flying).map((value, i) => (value + flying.points[3 + i]) / 2)
  const [held] = await onScreen(page, [quarter])
  await drag(page, [held, [held[0] + 40, held[1]]])
  const [flown] = await isClean(page, 'an arc that is moved')
  const [now] = await onScreen(page, [quarter.map((value, i) => value + flown.points[i] - flying.points[i])])
  check(
    away(now, [held[0] + 40, held[1]]) < 6,
    `pov: an arc in the air goes along with the pointer (${now.map(Math.round)})`
  )

  // ─── The camera moves during a stroke ───
  await toMode('rts')
  const way = await findWay(page)
  await wipe(page)
  await use(page, 'pen')
  await press(page, way[0])
  await page.mouse.move(...way[1], { steps: 6 })
  const still = await view(page)
  await page.keyboard.down('d')
  await until(async () => !isSameView(await view(page), still), 'D moves the camera')
  await page.keyboard.up('d')
  const slid = await view(page)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(way[1][0] + 40, way[1][1], { steps: 6 })
  await page.mouse.up({ button: 'right' })
  await until(async () => !isSameView(await view(page), slid), 'the right button too')
  await page.mouse.up()
  check((await isClean(page, 'a moving camera')).length === 1, 'keys and the right button move the camera in a stroke')

  // ─── A picture that hangs is no pointer that rests ───
  await toMode('rts')
  await wipe(page)
  await use(page, 'pen')
  await press(page, way[0])
  await page.mouse.move(way[1][0], way[1][1] - 40, { steps: 6 })
  await page.evaluate(() => {
    for (const start = performance.now(); performance.now() - start < 600; );
  })
  await page.mouse.move(...way[2], { steps: 6 })
  await page.mouse.up()
  const [bent] = await isClean(page, 'a picture that hangs')
  const heights = (
    await onScreen(
      page,
      [...Array(bent.points.length / 3).keys()].map(i => bent.points.slice(i * 3, i * 3 + 3))
    )
  ).map(([, y]) => y)
  check(way[1][1] - Math.min(...heights) > 20, 'a stroke keeps its bend when the picture hangs')

  // ─── What ends a stroke ───
  const ends = {
    'Esc drops it': [() => page.keyboard.press('Escape'), 0],
    'a lost focus keeps a long pen stroke': [() => page.evaluate(() => window.dispatchEvent(new Event('blur'))), 1],
    'another camera mode does too': [() => page.keyboard.press('2'), 1],
    'another tool drops it': [() => page.keyboard.press('8'), 0],
  }
  for (const [what, [end, left]] of Object.entries(ends)) {
    await toMode('rts')
    await wipe(page)
    await use(page, 'pen')
    await press(page, way[0])
    const pressedAt = Date.now()
    await page.mouse.move(...way[2], { steps: 8 })
    await until(() => Date.now() - pressedAt > 350, 'a stroke worth keeping')
    await end()
    await until(async () => !(await look(page)).press, what)
    await frames(page, 5)
    await page.mouse.move(way[0][0], way[0][1] - 40, { steps: 4 })
    await page.mouse.up()
    const drawings = await isClean(page, what)
    check(drawings.length === left, what)
    if (left > 0) {
      const flat = Math.max(...drawings[0].points.map((value, i, all) => (i > 2 ? Math.abs(value - all[i - 3]) : 0)))
      check(flat < 400, `and nothing of it goes to the new view (${Math.round(flat)} units at most between two points)`)
    }
  }

  // ─── Changing a drawing ───
  await toMode('rts')
  await wipe(page)
  await use(page, 'arrow')
  await drag(page, way)
  await page.keyboard.press('Escape')
  const [arrow] = (await look(page)).elements
  const [tip] = await onScreen(page, [lastOf(arrow)])
  await page.mouse.click(...tip)
  await until(async () => (await look(page)).selectedId === arrow.id, 'a click selects')
  await drag(page, [tip, [tip[0], tip[1] - 25]])
  const [stretched] = await isClean(page, 'a handle')
  check(
    away(lastOf(stretched), lastOf(arrow)) > 8 && away(firstOf(stretched), firstOf(arrow)) < 4,
    'the handle moves one end'
  )
  await page.keyboard.press('y')
  await until(async () => !!(await look(page)).elements[0].moment, 'Y pins it')
  await page.keyboard.press('Delete')
  check((await look(page)).elements.length === 0, 'Delete removes it')
  for (let i = 0; i < 3; i++) await page.keyboard.press('z')
  check(JSON.stringify((await look(page)).elements) === JSON.stringify([arrow]), 'three times Z: the arrow as it was')
  await page.keyboard.press('z')
  check((await look(page)).elements.length === 0, 'and once more: none')
  await page.keyboard.press('Shift+Z')
  await page.keyboard.press('0')
  await drag(page, [
    [way[1][0], way[1][1] - 30],
    [way[1][0], way[1][1] + 30],
  ])
  check((await isClean(page, 'the eraser')).length === 0, 'the eraser takes it')

  const isOneStep = await run(page, ({ edit, useBoard }) => {
    const text = id => ({
      id,
      by: edit.ownAuthor(),
      map: 'none',
      color: '#ffffff',
      kind: 'text',
      position: [0, 0, 0],
      text: id,
    })
    for (let i = 0; i < 205; i++) edit.putElement(text(`text${i}`))
    edit.replaceElements(['text204'], [text('other')])
    edit.undoBoard()
    const { elements } = useBoard.getState()
    const isBack = elements.has('text204') && !elements.has('other')
    edit.removeElements([...elements.keys()])
    return isBack
  })
  check(isOneStep, 'what replaces a drawing is one step to undo, also when the oldest steps go')

  // ─── Looking into a building ───
  const roof = await run(page, ({ bridge }) => {
    for (let y = 120; y < 420; y += 15) {
      for (let x = 330; x < 760; x += 15) {
        const { hit, storeyBelow } = bridge.hl.probe('board.pick', x, y)
        if (hit?.isFloor && storeyBelow && document.elementFromPoint(x, y)?.tagName === 'CANVAS') return [x, y]
      }
    }
    return null
  })
  if (roof) {
    const zoom = await view(page)
    await page.mouse.move(...roof)
    await frames(page, 2)
    await page.keyboard.press('j')
    const { cut } = await until(async () => {
      const now = await look(page)
      return now.cut && now
    }, 'J opens the storey')
    await page.keyboard.down('j')
    await page.mouse.wheel(0, 100)
    await until(async () => (await look(page)).cut.z === cut.z - 16, 'J and the wheel lower the cut')
    await page.keyboard.up('j')
    check(isSameView(zoom, await view(page)), 'and do not zoom')
    await page.keyboard.press('Shift+J')
    check((await look(page)).cut === null, 'Shift+J closes the roof')
  } else log('no roof in view')
  await wipe(page)

  // ─── A guest with fingers and a pen ───
  await run(page, ({ live }) => live.session.startSession({ name: 'Mouse', color: '#40db14' }))
  const sessionId = await until(
    () =>
      run(page, ({ live }) => {
        const { status, sessionId } = live.useLive.getState()
        return status === 'online' && sessionId
      }),
    'the session'
  )
  const tablet = await open({ name: 'fingers', session: sessionId, size: [1024, 700], touch: true })
  const field = tablet.getByRole('dialog').getByRole('textbox')
  await field.fill('Fingers')
  await field.press('Enter')
  await ready(tablet)
  await until(async () => (await look(tablet)).tick === (await look(page)).tick, 'the same tick', 20_000)
  await use(tablet, 'pen')
  await toolsAreReady(tablet)

  const cdp = await tablet.context().newCDPSession(tablet)
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  const stylus = (type, [x, y]) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, pointerType: 'pen', button: 'left', buttons: 1, clickCount: 1 })
  const [from, middle, to] = await findWay(tablet)

  await touch('touchStart', from)
  await touch('touchMove', middle)
  await touch('touchMove', to)
  await until(async () => (await look(page)).drafts === 1, 'the others see it grow')
  await touch('touchEnd')
  check((await isClean(tablet, 'one finger')).length === 1, 'one finger draws')
  await until(async () => (await look(page)).elements.length === 1, 'the host has it')

  await use(tablet, 'arrow')
  const resting = await view(tablet)
  await touch('touchStart', from)
  await touch('touchMove', middle)
  await touch('touchStart', middle, [middle[0] + 80, middle[1] - 60])
  for (let i = 1; i < 6; i++)
    await touch('touchMove', [middle[0] - i * 8, middle[1]], [middle[0] + 80 + i * 8, middle[1] - 60])
  await touch('touchEnd')
  await until(async () => !isSameView(await view(tablet), resting), 'two fingers move the camera')
  check((await isClean(tablet, 'two fingers')).length === 1, 'a second finger drops the arrow')
  // The first of the two leaves over the bar, which takes its release
  const bar = await tablet.getByRole('button', { name: 'Undo' }).first().boundingBox()
  const overBar = [bar.x + bar.width / 2, bar.y + bar.height / 2]
  await touch('touchStart', from)
  await touch('touchMove', middle)
  await touch('touchStart', middle, [middle[0] + 80, middle[1] - 60])
  await touch('touchMove', overBar, [middle[0] + 80, middle[1] - 60])
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [{ x: middle[0] + 80, y: middle[1] - 60, id: 1 }],
  })
  await touch('touchEnd')
  let rested = await view(tablet)
  await until(async () => {
    await frames(tablet, 15)
    const now = await view(tablet)
    const isAtRest = isSameView(rested, now)
    rested = now
    return isAtRest
  }, 'the camera is at rest')
  await touch('touchStart', from)
  await touch('touchMove', middle)
  await touch('touchMove', to)
  await touch('touchEnd')
  await frames(tablet, 10)
  check(isSameView(rested, await view(tablet)), 'and the next stroke leaves the camera alone')
  await run(tablet, ({ edit }) => edit.undoBoard())

  await use(tablet, 'pen')
  await run(tablet, ({ useInstance }) => useInstance.getState().threeScene.controls.reset(true))
  await frames(tablet, 5)
  const before = await view(tablet)
  const palm = [middle[0] + 40, middle[1] - 80]
  await touch('touchStart', palm)
  await stylus('mousePressed', from)
  await stylus('mouseMoved', middle)
  await touch('touchStart', palm, [palm[0] + 40, palm[1] - 10])
  await stylus('mouseMoved', to)
  await frames(tablet, 2)
  await stylus('mouseReleased', to)
  await touch('touchEnd')
  const written = await isClean(tablet, 'a pen')
  check(
    written.length === 2 && isSameView(before, await view(tablet)),
    'a pen draws next to a palm, and the camera stays'
  )

  // ─── A stroke of the guest holds only the guest's picture ───
  await page.evaluate(() => window.__dribble.setPlaying(true))
  await until(async () => (await look(tablet)).playing, 'the guest plays along', 20_000)
  await stylus('mousePressed', from)
  await stylus('mouseMoved', middle)
  await until(async () => !(await look(tablet)).playing, 'the picture stands still')
  check((await look(page)).playing, 'the host plays on')
  await stylus('mouseReleased', middle)
  await isClean(tablet, 'after the hold', { playing: true })
  await until(
    async () => Math.abs((await look(tablet)).tick - (await look(page)).tick) < 25,
    'the guest is back with the others'
  )
  await page.evaluate(() => window.__dribble.setPlaying(false))

  // ─── Following goes on while one draws ───
  await until(async () => !(await look(tablet)).playing, 'paused for both')
  await run(tablet, ({ live }) => {
    const { people, selfId } = live.useLive.getState()
    live.follow.followPerson(people.find(({ id }) => id !== selfId).id)
  })
  await stylus('mousePressed', from)
  await stylus('mouseMoved', to)
  await stylus('mouseReleased', to)
  await isClean(tablet, 'a stroke while following')
  check(await run(tablet, ({ live }) => !!live.useLive.getState().followingId), 'drawing does not end the following')
  await shot(tablet, 'tablet')
  await shot(page, 'mouse')
}
