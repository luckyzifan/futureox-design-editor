/** Repeated camera frames of one navigation sample reuse already published
 * preview/resident tiles. Touch again only when the sample or tile set changed
 * so a repeated frame does not force another identical same-camera composite. */
export type NavigationReuseStamp = { contract?: object; key?: string; sample?: number; keys: string[] }

export function reuseNavigationTiles<T extends { key: string }>(
  stamp: NavigationReuseStamp,
  admission: { contract?: object; key?: string; active: boolean },
  contract: object,
  key: string,
  sample: number | undefined,
  tiles: T[],
  owned: (key: string) => unknown,
  touch: (tiles: T[]) => void,
) {
  admission.contract = contract; admission.key = key; admission.active = true
  if (stamp.contract === contract && stamp.key === key && stamp.sample === sample &&
      stamp.keys.length === tiles.length &&
      tiles.every((tile, index) => stamp.keys[index] === tile.key && owned(tile.key) === tile)) return false
  stamp.contract = contract; stamp.key = key; stamp.sample = sample
  stamp.keys = tiles.map(tile => tile.key)
  touch(tiles)
  return true
}
