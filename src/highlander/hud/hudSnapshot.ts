// The shared HUD snapshot (contract section 1.6 rule 10 and section 5 F5).
//
// One plain object per hudTick: the per-player rows (class, health, alive, respawn seconds, badge data), the
// per-team medic state, the objective values, the team header and the round banner. PlayerStatuses,
// MedicPanel, ObjectiveHud, TeamHeader, Scoreboard and RoundBanner read only this object; none of them calls a
// getter. hudTick = renderTick while paused and renderTick - renderTick % HUD_TICK_STEP while playing, so the
// numbers are a pure function of the tick and seeking stays deterministic.
//
// Memoized at module level by (demo, extras, map-meta, hudTick) in a WeakMap: every widget of a render pass
// shares one compute, and the memo never keeps an unloaded demo alive. Rows whose values did not change keep
// their previous object, so memoized rows skip re-rendering.

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { userAt } from '@components/Analyse/Data/Stays'
import { HEALTH_MAP } from '@constants/mappings'
import { getState, useInstance, type StoreState } from '@zus/store'
import { renderTickOf, useStoreValue } from '@utils/tickData'
import { buildingsOf } from '@highlander/buildings/model'
import { HUD_TICK_STEP } from '@highlander/constants'
import { COND, condSet, HL, PROJ, ROUND_STATE } from '@highlander/extras/enums'
import {
  cloakMeterAt,
  disguiseAt,
  flagsAt,
  hasLocalTables,
  itemChargeAt,
  loadoutAt,
  maxHealthAt,
  medigunAt,
  miscAt,
  respawnSecondsAt,
  rulesAt,
  sniperChargeAt,
  type MedigunType,
} from '@highlander/extras/getters'
import { useExtras } from '@highlander/extras/hooks'
import { sinceTick } from '@highlander/extras/track'
import type { HighlanderExtras } from '@highlander/extras/types'
import { itemInfo, itemName } from '@highlander/items'
import { useMapMeta, type MapMeta } from '@highlander/map/mapMeta'
import { bannerAt, type BannerView } from '@highlander/objectives/banner'
import { countAtOrBefore } from '@highlander/objectives/deaths'
import { formatK } from '@highlander/objectives/format'
import { eventsOf, stopwatchIndex } from '@highlander/objectives/stopwatch'
import { objectiveModeOf, objectiveViewAt, type ObjectiveView } from '@highlander/objectives/objectiveModel'
import { damageAndHealsAt, kadAt, scoreboardAt, scoreIndex, type ScoreboardView } from '@highlander/objectives/scoreboardModel'

// ─── types ─────────────────────────────────────────────────────────────────────

export type CondGlyph = 'uber' | 'kritz' | 'fire' | 'bleed' | 'jarate' | 'milk' | 'marked'

export interface BuildingGlyph {
  type: number
  mode: number
  level: number
  /** 0..1 */
  health: number
  sapped: boolean
  building: boolean
  mini: boolean
  /** the engineer is carrying it */
  carried: boolean
}

export interface HudBadges {
  medic: { pct: number; letter: string; ready: boolean } | null
  /** spy cloak meter 0..100, null when full and uncloaked */
  cloak: number | null
  cloaked: boolean
  disguise: { cls: number; team: number } | null
  /** sniper charge 0..1 while above 0 */
  sniper: number | null
  buildings: BuildingGlyph[]
  stickies: number
  conds: CondGlyph[]
  /** banner / Phlogistinator / Heatmaker rage 0..100 */
  rage: number | null
  /** demoman shield charge 0..100 */
  shield: number | null
  /** jar or ball recharge 0..100 while recharging */
  throwable: number | null
}

export interface HudRow {
  entityId: number
  p: number
  name: string
  team: 'red' | 'blue'
  teamId: number
  classId: number
  health: number
  maxHealth: number
  alive: boolean
  /** whole seconds until respawn, null when alive or unknown */
  respawn: number | null
  badges: HudBadges | null
  /** hover text: full name, loadout, K/A/D and damage */
  title: string
}

export type MedicState = 'BUILDING' | 'READY' | 'ACTIVE' | 'DEAD'

export interface MedicRow {
  entityId: number
  name: string
  team: 'red' | 'blue'
  alive: boolean
  respawn: number | null
  /** extras medigun data present (type and state are exact) */
  known: boolean
  type: MedigunType
  typeName: string
  typeLetter: string
  /** 0..1 */
  charge: number
  state: MedicState
  /** seconds of uber left while ACTIVE */
  secondsLeft: number | null
  /** Vaccinator: ready charges (25 % each) and the selected resist (0 bullet, 1 blast, 2 fire) */
  vacc: { charges: number; resist: number } | null
  /** percentage points ahead of the other team's medic, only on the leading team and when both are alive */
  advantage: number | null
  /** seconds since this medic's last uber in the current round, null when none yet */
  lastUberAgo: number | null
}

export interface HudSnapshot {
  hudTick: number
  ready: boolean
  rows: { blue: HudRow[]; red: HudRow[] }
  medics: { blue: MedicRow[]; red: MedicRow[] }
  objective: ObjectiveView | null
  banner: BannerView | null
  /** Tab scoreboard, computed on first read */
  scoreboard: () => ScoreboardView
}

// ─── badges ────────────────────────────────────────────────────────────────────

const TYPE_LETTER: Record<MedigunType, string> = { medigun: 'U', kritzkrieg: 'K', quickfix: 'Q', vaccinator: 'V' }
const TYPE_NAME: Record<MedigunType, string> = { medigun: 'Medi Gun', kritzkrieg: 'Kritzkrieg', quickfix: 'Quick-Fix', vaccinator: 'Vaccinator' }
/** set_buff_type of banners (1..3), the Phlogistinator (5) and the Hitman's Heatmaker (6); 4 is the B.A.S.E. Jumper */
const RAGE_BUFF_TYPES = new Set([1, 2, 3, 5, 6])
const GAS_PASSER_DEF = 1180
const UBER_RELEASE_SECONDS = 8 // weapon_medigun_chargerelease_rate
const VACC_RESIST_SECONDS = 3 // weapon_vaccinator_resist_duration

function condGlyphs(f: number): CondGlyph[] {
  const out: CondGlyph[] = []
  if (f & (HL.UBER | HL.QUICKFIX_UBER | HL.VACC_UBER)) out.push('uber')
  if (f & HL.CRIT) out.push('kritz')
  if (f & HL.MARKED) out.push('marked')
  if (f & HL.BURNING) out.push('fire')
  if (f & HL.BLEEDING) out.push('bleed')
  if (f & HL.JARATED) out.push('jarate')
  if (f & HL.MILKED) out.push('milk')
  return out
}

/**
 * The items with an effect bar, by the projectile they throw: seconds to the next jar, cleaver or ball
 * (InternalGetEffectBarRechargeTime; the Wrap Assassin's effectbar_recharge_rate is 0.75).
 */
const THROWN: Record<number, { itemClass: string; seconds: number }> = {
  [PROJ.JARATE]: { itemClass: 'tf_weapon_jar', seconds: 20.1 },
  [PROJ.MILK]: { itemClass: 'tf_weapon_jar_milk', seconds: 20.1 },
  [PROJ.CLEAVER]: { itemClass: 'tf_weapon_cleaver', seconds: 5.1 },
  [PROJ.STUN_BALL]: { itemClass: 'tf_weapon_bat_wood', seconds: 10 },
  [PROJ.ORNAMENT]: { itemClass: 'tf_weapon_bat_giftwrap', seconds: 7.5 },
}
const THROWN_MAX_SECONDS = 20.1

interface ThrowIndex {
  /** projectile instances per thrower, sorted by creation tick */
  throws: Map<number, { ticks: number[]; rows: number[] }>
  spawns: Map<number, number[]>
}
const throwCache = new WeakMap<HighlanderExtras, ThrowIndex>()

function throwIndexOf(x: HighlanderExtras): ThrowIndex {
  let index = throwCache.get(x)
  if (index) return index
  index = { throws: new Map(), spawns: new Map() }
  const pj = x.projectiles
  const rows: number[] = []
  for (let j = 0; j < pj.count; j++) if (THROWN[pj.kind[j]]) rows.push(j)
  rows.sort((a, b) => pj.created[a] - pj.created[b])
  for (const j of rows) {
    let list = index.throws.get(pj.owner[j])
    if (!list) index.throws.set(pj.owner[j], (list = { ticks: [], rows: [] }))
    list.ticks.push(pj.created[j])
    list.rows.push(j)
  }
  for (const e of eventsOf(x, 'spawn')) {
    const list = index.spawns.get(e.player)
    if (list) list.push(e.tick)
    else index.spawns.set(e.player, [e.tick])
  }
  throwCache.set(x, index)
  return index
}

/**
 * Recharge of the player's newest thrown jar, cleaver or ball that is not back yet, 0..99, or null.
 *
 * TF2 times it with m_flEffectBarRegenTime, which the extras do not carry (m_flItemChargeMeter stays 100 for these
 * items), so it counts from the throw. The game ends some recharges early where the data shows nothing: a resupply
 * locker, extinguishing a teammate with a jar, a long cleaver hit.
 */
function thrownRechargeAt(x: HighlanderExtras, p: number, loadout: number[], tick: number): number | null {
  const index = throwIndexOf(x)
  const list = index.throws.get(p)
  if (!list) return null
  const spawns = index.spawns.get(p) ?? []
  const nSpawns = countAtOrBefore(spawns, tick)
  const spawned = nSpawns > 0 ? spawns[nSpawns - 1] : -1
  const pj = x.projectiles
  for (let i = countAtOrBefore(list.ticks, tick) - 1; i >= 0; i--) {
    const elapsed = (tick - list.ticks[i]) * x.meta.intervalPerTick
    if (elapsed >= THROWN_MAX_SECONDS || list.ticks[i] < spawned) return null
    const j = list.rows[i]
    const { itemClass, seconds } = THROWN[pj.kind[j]]
    if (elapsed >= seconds || !loadout.some(def => itemInfo(def)?.itemClass === itemClass)) continue
    // A ball lies around for 15 s: gone before that, a scout picked it up, nearly always the one who hit it
    if (pj.kind[j] === PROJ.STUN_BALL && pj.deleted[j] <= tick) continue
    return Math.floor((elapsed / seconds) * 100)
  }
  return null
}

function badgesOf(x: HighlanderExtras, p: number, classId: number, alive: boolean, tick: number, baseCharge: number | null): HudBadges {
  const a = x.meta.available
  const f = a.cond ? flagsAt(x, p, tick) : 0
  const local = hasLocalTables(x, p)
  const badges: HudBadges = {
    medic: null,
    cloak: null,
    cloaked: false,
    disguise: null,
    sniper: null,
    buildings: [],
    stickies: 0,
    conds: alive ? condGlyphs(f) : [],
    rage: null,
    shield: null,
    throwable: null,
  }
  if (!alive) return badges

  if (classId === 5) {
    const m = a.medigun ? medigunAt(x, p, tick) : null
    const charge = m ? m.charge : baseCharge !== null ? baseCharge / 100 : null
    if (charge !== null) {
      const pct = Math.floor(charge * 100 + 1e-6)
      badges.medic = { pct, letter: m ? TYPE_LETTER[m.type] : 'U', ready: pct >= 100 }
    }
  } else if (classId === 8) {
    const meter = a.cloak ? cloakMeterAt(x, p, tick) : 100
    badges.cloaked = (f & HL.CLOAKED) !== 0
    if (meter < 100 || badges.cloaked) badges.cloak = meter
    const d = a.disguise ? disguiseAt(x, p, tick) : null
    if (d && !d.disguising && d.cls > 0) badges.disguise = { cls: d.cls, team: d.team }
  } else if (classId === 2) {
    const c = a.sniper ? sniperChargeAt(x, p, tick) : 0
    if (c > 0) badges.sniper = Math.min(1, c / 150)
  } else if (classId === 9) {
    for (const b of buildingsOf(x, p, tick)) {
      if (b.mapPlaced || b.type === 3) continue
      badges.buildings.push({
        type: b.type,
        mode: b.mode,
        level: b.level,
        health: b.maxHealth > 0 ? Math.max(0, Math.min(1, b.health / b.maxHealth)) : 1,
        sapped: b.sapped,
        building: b.building,
        mini: b.mini,
        carried: b.carried,
      })
    }
    badges.buildings.sort((u, v) => u.type - v.type || u.mode - v.mode)
  }

  const misc = a.misc ? miscAt(x, p, tick) : null
  if (classId === 4 && misc && local && misc.stickies > 0) badges.stickies = misc.stickies

  if (a.loadout && (classId === 2 || classId === 3 || classId === 4 || classId === 7 || classId === 1 || classId === 8)) {
    const loadout = loadoutAt(x, p, tick)
    let rage = false, shield = false
    for (const def of loadout) {
      const info = itemInfo(def)
      if (!info) continue
      if (info.buffType !== undefined && RAGE_BUFF_TYPES.has(info.buffType)) rage = true
      if (info.kind === 'shield') shield = true
    }
    if (rage && misc && local && misc.rage > 0) badges.rage = misc.rage
    if (shield && misc) badges.shield = misc.charge
    if (loadout.includes(GAS_PASSER_DEF)) {
      const value = a.itemCharge && local ? itemChargeAt(x, p, tick)?.secondary ?? 100 : 100
      if (value < 100) badges.throwable = value
    } else badges.throwable = thrownRechargeAt(x, p, loadout, tick)
  }
  return badges
}

// ─── rows ──────────────────────────────────────────────────────────────────────

function maxHealthOf(demo: AsyncParser, x: HighlanderExtras | undefined, p: number, classId: number, tick: number): number {
  return (x ? maxHealthAt(x, demo, p, tick) : null) ?? HEALTH_MAP[classId] ?? 100
}

function titleOf(demo: AsyncParser, x: HighlanderExtras | undefined, p: number, name: string, tick: number): string {
  const lines = [name]
  if (x && x.meta.available.loadout) {
    const names = loadoutAt(x, p, tick).map(itemName).filter(n => n !== 'Unknown')
    if (names.length) lines.push(names.join(', '))
  }
  const kad = kadAt(demo, x, p, tick)
  const totals = x ? damageAndHealsAt(demo, x, p, tick) : null
  lines.push(`K ${kad.kills} A ${kad.assists} D ${kad.deaths}${totals ? `, ${formatK(totals.damage)} damage` : ''}`)
  return lines.join('\n')
}

const rowSigs = new WeakMap<HudRow, string>()
const rowSig = (r: HudRow) => {
  let sig = rowSigs.get(r)
  if (sig === undefined) rowSigs.set(r, (sig = JSON.stringify(r)))
  return sig
}

/** A row's hover text at the current tick: full name, loadout, K/A/D and damage. */
export function hudRowTitleNow(row: HudRow): string {
  const { parsedDemo, extras, extrasStatus } = useInstance.getState()
  if (!parsedDemo || row.p < 0) return row.name
  return titleOf(parsedDemo, extrasStatus === 'ready' ? extras : undefined, row.p, row.name, renderTickOf(getState().playback.tick))
}

// ─── medic panel ───────────────────────────────────────────────────────────────

const RESIST_UBERS = [COND.MEDIGUN_UBER_BULLET_RESIST, COND.MEDIGUN_UBER_BLAST_RESIST, COND.MEDIGUN_UBER_FIRE_RESIST]

/**
 * Tick of the newest Vaccinator pop that still protects the medic. Pops overlap: another resist has its own cond, and
 * the same resist again (for a new patient) renews his 3 s without a change in the conds, so the pops count as well.
 */
function vaccPopTick(demo: AsyncParser, x: HighlanderExtras, p: number, tick: number): number {
  const c = x.players.cond
  let start = -1
  for (const cond of RESIST_UBERS) {
    start = Math.max(start, sinceTick(c, p, tick, i => condSet(c.w0[i], c.w1[i], c.w2[i], c.w3[i], c.w4[i], cond), 1024) ?? -1)
  }
  const index = scoreIndex(demo, x)
  if (index.sources.ubers !== 'cond') {
    const pops = index.ubers[p] ?? []
    const n = countAtOrBefore(pops, tick)
    if (n > 0) start = Math.max(start, pops[n - 1])
  }
  return start < 0 ? tick : start
}

function medicRowOf(demo: AsyncParser, x: HighlanderExtras | undefined, row: HudRow, baseCharge: number | null, tick: number): MedicRow {
  const out: MedicRow = {
    entityId: row.entityId,
    name: row.name,
    team: row.team,
    alive: row.alive,
    respawn: row.respawn,
    known: false,
    type: 'medigun',
    typeName: 'Medigun',
    typeLetter: 'U',
    charge: 0,
    state: row.alive ? 'BUILDING' : 'DEAD',
    secondsLeft: null,
    vacc: null,
    advantage: null,
    lastUberAgo: null,
  }
  const m = x && x.meta.available.medigun ? medigunAt(x, row.p, tick) : null
  if (m) {
    out.known = true
    out.type = m.type
    out.typeName = TYPE_NAME[m.type]
    out.typeLetter = TYPE_LETTER[m.type]
    out.charge = m.charge
  } else if (baseCharge !== null) {
    out.charge = baseCharge / 100
  }
  if (!row.alive) {
    out.charge = 0
    return out
  }
  if (m && m.type === 'vaccinator') {
    out.vacc = { charges: Math.floor(m.charge * 4 + 1e-6), resist: m.resist }
    const f = x!.meta.available.cond ? flagsAt(x!, row.p, tick) : 0
    if (f & HL.VACC_UBER) {
      out.state = 'ACTIVE'
      out.secondsLeft = Math.max(0, VACC_RESIST_SECONDS - (tick - vaccPopTick(demo, x!, row.p, tick)) * x!.meta.intervalPerTick)
    } else out.state = out.vacc.charges > 0 ? 'READY' : 'BUILDING'
  } else if (m && m.releasing) {
    out.state = 'ACTIVE'
    out.secondsLeft = m.charge * UBER_RELEASE_SECONDS
  } else {
    out.state = out.charge >= 1 - 1e-6 ? 'READY' : 'BUILDING'
  }
  return out
}

// ─── snapshot ──────────────────────────────────────────────────────────────────

export function hudTickOf(renderTick: number, playing: boolean): number {
  return playing ? renderTick - (renderTick % HUD_TICK_STEP) : renderTick
}

/**
 * The snapshot at `tick`, a pure function of its inputs. `prev` only lends its unchanged row objects (same
 * values, same object) so memoized rows skip re-rendering.
 */
/** What MedicPanel draws from a row: its charge in whole percent, state, seconds left to a tenth and "popped" in seconds. */
function medicSig(m: MedicRow): string {
  return [
    m.entityId, m.name, m.team, m.alive, m.respawn, m.known, m.type, m.typeName, m.typeLetter, Math.floor(m.charge * 100 + 1e-6), m.state,
    m.secondsLeft !== null ? m.secondsLeft.toFixed(1) : '', m.vacc ? `${m.vacc.charges}:${m.vacc.resist}` : '', m.advantage,
    m.lastUberAgo !== null ? Math.floor(m.lastUberAgo) : '',
  ].join('|')
}

export function computeHudSnapshot(
  demo: AsyncParser,
  x: HighlanderExtras | undefined,
  meta: MapMeta | null,
  tick: number,
  prev?: HudSnapshot | null,
  /** The rows' hover text: only the probes want it for every row (the row asks for its own on hover, hudRowTitleNow) */
  titles = true
): HudSnapshot {
  const ipt = demo.intervalPerTick || 0.015
  const prevRows = new Map<number, { row: HudRow; sig: string }>()
  if (prev) for (const r of [...prev.rows.blue, ...prev.rows.red]) prevRows.set(r.entityId, { row: r, sig: rowSig(r) })

  // Nobody respawns between a round win and the restart (CTeamplayRoundBasedRules::CheckRespawnWaves does not run
  // then), but m_flNextRespawnTime keeps its wave time. The base value, the tick the player is really alive again,
  // counts to the restart, and is null after the last win.
  const roundWon = !!x && rulesAt(x, tick)?.roundState === ROUND_STATE.TEAM_WIN

  const blue: HudRow[] = []
  const red: HudRow[] = []
  const baseCharges = new Map<number, number | null>()
  for (const player of demo.getPlayersAtTick(tick)) {
    if (!player.connected || (player.teamId !== 2 && player.teamId !== 3)) continue
    const entityId = player.user.entityId
    const p = demo.playerIndexOfEntity(entityId)
    const alive = player.health > 0
    let respawn: number | null = null
    if (!alive) {
      const seconds = x && !roundWon && x.meta.available.resource ? respawnSecondsAt(x, p, tick) : null
      if (seconds !== null && seconds > 0) respawn = Math.ceil(seconds - 1e-6)
      else if (player.respawnTick != null) respawn = Math.max(0, Math.ceil((player.respawnTick - tick) * ipt))
    }
    baseCharges.set(entityId, player.chargeLevel)
    let row: HudRow = {
      entityId,
      p,
      name: player.user.name,
      team: player.teamId === 2 ? 'red' : 'blue',
      teamId: player.teamId,
      classId: player.classId,
      health: player.health,
      maxHealth: maxHealthOf(demo, x, p, player.classId, tick),
      alive,
      respawn,
      badges: x && p >= 0 ? badgesOf(x, p, player.classId, alive, tick, player.chargeLevel) : null,
      title: titles && p >= 0 ? titleOf(demo, x, p, player.user.name, tick) : player.user.name,
    }
    const old = prevRows.get(entityId)
    if (old && old.sig === rowSig(row)) row = old.row
    else if (old?.row.badges && row.badges && JSON.stringify(old.row.badges) === JSON.stringify(row.badges)) row.badges = old.row.badges
    ;(row.team === 'red' ? red : blue).push(row)
  }

  // medics: medic rows of each team, alive first, at most two
  const medicsOf = (rows: HudRow[]) =>
    rows
      .filter(r => r.classId === 5)
      .sort((a, b) => Number(b.alive) - Number(a.alive))
      .slice(0, 2)
      .map(r => medicRowOf(demo, x, r, baseCharges.get(r.entityId) ?? null, tick))
  const medics = { blue: medicsOf(blue), red: medicsOf(red) }
  const keepMedics = (rows: MedicRow[], old: MedicRow[] | undefined): MedicRow[] =>
    old && old.length === rows.length && rows.every((r, i) => medicSig(r) === medicSig(old[i])) ? old : rows
  const finishMedics = () => {
    medics.blue = keepMedics(medics.blue, prev?.medics.blue)
    medics.red = keepMedics(medics.red, prev?.medics.red)
  }
  const best = (rows: MedicRow[]) => rows.filter(r => r.alive).reduce<MedicRow | null>((b, r) => (!b || r.charge > b.charge ? r : b), null)
  const bluBest = best(medics.blue), redBest = best(medics.red)
  if (bluBest && redBest) {
    const diff = Math.round((bluBest.charge - redBest.charge) * 100)
    if (diff > 0) bluBest.advantage = diff
    else if (diff < 0) redBest.advantage = -diff
  }
  if (x) {
    // Each medic's own latest uber at or before the tick, counted only from the current round's start: the stopwatch
    // side swap, round restarts and substitutes never carry another medic's or the previous round's uber over.
    const index = scoreIndex(demo, x)
    const starts = stopwatchIndex(x).roundStarts
    const nStarts = countAtOrBefore(starts, tick)
    const roundStart = nStarts > 0 ? starts[nStarts - 1] : -Infinity
    const pOf = new Map<number, number>()
    for (const r of [...blue, ...red]) pOf.set(r.entityId, r.p)
    for (const r of [...medics.blue, ...medics.red]) {
      const p = pOf.get(r.entityId) ?? -1
      const list = index.ubers[p] ?? []
      const n = countAtOrBefore(list, tick)
      const last = n > 0 ? list[n - 1] : -Infinity
      const his = last >= roundStart && Number.isFinite(last) && userAt(demo, p, last)?.steamId === userAt(demo, p, tick)?.steamId
      r.lastUberAgo = his ? (tick - last) * ipt : null
    }
  }

  finishMedics()
  const keepRows = (rows: HudRow[], old: HudRow[] | undefined): HudRow[] =>
    old && old.length === rows.length && rows.every((r, i) => r === old[i]) ? old : rows
  const mode = x ? objectiveModeOf(x, meta) : 'none'
  let scoreboard: ScoreboardView | null = null
  return {
    hudTick: tick,
    ready: !!x,
    rows: { blue: keepRows(blue, prev?.rows.blue), red: keepRows(red, prev?.rows.red) },
    medics,
    objective: x ? objectiveViewAt(x, meta, tick) : null,
    banner: x ? bannerAt(x, mode, tick) : null,
    scoreboard: () => (scoreboard ??= scoreboardAt(demo, x, tick)),
  }
}

// ─── memo + hook ───────────────────────────────────────────────────────────────

interface SnapshotMemo { demo: AsyncParser; x: HighlanderExtras | undefined; meta: MapMeta | null; tick: number; snap: HudSnapshot }

// The last snapshot per data set, keyed by the extras object when there is one, else by the demo. Either key
// belongs to one loaded demo, so a replaced demo or a replaced extras object (and the caches behind them) is
// never kept alive by this memo, even when no snapshot is computed afterwards (Highlander turned off).
const memo = new WeakMap<AsyncParser | HighlanderExtras, SnapshotMemo>()
const stats = { computes: 0, lastHudTick: -1 }

export function getHudSnapshot(demo: AsyncParser, x: HighlanderExtras | undefined, meta: MapMeta | null, hudTick: number): HudSnapshot {
  const key = x ?? demo
  const last = memo.get(key)
  const same = !!last && last.demo === demo && last.x === x
  if (same && last.meta === meta && last.tick === hudTick) return last.snap
  const snap = computeHudSnapshot(demo, x, meta, hudTick, same ? last.snap : null, false)
  memo.set(key, { demo, x, meta, tick: hudTick, snap })
  stats.computes++
  stats.lastHudTick = hudTick
  return snap
}

/** { computes, lastHudTick } for the `hud.snapshotStats` probe. */
export function hudSnapshotStats(): { computes: number; lastHudTick: number } {
  return { ...stats }
}

/** The map-meta of the loaded demo's map (null while loading or absent). */
export function useDemoMapMeta(): MapMeta | null {
  const map = useInstance(s => s.parsedDemo?.header?.map ?? '')
  return useMapMeta(map)
}

/**
 * A value derived from the shared snapshot and the render tick. The selector runs on every tick; the widget renders only
 * when the value changes, so a HUD number that holds still costs no React work (react-perf). `pick` must be cheap: one
 * snapshot is computed per hudTick, whoever asks first.
 */
export function useHudSelect<T>(pick: (snap: HudSnapshot | null, renderTick: number) => T, isEqual?: (a: T, b: T) => boolean): T {
  const demo = useInstance(s => s.parsedDemo)
  const x = useExtras()
  const meta = useDemoMapMeta()
  return useStoreValue((state: StoreState) => {
    const renderTick = renderTickOf(state.playback.tick)
    const snap = demo ? getHudSnapshot(demo, x, meta, hudTickOf(renderTick, state.playback.playing)) : null
    return pick(snap, renderTick)
  }, isEqual)
}

/** Compares by JSON: the snapshot's views hold display values, so equal JSON draws the same. */
export const jsonEqual = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** The shared snapshot at the store's hudTick, null without a demo: renders on every hudTick. */
export function useHudSnapshot(): HudSnapshot | null {
  return useHudSelect(snap => snap)
}
