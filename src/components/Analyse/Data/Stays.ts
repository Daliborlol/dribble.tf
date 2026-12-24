import type { AsyncParser } from './AsyncParser'
import type { UserInfo } from './Types'

/**
 * A player's time in a slot (player index p, entity id), from his connection until the next one there. A substitute
 * takes over the slot of the player who left, and a player who drops out mostly gets his old one back.
 */
export interface Stay {
  p: number
  from: number
  /** The first tick of the next stay in the slot, Infinity for the last one. */
  to: number
  user: UserInfo
  /**
   * Every stay of this player in tick order, this one included: more than one after a reconnect. All of them hold the
   * same array, so two stays are one player's when their `all` is the same.
   */
  all: Stay[]
}

// The account in a steam id: "[U:1:123]", "STEAM_0:1:123" in old demos. Some ids have leftover bytes behind it.
const ACCOUNT = /^(\[U:1:|STEAM_\d:[01]:)[1-9]\d*/

/**
 * What tells one player from another. Bots all have the id "BOT", and a server without Steam gives everybody the same
 * one ("STEAM_ID_LAN", "STEAM_ID_PENDING"): those are one player only under the same name in the same slot.
 */
const playerKey = ({ steamId, entityId, name }: UserInfo): string =>
  ACCOUNT.exec(steamId)?.[0] ?? `${steamId}:${entityId}:${name}`

const cache = new WeakMap<AsyncParser, Stay[][]>()

const stayIn = (stays: Stay[], tick: number): Stay => {
  let i = stays.length - 1
  while (i > 0 && stays[i].from > tick) i--
  return stays[i]
}

// Built once per demo from what the base parse has. The parser keeps one user per slot, the last one whose name the
// server sent; the deaths carry the user of their time. A stay without a death gets the slot's one user.
function staysOf(demo: AsyncParser): Stay[][] {
  const cached = cache.get(demo)
  if (cached) return cached

  const slots: Stay[][] = []
  const { connectedCache } = demo.playerCache
  for (const [p, { user }] of demo.entityPlayerMap) {
    const stays: Stay[] = [{ p, from: 0, to: Infinity, user, all: [] }]
    let connected = false
    let seen = false
    for (let tick = 0; tick < demo.ticks; tick += 1 << connectedCache.sparse) {
      const now = connectedCache.get(p, tick) > 0
      if (now && !connected && seen) {
        stays[stays.length - 1].to = tick
        stays.push({ p, from: tick, to: Infinity, user, all: [] })
      }
      connected = now
      seen ||= now
    }
    slots[p] = stays
  }

  for (const key in demo.deaths) {
    for (const { tick, victim, killer, assister } of demo.deaths[key]) {
      for (const ref of [victim, killer, assister]) {
        const stays = ref && slots[demo.playerIndexOfEntity(ref.user.entityId)]
        if (stays) stayIn(stays, tick).user = ref.user
      }
    }
  }

  const players = new Map<string, Stay[]>()
  for (const stay of slots.flat().sort((a, b) => a.from - b.from)) {
    const id = playerKey(stay.user)
    const all = players.get(id) ?? []
    all.push(stay)
    stay.all = all
    players.set(id, all)
  }
  cache.set(demo, slots)
  return slots
}

/** The stay in slot `p` at the tick; undefined for a slot nobody ever had. */
export function stayAt(demo: AsyncParser, p: number, tick: number): Stay | undefined {
  const stays = staysOf(demo)[p]
  return stays && stayIn(stays, tick)
}

/** Who has slot `p` at the tick. entityPlayerMap knows only the slot's last user. */
export const userAt = (demo: AsyncParser, p: number, tick: number): UserInfo | undefined => stayAt(demo, p, tick)?.user
