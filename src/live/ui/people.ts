import type { Person, Room } from '../shared/protocol'

//
// ─── HOW PEOPLE ARE SHOWN ───────────────────────────────────────────────────────
//

// Not in the TypeScript library this project targets, nor in older Firefox versions
const { Segmenter } = Intl as unknown as {
  Segmenter?: new () => { segment: (text: string) => Iterable<{ segment: string }> }
}

/** Whole characters as people see them: an emoji or a letter with an accent can be several code points. */
const lettersOf = (text: string): string[] =>
  Segmenter ? Array.from(new Segmenter().segment(text), ({ segment }) => segment) : Array.from(text)

/** One or two characters for the avatar: "Anna Lee" is AL, "anna" is An, a name of emoji is its first one. */
export const initialsOf = (name: string): string => {
  const words = name
    .split(' ')
    .map(lettersOf)
    .filter(({ length }) => length > 0)
  const [first = ['?'], second] = words
  if (!/^[\p{L}\p{N}]/u.test(first[0])) return first[0]
  const next = second ? second[0].toUpperCase() : first[1]
  // Wide characters fill the circle alone
  const isNarrow = (letter?: string) =>
    !!letter && /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u.test(letter)
  return first[0].toUpperCase() + (isNarrow(first[0]) && isNarrow(next) ? next : '')
}

/** Black or white, whichever is read better on the colour. */
export const inkOn = (color: string): string => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 110 ? '#000000' : '#ffffff'
}

/** What to know about someone, most important first. */
export const describePerson = (person: Person, room: Room | undefined, people: Person[]): string[] => {
  const { load, following } = person
  const followed = people.find(({ id }) => id === following)
  return [
    room?.hostId === person.id && 'Host',
    room?.driverId === person.id && 'Controls the playback',
    load.state === 'loading' && (load.progress === undefined ? 'Loading' : `Loading ${load.progress}%`),
    load.state === 'failed' && 'Has no demo',
    load.state === 'ready' && !person.synced && 'On their own',
    followed && `Follows ${followed.name}`,
    !person.canDraw && 'May not draw',
  ].filter((part): part is string => !!part)
}
