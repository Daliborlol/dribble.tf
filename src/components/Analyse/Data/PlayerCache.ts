import { UserInfo, Vector } from './Types'

import { PositionCache } from './PositionCache'
import { ViewAnglesCache } from './ViewAnglesCache'
import { PlayerMetaCache } from './PlayerMetaCache'
import { HealthCache } from './HealthCache'
import { SparseDataCache } from './SparseDataCache'

export class CachedPlayer {
  position!: Vector
  viewAngles!: Vector
  user!: UserInfo
  health!: number
  teamId!: number
  classId!: number
  team!: string
  connected!: number
  chargeLevel!: number | null
  healTarget!: number | null
  respawnTick!: number | null
}

export class PlayerCache {
  tickCount: number
  positionCache: PositionCache
  healthCache: HealthCache
  metaCache: PlayerMetaCache
  viewAnglesCache: ViewAnglesCache
  uberCache: SparseDataCache
  healTargetCache: SparseDataCache
  connectedCache: SparseDataCache
  duckCache: SparseDataCache
  /** Last answer of getRespawnTick per player: it holds for every health bucket in [from, until). */
  respawnMemo: ({ from: number; until: number; tick: number | null } | undefined)[] = []

  constructor(tickCount: number, positionOffset: Vector) {
    this.tickCount = tickCount
    this.positionCache = new PositionCache(tickCount, positionOffset)
    this.healthCache = new HealthCache(tickCount)
    this.metaCache = new PlayerMetaCache(tickCount)
    this.viewAnglesCache = new ViewAnglesCache(tickCount)
    this.uberCache = new SparseDataCache(tickCount, 1, 8, 4)
    this.healTargetCache = new SparseDataCache(tickCount, 1, 8, 4)
    this.connectedCache = new SparseDataCache(tickCount, 1, 8, 4)
    this.duckCache = new SparseDataCache(tickCount, 1, 8, 0)
  }

  /** bit0 FL_DUCKING, bit1 FL_ANIMDUCKING; 0 without data. Not part of getPlayer (it runs 38x per tick). */
  getDuck(playerId: number, tick: number): number {
    return this.duckCache.get(playerId, tick) || 0
  }

  getRespawnTick(playerId: number, tick: number): number | null {
    const sparse = this.healthCache.sparse
    const bucket = tick >> sparse
    const memo = this.respawnMemo[playerId]
    if (memo && bucket >= memo.from && bucket < memo.until) return memo.tick

    const data = this.healthCache.data[playerId]
    if (!data) return null

    let next = bucket + 1
    while (next < data.length && !(data[next] > 0)) next++
    const found = next < data.length
    const respawnTick = found ? next << sparse : null
    this.respawnMemo[playerId] = { from: bucket, until: found ? next : Infinity, tick: respawnTick }
    return respawnTick
  }

  getPlayer(tick: number, playerId: number, user: UserInfo): CachedPlayer {
    const meta = this.metaCache.getMeta(playerId, tick)
    const team = meta.teamId === 2 ? 'red' : meta.teamId === 3 ? 'blue' : ''
    const health = this.healthCache.get(playerId, tick)
    return {
      position: this.positionCache.getPosition(playerId, tick),
      viewAngles: this.viewAnglesCache.getAngles(playerId, tick),
      user: user,
      health,
      teamId: meta.teamId,
      classId: meta.classId,
      team: team,
      connected: this.connectedCache.get(playerId, tick),
      chargeLevel: this.uberCache.getOrNull(playerId, tick),
      healTarget: this.healTargetCache.getOrNull(playerId, tick),
      respawnTick: health === 0 ? this.getRespawnTick(playerId, tick) : null,
    }
  }

  static rehydrate(data: PlayerCache) {
    PositionCache.rehydrate(data.positionCache)
    ViewAnglesCache.rehydrate(data.viewAnglesCache)
    HealthCache.rehydrate(data.healthCache)
    PlayerMetaCache.rehydrate(data.metaCache)
    SparseDataCache.rehydrate(data.uberCache)
    SparseDataCache.rehydrate(data.healTargetCache)
    SparseDataCache.rehydrate(data.connectedCache)
    SparseDataCache.rehydrate(data.duckCache)

    data.respawnMemo = []
    Object.setPrototypeOf(data, PlayerCache.prototype)
  }
}
