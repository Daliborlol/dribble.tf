import { CachedPlayer } from '@components/Analyse/Data/PlayerCache'

import { CLASS_ORDER_MAP, HEALTH_MAP } from '@constants/mappings'

/*
 * Function to sort Players based on classId descending.
 * (i.e. scout, soldier, ... , sniper, spy)
 */

export const sortPlayersByClassId = (a: CachedPlayer, b: CachedPlayer) => {
  return CLASS_ORDER_MAP[a.classId] < CLASS_ORDER_MAP[b.classId] ? -1 : 1
}

/*
 * Return health information for a given class, or for a known maximum (items can change it).
 */

export const parseClassHealth = (classId: number, health: number, maxHealth?: number | null) => {
  const current = health
  const max = maxHealth || HEALTH_MAP[classId] || 100
  const ratio = current / max
  const percentage = ratio * 100

  return { current, max, ratio, percentage }
}
