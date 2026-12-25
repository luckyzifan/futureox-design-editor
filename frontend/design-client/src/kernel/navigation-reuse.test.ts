import { expect, test } from 'vitest'
import { reuseNavigationTiles, type NavigationReuseStamp } from './navigation-reuse'

test('one navigation sample touches reused tiles once and retouches on sample or tile changes', () => {
  const stamp: NavigationReuseStamp = { keys: [] }
  const admission = { active: false as boolean, contract: undefined as object | undefined, key: undefined as string | undefined }
  const tiles = [{ key: 'preview-a' }, { key: 'preview-b' }]
  const owned = new Map(tiles.map(tile => [tile.key, tile]))
  const touches: string[][] = []
  const touch = (reused: { key: string }[]) => { touches.push(reused.map(tile => tile.key)) }
  const contract = {}
  const call = (sample: number, list = tiles, contractValue = contract) =>
    reuseNavigationTiles(stamp, admission, contractValue, 'navigation-preview', sample, list,
      key => owned.get(key), touch)

  expect(call(1)).toBe(true)
  expect(admission).toEqual({ active: true, contract, key: 'navigation-preview' })
  expect(touches).toEqual([['preview-a', 'preview-b']])

  expect(call(1)).toBe(false)
  expect(touches).toHaveLength(1)

  expect(call(2)).toBe(true)
  expect(touches).toHaveLength(2)

  expect(call(2, [{ key: 'preview-a' }])).toBe(true)
  expect(touches.at(-1)).toEqual(['preview-a'])

  owned.delete('preview-a')
  expect(call(2, [{ key: 'preview-a' }])).toBe(true)
  expect(call(2, [{ key: 'preview-a' }], {})).toBe(true)
})
