import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_TILE_FRAME_BUDGET_MS, MIN_TILE_FRAME_BUDGET_MS, parseTileFrameBudgetMs, selectTileFrameBudgetMs } from '../src/tile-frame-budget.mjs'

test('tile frame budget bounds stay wide enough for any refresh rate pin', () => {
  assert.equal(MIN_TILE_FRAME_BUDGET_MS, 1)
  assert.equal(MAX_TILE_FRAME_BUDGET_MS, 34)
})

test('auto and unset keep the refresh-rate-derived budget', () => {
  assert.equal(parseTileFrameBudgetMs(undefined), undefined)
  assert.equal(parseTileFrameBudgetMs('auto'), undefined)
  assert.equal(selectTileFrameBudgetMs('auto'), undefined)
})

test('a pinned budget accepts only the strict decimal integer range', () => {
  for (const value of ['1', '8', '16', '34']) assert.equal(parseTileFrameBudgetMs(value), Number(value))
})

test('malformed or out-of-range values fail closed instead of clamping', () => {
  for (const value of ['', '0', '35', '034', '+8', '-8', '8.0', '1e1', ' 8', '8 ', 'auto ', 'on', 8, null, true])
    assert.throws(() => parseTileFrameBudgetMs(value), /CORE_TILE_FRAME_BUDGET_MS.*1.*34/, String(value))
})
