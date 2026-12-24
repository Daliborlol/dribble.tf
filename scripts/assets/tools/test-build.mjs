#!/usr/bin/env node
// End-to-end test of build-pack.mjs. Every pack goes under --base (outside every git work tree and
// /tmp, e.g. ~/tf2-pack-a0-test), a new or empty folder or one an earlier run left with --keep. It is emptied first
// and, without --keep, deleted at the end.
//
//   node scripts/assets/tools/test-build.mjs --tf2 <dir> [--hl2 <dir>] --base <dir> [--keep] [--out f.json]
//
//   1. refusals (exit 2): --out in a git work tree, under /tmp, --tmp under /tmp, an unknown map, an
//      unknown option, a stage name, a --bsp-dir that is no folder, a non-pack directory, also one with another
//      program's manifest.json (koth_product_final is a maps-stage folder since as/product)
//   2. two builds without stages give a valid manifest and pass check-determinism
//   3. two builds with the fixture stages (tools/fixture-stages: real model exports through
//      lib/model-export.mjs, placeholder map entries) pass check-determinism; the second uses a --tmp with a `build`
//      folder of somebody else's, which survives
//   4. a rebuild of pack A skips every model (incremental) and leaves its manifest byte-identical
//   5. a planted stage failure exits 1 and leaves manifest.json and every listed file unchanged
//   6. --force rebuilds every model and still gives the same bytes
//   7. failures in the builder's last step (a listed file never written, an absolute path in map
//      stats), while staged files with other bytes replace listed ones: exit 1, nothing changed
//   8. --force --stages maps keeps the model items and gives the same bytes
//   9. a stage that rewrites a carried map file without setMap gets the new size in the manifest
//  10. SIGINT during a stage exits 130, keeps the manifest and leaves no <out>/.tmp
//  11. the real maps and models stages without the BSP that a map or the cart in the pack came from, with --force and
//      --prune: kept from the same VPKs; from other VPKs exit 1 and nothing changed; dropped when --maps leaves it out

import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { readManifest, verifyManifestFiles, writeManifest } from '../lib/manifest.mjs'
import { sha256File, walkFiles } from '../lib/fsutil.mjs'
import { canonicalJson, sha256 } from '../lib/vpk.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ASSETS = path.resolve(HERE, '..')
const CHECKOUT = path.resolve(ASSETS, '..', '..')
const argv = process.argv.slice(2)
const opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined }
const tf2 = opt('tf2'), hl2 = opt('hl2'), base = opt('base')
if (!tf2 || !base) { console.error('usage: test-build.mjs --tf2 <dir> [--hl2 <dir>] --base <dir> [--keep] [--out f.json]'); process.exit(2) }
const absBase = path.resolve(base)
const BASE_MARKER = '.dribble-test-build'
if (fs.existsSync(absBase) && fs.readdirSync(absBase).length && !fs.existsSync(path.join(absBase, BASE_MARKER))) {
  console.error(`refusing --base: ${absBase} is not empty and no earlier run of this test made it`)
  process.exit(2)
}
fs.rmSync(absBase, { recursive: true, force: true })
fs.mkdirSync(absBase, { recursive: true })
fs.writeFileSync(path.join(absBase, BASE_MARKER), '')

const vpkArgs = ['--tf2', tf2, ...(hl2 ? ['--hl2', hl2] : [])]
const results = []
function build(name, args) {
  const t0 = performance.now()
  const r = spawnSync(process.execPath, [path.join(ASSETS, 'build-pack.mjs'), ...args], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const row = { name, status: r.status, seconds: +((performance.now() - t0) / 1000).toFixed(2), tail: (r.stdout + r.stderr).trim().split('\n').slice(-3) }
  results.push(row)
  console.log(`${String(r.status).padStart(3)}  ${row.seconds.toFixed(2).padStart(6)} s  ${name}`)
  return r
}
const determinism = (a, b) => spawnSync(process.execPath, [path.join(ASSETS, 'check-determinism.mjs'), a, b], { encoding: 'utf8' })
const fixture = ['--stage-dir', path.join(HERE, 'fixture-stages'), ...(opt('bsp-dir') ? ['--bsp-dir', opt('bsp-dir')] : [])]
// reports/ holds build timings and is skipped, as check-determinism skips it.
const snapshot = dir => Object.fromEntries(walkFiles(dir, rel => rel.split('/').some(s => s.startsWith('.')) || rel === 'reports').map(f => [f, sha256File(path.join(dir, f))]))

// 1. refusals
const refusals = [
  ['out in a git work tree', [...vpkArgs, '--out', path.join(CHECKOUT, 'pack-test')]],
  ['out under /tmp', [...vpkArgs, '--out', '/tmp/pack-test']],
  ['tmp under /tmp', [...vpkArgs, '--out', path.join(absBase, 'r1'), '--tmp', '/tmp/pack-test-tmp']],
  ['unknown map', [...vpkArgs, '--out', path.join(absBase, 'r2'), '--maps', 'cp_nowhere']],
  ['unknown option', [...vpkArgs, '--out', path.join(absBase, 'r3'), '--frobnicate']],
  ['unknown stage', [...vpkArgs, '--out', path.join(absBase, 'r4'), '--stages', 'maps,textures']],
  ['missing --tf2', ['--out', path.join(absBase, 'r5')]],
  ['mistyped --bsp-dir', [...vpkArgs, '--out', path.join(absBase, 'r6'), '--bsp-dir', path.join(absBase, 'no-maps')]],
]
fs.mkdirSync(path.join(absBase, 'notapack'), { recursive: true })
fs.writeFileSync(path.join(absBase, 'notapack', 'precious.txt'), 'keep me\n')
refusals.push(['non-pack directory', [...vpkArgs, '--out', path.join(absBase, 'notapack')]])
fs.mkdirSync(path.join(absBase, 'webapp'), { recursive: true })
fs.writeFileSync(path.join(absBase, 'webapp', 'manifest.json'), '{"name":"a web app"}\n')
refusals.push(['manifest.json of a web app', [...vpkArgs, '--out', path.join(absBase, 'webapp'), '--stages', 'none', '--prune']])
for (const [name, args] of refusals) {
  const r = build(`refuse: ${name}`, args)
  assert.equal(r.status, 2, `${name}: exit ${r.status}\n${r.stderr}`)
}
assert.equal(fs.existsSync(path.join(CHECKOUT, 'pack-test')), false)
assert.equal(fs.readFileSync(path.join(absBase, 'notapack', 'precious.txt'), 'utf8'), 'keep me\n')
assert.equal(fs.readFileSync(path.join(absBase, 'webapp', 'manifest.json'), 'utf8'), '{"name":"a web app"}\n')
for (const r of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) assert.equal(fs.existsSync(path.join(absBase, r)), false, `${r} was created`)

// 2. no stages
const e1 = path.join(absBase, 'empty-a'), e2 = path.join(absBase, 'empty-b')
assert.equal(build('empty build A (--stages none)', [...vpkArgs, '--out', e1, '--stages', 'none']).status, 0)
assert.equal(build('empty build B (--only none)', [...vpkArgs, '--out', e2, '--only', 'none']).status, 0)
for (const d of [e1, e2]) assert.deepEqual(readManifest(d).errors, [])
const d1 = determinism(e1, e2)
assert.equal(d1.status, 0, d1.stdout)
results.push({ name: 'determinism empty', status: d1.status, tail: d1.stdout.trim().split('\n').slice(-1) })

// 3. fixture stages, twice
const a = path.join(absBase, 'fixture-a'), b = path.join(absBase, 'fixture-b')
const tmpB = path.join(absBase, 'tmp-b')
fs.mkdirSync(path.join(tmpB, 'build'), { recursive: true })
fs.writeFileSync(path.join(tmpB, 'build', 'precious.txt'), 'keep me\n')
assert.equal(build('fixture build A', [...vpkArgs, ...fixture, '--out', a]).status, 0)
assert.equal(build('fixture build B (--tmp elsewhere)', [...vpkArgs, ...fixture, '--out', b, '--tmp', tmpB]).status, 0)
for (const d of [a, b]) {
  const m = readManifest(d)
  assert.deepEqual(m.errors, [])
  assert.deepEqual(verifyManifestFiles(d, m.manifest), [])
  assert.ok(Object.keys(m.manifest.items).length >= 6, 'items')
  assert.ok(Object.keys(m.manifest.maps).length >= 1, 'maps')
}
assert.deepEqual(fs.readdirSync(tmpB), ['build'], 'the scratch folder of the build is gone')
assert.equal(fs.readFileSync(path.join(tmpB, 'build', 'precious.txt'), 'utf8'), 'keep me\n')
const d2 = determinism(a, b)
console.log(d2.stdout.trim().split('\n').slice(-1)[0])
results.push({ name: 'determinism fixture', status: d2.status, tail: d2.stdout.trim().split('\n') })
assert.equal(d2.status, 0, d2.stdout)

// 4. incremental rebuild
const before = snapshot(a)
const r4 = build('fixture rebuild A (incremental)', [...vpkArgs, ...fixture, '--out', a])
assert.equal(r4.status, 0)
assert.match(r4.stdout, /0 built, 6 unchanged/)
assert.deepEqual(snapshot(a), before)

// 5. planted failure
const r5 = build('fixture build A with a planted failure', [...vpkArgs, ...fixture, '--out', a, '--force', '--set', 'fixtureFail=true'])
assert.equal(r5.status, 1)
assert.match(r5.stderr, /build failed during stage models/)
assert.deepEqual(snapshot(a), before)
assert.equal(fs.existsSync(path.join(a, '.build.lock')), false, 'lock released')

// 6. --force
const r6 = build('fixture build A --force', [...vpkArgs, ...fixture, '--out', a, '--force'])
assert.equal(r6.status, 0)
assert.match(r6.stdout, /6 built, 0 unchanged/)
assert.deepEqual(snapshot(a), before)

// 7. failures after staging, before anything moves
const variant = ['--set', 'fixtureMapVariant=2']
for (const [name, extra] of [['a listed file never written', ['--set', 'fixtureMapUnwritten=true']], ['an absolute path in map stats', ['--set', 'fixtureMapBadStats=true']]]) {
  const r = build(`fixture build A, maps stage: ${name}`, [...vpkArgs, ...fixture, '--out', a, '--stages', 'maps', ...variant, ...extra])
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stderr, /build failed during finishing/)
  assert.match(r.stderr, /manifest\.json and the files it lists are unchanged/)
  assert.deepEqual(snapshot(a), before, name)
  assert.deepEqual(verifyManifestFiles(a, readManifest(a).manifest), [], name)
  assert.equal(fs.existsSync(path.join(a, '.tmp')), false, `${name}: .tmp left`)
}

// 8. --force of one stage keeps the entries of the others
const r8 = build('fixture build A --force --stages maps', [...vpkArgs, ...fixture, '--out', a, '--force', '--stages', 'maps'])
assert.equal(r8.status, 0, r8.stderr)
assert.doesNotMatch(r8.stdout, /not listed in the manifest/)
assert.equal(Object.keys(readManifest(a).manifest.items).length, 6)
assert.deepEqual(snapshot(a), before)

// 9. a carried map entry whose file the stage rewrites without setMap
const r9 = build('fixture build A, maps stage rewrites without setMap', [...vpkArgs, ...fixture, '--out', a, '--stages', 'maps', ...variant, '--set', 'fixtureMapNoSetMap=true'])
assert.equal(r9.status, 0, r9.stderr)
const m9 = readManifest(a)
assert.deepEqual(m9.errors, [])
assert.deepEqual(verifyManifestFiles(a, m9.manifest), [])
const sizes9 = Object.values(m9.manifest.maps).map(e => e.sizes.propsStock)
const sizesBefore = Object.values(readManifest(b).manifest.maps).map(e => e.sizes.propsStock)
assert.notDeepEqual(sizes9, sizesBefore, 'sizes follow the rewritten files')
assert.equal(Object.keys(m9.manifest.items).length, 6)

// 10. SIGINT during the models stage
{
  const manifestBefore = sha256File(path.join(a, 'manifest.json'))
  const child = spawn(process.execPath, [path.join(ASSETS, 'build-pack.mjs'), ...vpkArgs, ...fixture, '--out', a, '--force', '--stages', 'models'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  const status = await new Promise(resolve => {
    let sent = false
    const onData = d => {
      text += d
      if (!sent && /stage models running/.test(text)) { sent = true; setTimeout(() => child.kill('SIGINT'), 300) }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', code => resolve(code))
  })
  results.push({ name: 'SIGINT during the models stage', status, tail: text.trim().split('\n').slice(-2) })
  console.log(`${String(status).padStart(3)}           SIGINT during the models stage`)
  assert.equal(status, 130, text)
  assert.equal(sha256File(path.join(a, 'manifest.json')), manifestBefore)
  assert.equal(fs.existsSync(path.join(a, '.tmp')), false, '.tmp left after SIGINT')
  assert.equal(fs.existsSync(path.join(a, '.build.lock')), false, 'lock left after SIGINT')
}

// 11. maps and the cart whose BSP is not where the build looks
{
  const pack = path.join(absBase, 'no-bsps'), bsps = path.join(absBase, 'bsps'), tool = path.join(absBase, 'bsp-to-glb')
  fs.mkdirSync(bsps)
  fs.writeFileSync(tool, '#!/bin/sh\necho no BSP, no use\n', { mode: 0o755 })
  const real = [...vpkArgs, '--out', pack, '--bsp-dir', bsps, '--bsp-to-glb', tool, '--force', '--prune']
  const cart = 'models/props_tow/tow_cart.mdl', cartOnly = ['--set', `modelsOnly=["${cart}"]`]
  assert.equal(build('fixture maps for the missing BSPs', [...vpkArgs, '--out', pack, '--stage-dir', path.join(HERE, 'fixture-stages'), '--stages', 'maps']).status, 0)
  const m11 = readManifest(pack).manifest
  const cartFile = 'models/props_tow/tow_cart.glb'
  fs.mkdirSync(path.join(pack, path.dirname(cartFile)), { recursive: true })
  fs.writeFileSync(path.join(pack, cartFile), 'cart')
  m11.items[cart] = { kind: 'model', file: cartFile, bytes: 4, sha256: sha256File(path.join(pack, cartFile)), stage: 'models', textures: [] }
  writeManifest(pack, m11)
  const built = snapshot(pack)
  const files = () => Object.keys(snapshot(pack)).filter(f => f !== 'manifest.json')

  const same = build('maps stage without BSPs, same VPKs', [...real, '--stages', 'maps'])
  assert.equal(same.status, 0, same.stderr)
  assert.equal(same.stdout.match(/missing; kept the previous entry/g)?.length, Object.keys(m11.maps).length)
  const sameCart = build('models stage without the BSP of the cart, same VPKs', [...real, '--stages', 'models', ...cartOnly])
  assert.equal(sameCart.status, 0, sameCart.stderr)
  assert.match(sameCart.stdout, /missing; kept the previous item/)
  assert.deepEqual(files(), Object.keys(built).filter(f => f !== 'manifest.json'))

  // the pack was built before a TF2 update
  const old = readManifest(pack).manifest
  old.builtFrom.vpks[0].bytes += 1
  old.builtFrom.fingerprint = sha256(canonicalJson(old.builtFrom.vpks))
  writeManifest(pack, old)
  const before11 = snapshot(pack)
  for (const [name, args] of [['maps', ['--stages', 'maps']], ['models', ['--stages', 'models', ...cartOnly]]]) {
    const r = build(`${name} stage without BSPs, other VPKs`, [...real, ...args])
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stderr, /cannot be built again/)
    assert.deepEqual(snapshot(pack), before11, name)
  }
  const others = Object.keys(old.maps)
  const dropped = build('maps stage that leaves the maps out, other VPKs', [...real, '--stages', 'maps', '--maps', 'pl_vigil_rc10'])
  assert.ok(!others.includes('pl_vigil_rc10'))
  assert.equal(dropped.status, 0, dropped.stderr)
  assert.match(dropped.stdout, /dropped the previous entries of maps, models/)
  assert.deepEqual(readManifest(pack).manifest.maps, {})
}

if (opt('out')) fs.writeFileSync(opt('out'), `${JSON.stringify(results, null, 2)}\n`)
if (!argv.includes('--keep')) fs.rmSync(absBase, { recursive: true, force: true })
console.log('test-build: every check passed')
