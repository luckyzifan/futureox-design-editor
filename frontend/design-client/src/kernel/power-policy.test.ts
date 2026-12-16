import { expect, test } from 'vitest'
import {
  AC_POWER_BUDGETS,
  BATTERY_POWER_BUDGETS,
  MAX_CANCELLATION_POLL_MS,
  MIN_CANCELLATION_POLL_MS,
  UNKNOWN_POWER,
  cancellationPollIntervalMs,
  hoverRefreshDelayMs,
  maintenanceDelayMs,
  optionalPrefetchBatchLimit,
  powerBudgets,
  sanitizePowerSnapshot,
  type PowerSnapshot,
} from './power-policy'

const AC: PowerSnapshot = { state: 'ac', adaptive: true }
const UNKNOWN: PowerSnapshot = { state: 'unknown', adaptive: true }
const BATTERY: PowerSnapshot = { state: 'battery', adaptive: true }

test('AC and unknown hosts keep every current budget exactly', () => {
  for (const snapshot of [AC, UNKNOWN, undefined, null]) {
    expect(powerBudgets(snapshot)).toBe(AC_POWER_BUDGETS)
    expect(hoverRefreshDelayMs(snapshot)).toBe(32)
    expect(maintenanceDelayMs(snapshot)).toBe(250)
    expect(cancellationPollIntervalMs(snapshot)).toBe(4)
    for (const limit of [1, 2, 8]) expect(optionalPrefetchBatchLimit(limit, snapshot)).toBe(limit)
  }
})

test('battery lowers prefetch, background raster and refresh budgets to bounded scalars', () => {
  expect(powerBudgets(BATTERY)).toBe(BATTERY_POWER_BUDGETS)
  expect(hoverRefreshDelayMs(BATTERY)).toBe(64)
  expect(maintenanceDelayMs(BATTERY)).toBe(500)
  expect(cancellationPollIntervalMs(BATTERY)).toBe(16)
  expect(optionalPrefetchBatchLimit(8, BATTERY)).toBe(2)
  expect(optionalPrefetchBatchLimit(2, BATTERY)).toBe(2)
  expect(optionalPrefetchBatchLimit(1, BATTERY)).toBe(1)
  for (const budget of Object.values(BATTERY_POWER_BUDGETS)) {
    if (Number.isFinite(budget)) expect(budget).toBeGreaterThan(0)
  }
  expect(cancellationPollIntervalMs(BATTERY)).toBeGreaterThanOrEqual(MIN_CANCELLATION_POLL_MS)
  expect(cancellationPollIntervalMs(BATTERY)).toBeLessThanOrEqual(MAX_CANCELLATION_POLL_MS)
})

test('the host switch off restores AC behavior even when the host reports battery', () => {
  const disabled: PowerSnapshot = { state: 'battery', adaptive: false }
  expect(powerBudgets(disabled)).toBe(AC_POWER_BUDGETS)
  expect(hoverRefreshDelayMs(disabled)).toBe(32)
  expect(maintenanceDelayMs(disabled)).toBe(250)
  expect(cancellationPollIntervalMs(disabled)).toBe(4)
  expect(optionalPrefetchBatchLimit(8, disabled)).toBe(8)
})

test('just the host refresh interval changes the fixed wall-clock budgets above 60 Hz', () => {
  expect(hoverRefreshDelayMs(AC, 60)).toBe(32)
  expect(hoverRefreshDelayMs(AC, 120)).toBe(17)
  expect(hoverRefreshDelayMs(AC, 144)).toBe(14)
  expect(hoverRefreshDelayMs(BATTERY, 120)).toBe(34)
  expect(maintenanceDelayMs(AC, 60)).toBe(250)
  expect(maintenanceDelayMs(AC, 120)).toBe(125)
  expect(maintenanceDelayMs(BATTERY, 120)).toBe(250)
  expect(maintenanceDelayMs(BATTERY, 144)).toBe(209)
  // Fractional high-refresh rates follow the same frame-count derivation.
  expect(hoverRefreshDelayMs(AC, 119.88)).toBe(17)
  expect(maintenanceDelayMs(AC, 119.88)).toBe(126)
  expect(hoverRefreshDelayMs(BATTERY, 119.88)).toBe(34)
  expect(maintenanceDelayMs(BATTERY, 119.88)).toBe(251)
  // Rates at or below 60 Hz keep the wall-clock defaults.
  expect(hoverRefreshDelayMs(AC, 59.94)).toBe(32)
  expect(maintenanceDelayMs(AC, 59.94)).toBe(250)
  // Malformed host data keeps the exact product constants.
  for (const hz of [0, -1, 0.999, 1000.001, 1001, 119.8801, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    expect(hoverRefreshDelayMs(AC, hz)).toBe(32)
    expect(maintenanceDelayMs(AC, hz)).toBe(250)
  }
})

test('the optional prefetch cap never leaves the kernel 1..8 batch range', () => {
  expect(optionalPrefetchBatchLimit(0, BATTERY)).toBe(1)
  expect(optionalPrefetchBatchLimit(-1, AC)).toBe(1)
  expect(optionalPrefetchBatchLimit(9, AC)).toBe(8)
  expect(optionalPrefetchBatchLimit(Number.NaN, BATTERY)).toBe(1)
  expect(optionalPrefetchBatchLimit(1.5, BATTERY)).toBe(1)
})

test('only fixed own-data host snapshots are accepted; everything else stays unknown', () => {
  expect(sanitizePowerSnapshot({ version: 1, state: 'battery', adaptive: true })).toEqual(BATTERY)
  expect(sanitizePowerSnapshot({ state: 'ac', adaptive: false })).toEqual({ state: 'ac', adaptive: false })
  expect(sanitizePowerSnapshot({ state: 'unknown', adaptive: true })).toBe(UNKNOWN_POWER)
  for (const value of [null, undefined, 0, 'battery', [], { state: 'charging', adaptive: true },
    { state: 'battery' }, { state: 'battery', adaptive: 1 }, { adaptive: true },
    Object.assign(Object.create({ state: 'battery', adaptive: true }), {})])
    expect(sanitizePowerSnapshot(value)).toBe(UNKNOWN_POWER)
  const throwing = { get state(): string { throw new Error('trap') } }
  expect(sanitizePowerSnapshot(throwing)).toBe(UNKNOWN_POWER)
})
