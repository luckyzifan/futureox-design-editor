import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_MEMORY_SAMPLE_INTERVAL_MS,
  DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS,
  MAX_DESKTOP_MEMORY_BUDGET_MIB,
  MIN_DESKTOP_MEMORY_BUDGET_MIB,
  createMemoryGovernor,
  rendererWorkingSetBytes,
  selectMemoryGovernorPolicy,
} from '../src/memory-policy.mjs'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const KB = 1024

test('renderer budget derives from the trusted document allowance', () => {
  const small = selectMemoryGovernorPolicy({ documentMemoryBytes: 512 * MiB })
  assert.equal(small.rendererBudgetBytes, GiB)
  assert.equal(small.sampleIntervalMs, DEFAULT_MEMORY_SAMPLE_INTERVAL_MS)
  assert.equal(small.signalCooldownMs, DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS)
  assert.equal(Object.isFrozen(small), true)

  const large = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB })
  assert.equal(large.rendererBudgetBytes, MAX_DESKTOP_MEMORY_BUDGET_MIB * MiB)

  const narrowed = selectMemoryGovernorPolicy({ documentMemoryBytes: 512 * MiB, configured: '512' })
  assert.equal(narrowed.rendererBudgetBytes, MIN_DESKTOP_MEMORY_BUDGET_MIB * MiB)

  const defaulted = selectMemoryGovernorPolicy({ documentMemoryBytes: 512 * MiB, configured: '' })
  assert.equal(defaulted.rendererBudgetBytes, GiB)
})

test('invalid trusted input fails closed', () => {
  for (const documentMemoryBytes of [undefined, 0, MiB - 1, 4 * GiB + 1, 1.5, '536870912']) {
    assert.throws(() => selectMemoryGovernorPolicy({ documentMemoryBytes }), TypeError, String(documentMemoryBytes))
  }
  for (const configured of ['511', '1025', 'abc', '512.0', ' 512']) {
    assert.throws(() => selectMemoryGovernorPolicy({ documentMemoryBytes: 512 * MiB, configured }), TypeError, configured)
  }
})

test('only the exact editor renderer tab is measured', () => {
  const metrics = [
    { pid: 7, type: 'Tab', memory: { workingSetSize: 1000 } },
    { pid: 7, type: 'Tab', memory: { workingSetSize: 500 } },
    { pid: 8, type: 'Tab', memory: { workingSetSize: 4096 } },
    { pid: 7, type: 'GPU', memory: { workingSetSize: 8192 } },
    { pid: 7, type: 'Utility', memory: { workingSetSize: 8192 } },
  ]
  assert.equal(rendererWorkingSetBytes(metrics, 7), 1500 * KB)
  assert.equal(rendererWorkingSetBytes(metrics, 9), undefined)
  assert.equal(rendererWorkingSetBytes([], 7), undefined)
  assert.equal(rendererWorkingSetBytes(undefined, 7), undefined)
  assert.equal(rendererWorkingSetBytes(metrics, 0), undefined)
  assert.equal(rendererWorkingSetBytes(metrics, 1.5), undefined)
  for (const workingSetSize of [0, -1, 1.5, '1024', Number.MAX_SAFE_INTEGER]) {
    assert.equal(rendererWorkingSetBytes([{ pid: 7, type: 'Tab', memory: { workingSetSize } }], 7), undefined, String(workingSetSize))
  }
  assert.equal(rendererWorkingSetBytes(new Array(513).fill({ pid: 7, type: 'Tab', memory: { workingSetSize: 1 } }), 7), undefined)
})

function governorHarness({ policy, now } = {}) {
  const events = []
  let workingSet = 100 * MiB
  let clock = 0
  const governor = createMemoryGovernor({
    policy: policy ?? { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 15000, signalCooldownMs: 30000 },
    metrics: () => [{ pid: 7, type: 'Tab', memory: { workingSetSize: workingSet / KB } }],
    processId: () => 7,
    notify: event => events.push(event.level),
    now: now ?? (() => clock),
  })
  return {
    governor,
    events,
    setWorkingSet(bytes) { workingSet = bytes },
    setClock(value) { clock = value },
    status: () => governor.status(),
  }
}

test('pressure crosses elevated at 80% and over at 100% with a bounded repeat window', () => {
  const h = governorHarness()
  assert.equal(h.governor.sample(), undefined)
  h.setWorkingSet(420 * MiB)
  assert.equal(h.governor.sample(), 'elevated')
  h.setClock(1000)
  h.setWorkingSet(450 * MiB)
  assert.equal(h.governor.sample(), undefined)
  h.setClock(31000)
  assert.equal(h.governor.sample(), 'elevated')
  h.setClock(32000)
  h.setWorkingSet(520 * MiB)
  assert.equal(h.governor.sample(), 'over')
  h.setClock(33000)
  h.setWorkingSet(100 * MiB)
  assert.equal(h.governor.sample(), undefined)
  assert.equal(h.status().level, 'none')
  h.setClock(34000)
  h.setWorkingSet(420 * MiB)
  assert.equal(h.governor.sample(), 'elevated')
  assert.deepEqual(h.events, ['elevated', 'elevated', 'over', 'elevated'])
  assert.equal(h.status().samples, 7)
  assert.equal(h.status().signals, 4)
})

test('a malformed or failing sample is contained', () => {
  let metricsThrow = true
  let notifyThrows = false
  const events = []
  const governor = createMemoryGovernor({
    policy: { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 15000, signalCooldownMs: 30000 },
    metrics: () => {
      if (metricsThrow) throw new Error('metrics failed')
      return [{ pid: 7, type: 'Tab', memory: { workingSetSize: 520 * 1024 } }]
    },
    processId: () => 7,
    notify: event => { events.push(event.level); if (notifyThrows) throw new Error('listener failed') },
    now: () => 0,
  })
  assert.equal(governor.sample(), undefined)
  metricsThrow = false
  notifyThrows = true
  assert.equal(governor.sample(), undefined)
  assert.deepEqual(events, ['over'])
  assert.equal(governor.status().signals, 0)
  assert.equal(governor.status().level, 'none')
})

test('start and stop are idempotent and wiring is validated', () => {
  const h = governorHarness()
  assert.equal(h.governor.start(), true)
  assert.equal(h.governor.start(), false)
  assert.equal(h.governor.stop(), true)
  assert.equal(h.governor.stop(), false)

  assert.throws(() => createMemoryGovernor({ policy: { rendererBudgetBytes: 1, sampleIntervalMs: 15000, signalCooldownMs: 30000 }, metrics: () => [], processId: () => 7, notify: () => {} }), TypeError)
  assert.throws(() => createMemoryGovernor({ policy: { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 1, signalCooldownMs: 30000 }, metrics: () => [], processId: () => 7, notify: () => {} }), TypeError)
  assert.throws(() => createMemoryGovernor({ policy: { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 15000, signalCooldownMs: 1 }, metrics: () => [], processId: () => 7, notify: () => {} }), TypeError)
  assert.throws(() => createMemoryGovernor({ policy: {}, metrics: () => [], processId: () => 7, notify: () => {} }), TypeError)
  assert.throws(() => createMemoryGovernor({ policy: { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 15000, signalCooldownMs: 30000 }, processId: () => 7, notify: () => {} }), TypeError)
  assert.throws(() => createMemoryGovernor({ policy: { rendererBudgetBytes: 512 * MiB, sampleIntervalMs: 15000, signalCooldownMs: 30000 }, metrics: () => [], processId: () => 7 }), TypeError)
})
