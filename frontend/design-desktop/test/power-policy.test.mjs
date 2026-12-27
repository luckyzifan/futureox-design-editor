import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  POWER_POLICY_ENV,
  createPowerHost,
  initialPowerState,
  parsePowerPolicy,
  powerSnapshot,
} from '../src/power-policy.mjs'

test('power policy switch is opt-in and rejects unknown values', () => {
  assert.equal(parsePowerPolicy(undefined), 'off')
  for (const value of ['auto', 'on']) assert.equal(parsePowerPolicy(value), 'auto')
  assert.equal(parsePowerPolicy('off'), 'off')
  for (const value of ['', 'AUTO', 'Auto', ' off', 'off ', 'OFF', 'disabled', 'high', '0', '1', null, 1, true, {}, []])
    assert.throws(() => parsePowerPolicy(value), new RegExp(`${POWER_POLICY_ENV} must be auto, on or off`))
})

test('snapshots carry the fixed shape, a bounded state and the host switch', () => {
  assert.deepEqual(powerSnapshot('ac'), { version: 1, state: 'ac', adaptive: true })
  assert.deepEqual(powerSnapshot('battery'), { version: 1, state: 'battery', adaptive: true })
  assert.deepEqual(powerSnapshot('unknown', 'off'), { version: 1, state: 'unknown', adaptive: false })
  assert.equal(Object.isFrozen(powerSnapshot('battery', 'auto')), true)
  for (const value of ['charging', '', 'BATTERY', null, 0, {}])
    assert.throws(() => powerSnapshot(value), /Invalid power state/)
})

test('the launch probe degrades to unknown on missing or throwing platform data', () => {
  assert.equal(initialPowerState({ isOnBatteryPower: () => true }), 'battery')
  assert.equal(initialPowerState({ isOnBatteryPower: () => false }), 'ac')
  assert.equal(initialPowerState({ isOnBatteryPower: () => 'yes' }), 'unknown')
  assert.equal(initialPowerState({ isOnBatteryPower: () => { throw new Error('not ready') } }), 'unknown')
  assert.equal(initialPowerState({}), 'unknown')
  assert.equal(initialPowerState(undefined), 'unknown')
  assert.equal(initialPowerState(new EventEmitter()), 'unknown')
})

test('on-battery/on-ac events forward only real transitions and dispose stops them', () => {
  const monitor = new EventEmitter()
  monitor.isOnBatteryPower = () => false
  const sent = []
  const host = createPowerHost({ powerMonitor: monitor, policy: 'auto', send: value => sent.push(value) })
  assert.deepEqual(host.snapshot(), { version: 1, state: 'ac', adaptive: true })
  monitor.emit('on-battery')
  monitor.emit('on-battery')
  assert.deepEqual(sent, [{ version: 1, state: 'battery', adaptive: true }])
  monitor.emit('on-ac')
  assert.deepEqual(sent.at(-1), { version: 1, state: 'ac', adaptive: true })
  assert.equal(sent.length, 2)
  host.dispose()
  host.dispose()
  monitor.emit('on-battery')
  assert.equal(sent.length, 2)
  assert.equal(monitor.listenerCount('on-battery'), 0)
  assert.equal(monitor.listenerCount('on-ac'), 0)
})

test('Windows rechecks power after sleep or unlock without widening a known battery budget on probe failure', () => {
  const monitor = new EventEmitter(), sent = []
  let battery = false
  monitor.isOnBatteryPower = () => battery
  const host = createPowerHost({ powerMonitor: monitor, policy: 'auto', send: v => sent.push(v.state) })
  battery = true
  host.refresh()
  host.refresh()
  monitor.isOnBatteryPower = () => { throw Error('probe unavailable') }
  host.refresh()
  assert.deepEqual(sent, ['battery'])
  assert.equal(host.snapshot().state, 'battery')
  monitor.isOnBatteryPower = () => false
  host.refresh()
  assert.deepEqual(sent, ['battery', 'ac'])
  host.dispose()
  monitor.isOnBatteryPower = () => true
  host.refresh()
  assert.deepEqual(sent, ['battery', 'ac'])
})

test('the host switch off keeps reporting battery but marks budgets non-adaptive', () => {
  const monitor = new EventEmitter()
  monitor.isOnBatteryPower = () => true
  const sent = []
  const host = createPowerHost({ powerMonitor: monitor, policy: 'off', send: value => sent.push(value) })
  assert.deepEqual(host.snapshot(), { version: 1, state: 'battery', adaptive: false })
  monitor.emit('on-ac')
  assert.deepEqual(sent, [{ version: 1, state: 'ac', adaptive: false }])
  host.dispose()
})

test('an invalid host switch fails closed instead of silently choosing a mode', () => {
  assert.throws(() => createPowerHost({ powerMonitor: new EventEmitter(), policy: 'maximum', send: () => {} }),
    /CORE_POWER_POLICY must be auto, on or off/)
})
