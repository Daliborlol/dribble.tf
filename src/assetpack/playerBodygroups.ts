// Body groups that items switch on a player model, as TF2's CEconEntity::UpdateBodygroups does: the Gunslinger's robot
// hand, the arrows of the bows, and the stock parts that give way to an item's own model (the backpack under the
// Thermal Thruster, the Quick-Fix and the Vaccinator, heavy's hands in his gloves). Which item switches what comes from
// items.json, the parts themselves are in the class model.

import type { Object3D } from 'three'

import { bodygroupItems } from '@highlander/items'

import type { PackModelItem } from './models'
import { thirdPersonModels } from './thirdPerson'

/** One model of a switched body group on a copy. */
export interface BodygroupPart {
  group: string
  model: number
  node: Object3D
}

/** Indices of the body groups of `classKey`'s model that an item can switch. */
export function playerBodygroups(info: PackModelItem, classKey: string): Set<number> {
  const names = new Set<string>()
  for (const { def, itemClass, classes, bodygroups } of bodygroupItems()) {
    if (!classes.includes(classKey)) continue
    // a wearable only hides what it replaces, so one the pack has no model for (demoman's boots) switches nothing
    if (itemClass.startsWith('tf_wearable') && !thirdPersonModels(classKey, def).wearable) continue
    for (const name of Object.keys(bodygroups!)) names.add(name)
  }
  return new Set((info.bodygroups ?? []).flatMap((group, index) => (names.has(group.name) ? [index] : [])))
}

/** The parts of a copy that models.ts keeps apart for these switches (`userData.itemBodygroup`). */
export function bodygroupParts(copy: Object3D, info: PackModelItem): BodygroupPart[] {
  const parts: BodygroupPart[] = []
  copy.traverse(node => {
    const { itemBodygroup, sourceBodyPart, sourceModel } = node.userData
    if (itemBodygroup) parts.push({ group: info.bodygroups![sourceBodyPart].name, model: sourceModel, node })
  })
  return parts
}

/**
 * Shows the parts that `weaponDef` (held) and `loadoutDefs` (comma separated) ask for, the default ones elsewhere.
 * `drawn` holds the keys of the weapon and wearable models on the body now.
 */
export function showBodygroups(
  parts: BodygroupPart[],
  classKey: string,
  weaponDef: number,
  loadoutDefs: string,
  drawn: Set<string>
): void {
  const carried = loadoutDefs.split(',').map(Number)
  const shown: Record<string, number> = {}
  for (const { def, classes, bodygroups, bodygroupsHeldOnly } of bodygroupItems()) {
    const held = def === weaponDef
    if (!classes.includes(classKey) || !(held || (!bodygroupsHeldOnly && carried.includes(def)))) continue
    // a switch that only hides a part waits until the model that takes its place is drawn (it may load or have failed)
    const { weapon, wearable } = thirdPersonModels(classKey, def)
    const adds = parts.some(({ group, model }) => bodygroups![group] === model)
    const replaced = (!!wearable && drawn.has(wearable)) || (held && !!weapon && drawn.has(weapon))
    if (adds || replaced) Object.assign(shown, bodygroups)
  }
  for (const { group, model, node } of parts) node.visible = model === (shown[group] ?? 0)
}
