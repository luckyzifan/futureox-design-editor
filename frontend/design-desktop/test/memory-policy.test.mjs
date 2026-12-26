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

  const large = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, total: 32 * GiB })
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

test('large host memory widens the desktop budget ceiling while constrained hosts stay conservative', () => {
  const big = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, available: 64 * GiB, total: 128 * GiB })
  assert.equal(big.rendererBudgetBytes, 16 * GiB)
  assert.equal(big.groupBudgetBytes, 24 * GiB)
  const medium = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, available: 16 * GiB, total: 32 * GiB })
  assert.equal(medium.rendererBudgetBytes, 8 * GiB)
  assert.throws(() => selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, available: 64 * GiB, total: 128 * GiB, configured: '32769' }), TypeError)
})

test('startup limits only narrow the opt-in CPU tile pool and bound aggregate headroom', () => {
  const ample = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, available: 16 * GiB, total: 32 * GiB })
  const large = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, available: 96 * GiB, total: 128 * GiB })
  assert.ok(large.rendererBudgetBytes > 8 * GiB)
  assert.equal(large.cpuTileWorkers, 8)
  assert.equal(ample.cpuTileWorkers, 8)
  assert.equal(ample.groupBudgetBytes, 8 * GiB)
  const constrained = selectMemoryGovernorPolicy({ documentMemoryBytes: 2 * GiB, total: 32 * GiB,
    available: 16 * GiB, constrained: 3 * GiB })
  assert.equal(constrained.cpuTileWorkers, 2)
  assert.equal(constrained.groupBudgetBytes, 2.25 * GiB)
  const pinned = selectMemoryGovernorPolicy({ documentMemoryBytes: 4 * GiB, configured: '512' })
  assert.equal(pinned.cpuTileWorkers, 1)
  assert.equal(pinned.groupBudgetBytes, 768 * MiB)
})

test('aggregate pressure deduplicates owned processes, preserves renderer-only protection and never exposes metrics', async t => {
  const { startDesktopMemoryGovernor } = await import('../src/memory-policy.mjs')
  const levels = [], signals = []
  let trims = 0
  const metric = (pid, type, mb, name) => ({ pid, type, name, memory: { workingSetSize: mb * 1024 } })
  const editor = process.pid + 1
  const base = [
    metric(editor, 'Tab', 200), metric(process.pid, 'Browser', 100),
    metric(editor + 1, 'GPU', 100), metric(editor + 1, 'GPU', 100),
    metric(editor + 2, 'Utility', 200, 'design-prepare'),
    metric(editor + 3, 'Utility', 1000, 'unrelated'), metric(editor + 4, 'Tab', 1000),
    metric(editor + 5, 'Browser', 1000),
  ]
  let snapshot = base
  const app = { getAppMetrics: () => snapshot }
  const window = { isDestroyed: () => false,
    webContents: { getOSProcessId: () => editor, send: (...args) => signals.push(args) } }
  const governor = startDesktopMemoryGovernor(app, window, selectMemoryGovernorPolicy({ documentMemoryBytes: 256 * MiB }),
    { pressure: level => levels.push(level) }, { clearRememberedScenes: () => trims++ })
  t.after(() => governor.stop())
  assert.equal(governor.sample(), undefined)
  snapshot = [...base, metric(editor + 6, 'Utility', 100, 'design-prepare')]
  assert.equal(governor.sample(), 'elevated')
  snapshot = [...base, metric(editor + 6, 'Utility', 200, 'design-prepare')]
  assert.equal(governor.sample(), 'over')
  assert.equal(governor.sample(), undefined)
  snapshot = []
  assert.equal(governor.sample(), undefined)
  snapshot = base
  assert.equal(governor.sample(), undefined)
  snapshot = [metric(editor, 'Tab', 512)]
  assert.equal(governor.sample(), 'over')
  assert.deepEqual(levels, ['none', 'elevated', 'over', 'over', 'none', 'over'])
  assert.deepEqual(signals, ['elevated', 'over', 'over'].map(level => ['design-desktop:memory-pressure', { level }]))
  assert.equal(trims, 3)
})

test('a constrained process never budgets more for the renderer than for all processes', () => {
  const input = { documentMemoryBytes: 2 * GiB, total: 32 * GiB, available: 4 * GiB, constrained: GiB }
  const policy = selectMemoryGovernorPolicy(input)
  assert.equal(policy.groupBudgetBytes, 768 * MiB)
  assert.equal(policy.rendererBudgetBytes, policy.groupBudgetBytes)
  assert.throws(() => selectMemoryGovernorPolicy({ ...input, configured: '1024' }), TypeError)
  const tiny = selectMemoryGovernorPolicy({ ...input, constrained: 384 * MiB })
  assert.ok(tiny.rendererBudgetBytes <= tiny.groupBudgetBytes && tiny.groupBudgetBytes <= 384 * MiB)
})
