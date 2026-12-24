import { expect, test } from 'vitest'
import { residentTileChanges } from './resident-tile-ownership'
import type { CompositeTile } from './gpu/tile-compositor'

function tile(serial: number, gpuTile?: number): CompositeTile {
  return { serial, key: String(serial), gpuTile, bytes: new Uint8Array(4), x: 0, y: 0, width: 1, height: 1, zoom: 1 }
}
const first = tile(1, 10), second = tile(2, 20)
const page = (...tiles: CompositeTile[]) => tiles.map(tile => ({ tile, active: true, layer: 0 }))
const live = new Map([[1, {key:'1',gpuTile:10}], [2, {key:'2',gpuTile:20}]])

test('camera-only updates skip ownership allocation without losing duplicate clips or replacements', () => {
  expect(residentTileChanges(page(first, second), [], undefined, live)).toBeUndefined()
  expect(residentTileChanges([], undefined, undefined, new Map())).toBeUndefined()
  expect(residentTileChanges(page(first, first), [], [], live)?.serials).toEqual(new Set([1]))
  expect(residentTileChanges(page(second, first), [], [], live)?.tiles).toEqual([second, first])
  expect(residentTileChanges(page(first, tile(3,20)), [], [], live)?.handles).toEqual(new Set([10,20]))
  expect(residentTileChanges([], [], [], live)?.serials.size).toBe(0)
})

test('page notifications exclude moving and standby tiles while GPU ownership includes aliases', () => {
  const pending = tile(3), standby = tile(4, 10)
  const changes = residentTileChanges(page(first), [second, pending], [standby], live)
  expect(changes?.pageCount).toBe(1)
  expect(changes?.tiles).toEqual([first, second, pending, standby])
  expect(changes?.handles).toEqual(new Set([10,20]))
  expect(changes?.serials).toEqual(new Set([1,2,3,4]))
  expect(residentTileChanges([], undefined, [standby], live)?.tiles).toEqual([standby])
  expect([...live.keys()]).toEqual([1,2])
})
