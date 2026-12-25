import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { REGRESSION_STAGES, runRegressionSuite } from './run-regression-suite.mjs'
import { OUTPUT_LIMIT_BYTES, runBoundedCommand } from './lib/bounded-command.mjs'

function makeBufferStream() {
  let text = ''
  return {
    write(chunk) {
      text += String(chunk)
    },
    get text() {
      return text
    },
  }
}

const SAMPLE_STAGES = [
  {
    id: 'stage-static',
    boundary: 'static',
    tiers: ['fast', 'standard', 'full'],
    prerequisites: ['req/wasm.bin'],
    commands: [{ cwd: '.', cmd: 'fake-static', args: ['--check'] }],
  },
  {
    id: 'stage-e2e',
    boundary: 'electron_e2e',
    tiers: ['standard', 'full'],
    prerequisites: ['req/dist-manifest.json'],
    commands: [{ cwd: '.', cmd: 'fake-electron', args: ['--e2e'] }],
  },
]

test('run-regression-suite: --help and --list require no prerequisites and execute nothing', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let calls = 0
  const out = makeBufferStream()
  const err = makeBufferStream()

  const helpCode = await runRegressionSuite(['--help'], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: [],
    spawnImpl: () => { calls += 1; return { status: 0 } },
    stdout: out,
    stderr: err,
  })
  assert.equal(helpCode, 0)
  assert.match(out.text, /Does not install dependencies/)
  assert.equal(calls, 0)

  const listOut = makeBufferStream()
  const listCode = await runRegressionSuite(['--list'], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: [],
    spawnImpl: () => { calls += 1; return { status: 0 } },
    stdout: listOut,
    stderr: err,
  })
  assert.equal(listCode, 0)
  assert.match(listOut.text, /stage-static\tstatic/)
  assert.match(listOut.text, /stage-e2e\telectron_e2e/)
  assert.equal(calls, 0)
})

test('run-regression-suite: rejects unknown flags and missing prerequisites with exit code 2', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const unknownErr = makeBufferStream()
  const unknownCode = await runRegressionSuite(['--bogus'], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: [],
    stdout: makeBufferStream(),
    stderr: unknownErr,
  })
  assert.equal(unknownCode, 2)
  assert.match(unknownErr.text, /unknown argument/)

  const missErr = makeBufferStream()
  const missCode = await runRegressionSuite(['--tier=fast'], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: [],
    stdout: makeBufferStream(),
    stderr: missErr,
  })
  assert.equal(missCode, 2)
  assert.match(missErr.text, /missing prerequisite: req\/wasm\.bin/)
})

test('run-regression-suite: marks unselected stages NOT_RUN and detects fixture SHA-256 drift', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'req'), { recursive: true })
  await writeFile(path.join(root, 'req/wasm.bin'), 'wasm')
  await writeFile(path.join(root, 'fixture.fig'), 'immutable-bytes')
  const jsonOut = path.join(root, 'report.json')

  const okCode = await runRegressionSuite(['--tier=fast', `--json-out=${jsonOut}`], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: ['fixture.fig'],
    spawnImpl: () => ({ status: 0 }),
    stdout: makeBufferStream(),
    stderr: makeBufferStream(),
  })
  assert.equal(okCode, 0)
  const report = JSON.parse(await readFile(jsonOut, 'utf8'))
  assert.equal(report.counts.passed, 1)
  assert.equal(report.counts.notRun, 1)
  assert.equal(report.stages.find(s => s.id === 'stage-e2e').status, 'NOT_RUN')
  assert.equal(report.fixturesUnchanged, true)

  // Now simulate a buggy test mutating a guarded read-only fixture
  const driftErr = makeBufferStream()
  const driftCode = await runRegressionSuite(['--tier=fast'], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: ['fixture.fig'],
    spawnImpl: () => {
      writeFileSync(path.join(root, 'fixture.fig'), 'mutated!')
      return { status: 0 }
    },
    stdout: makeBufferStream(),
    stderr: driftErr,
  })
  assert.equal(driftCode, 1)
  assert.match(driftErr.text, /guarded read-only fixture SHA-256 drifted/)
})

test('run-regression-suite: propagates stage failure and marks subsequent stages NOT_RUN', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'req'), { recursive: true })
  await writeFile(path.join(root, 'req/wasm.bin'), 'wasm')
  await writeFile(path.join(root, 'req/dist-manifest.json'), '{}')
  const jsonOut = path.join(root, 'fail-report.json')

  const code = await runRegressionSuite(['--tier=standard', `--json-out=${jsonOut}`], {
    root,
    stages: SAMPLE_STAGES,
    guardedFixtures: [],
    spawnImpl: cmd => ({ status: cmd === 'fake-static' ? 19 : 0 }),
    stdout: makeBufferStream(),
    stderr: makeBufferStream(),
  })
  assert.equal(code, 19)
  const report = JSON.parse(await readFile(jsonOut, 'utf8'))
  assert.equal(report.overallStatus, 'FAILED')
  assert.equal(report.stages[0].status, 'FAILED')
  assert.equal(report.stages[1].status, 'NOT_RUN')
  assert.equal(report.stages[1].reason, 'aborted_after_earlier_stage_failure')
})

test('run-regression-suite: runs parallel stage commands concurrently and preserves output order', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stages = [{
    id: 'stage-parallel',
    boundary: 'parallel',
    tiers: ['fast'],
    timeoutMs: 10_000,
    parallel: true,
    commands: [
      { cwd: '.', cmd: 'first', args: ['a'] },
      { cwd: '.', cmd: 'second', args: ['b'] },
    ],
  }]
  let active = 0
  let maxActive = 0
  let release
  let timeoutId
  const bothStarted = new Promise((resolve, reject) => {
    release = resolve
    timeoutId = setTimeout(() => reject(new Error('parallel commands did not overlap')), 2000)
  })
  const seen = []
  const out = makeBufferStream()
  const err = makeBufferStream()
  let code
  try {
    code = await runRegressionSuite(['--tier=fast'], {
      root,
      stages,
      guardedFixtures: [],
      stdout: out,
      stderr: err,
      spawnImpl: async (cmd, args, options) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        seen.push({ cmd, args, captureOutput: options.captureOutput })
        if (active === 2) release()
        await bothStarted
        active -= 1
        return { status: 0, stdout: `${cmd}:out\n`, stderr: `${cmd}:err\n` }
      },
    })
  } finally {
    clearTimeout(timeoutId)
  }
  assert.equal(code, 0)
  assert.equal(maxActive, 2)
  assert.deepEqual(seen.map(row => row.cmd), ['first', 'second'])
  assert.equal(seen.every(row => row.captureOutput === true), true)
  assert.ok(out.text.includes('first:out\nsecond:out\n'))
  assert.ok(err.text.includes('first:err\nsecond:err\n'))
})

test('run-regression-suite: parallel stage reports the first failing command in declared order', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-suite-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const jsonOut = path.join(root, 'parallel-fail.json')
  const stages = [{
    id: 'stage-parallel-fail',
    boundary: 'parallel',
    tiers: ['fast'],
    timeoutMs: 10_000,
    parallel: true,
    commands: [
      { cwd: '.', cmd: 'ok', args: [] },
      { cwd: '.', cmd: 'first-failure', args: ['--check'] },
      { cwd: '.', cmd: 'second-failure', args: [] },
    ],
  }]
  const called = []
  const code = await runRegressionSuite(['--tier=fast', `--json-out=${jsonOut}`], {
    root,
    stages,
    guardedFixtures: [],
    stdout: makeBufferStream(),
    stderr: makeBufferStream(),
    spawnImpl: async cmd => {
      called.push(cmd)
      if (cmd === 'first-failure') return { status: 7, stdout: 'first out\n', stderr: 'first err\n' }
      if (cmd === 'second-failure') return { status: 9 }
      return { status: 0 }
    },
  })
  assert.equal(code, 7)
  assert.deepEqual(called, ['ok', 'first-failure', 'second-failure'])
  const report = JSON.parse(await readFile(jsonOut, 'utf8'))
  assert.equal(report.overallStatus, 'FAILED')
  assert.equal(report.stages[0].status, 'FAILED')
  assert.equal(report.stages[0].failedCommand, 'first-failure --check')
  assert.equal(report.stages[0].exitCode, 7)
})

test('runBoundedCommand captures bounded process output when requested', async () => {
  const result = await runBoundedCommand(process.execPath, ['-e', "process.stdout.write('out'); process.stderr.write('err')"], {
    timeoutMs: 5000,
    captureOutput: true,
  })
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'out')
  assert.equal(result.stderr, 'err')
})

test('all named tiers have deadlines and the fast tier needs no compiler or generated artifacts', () => {
  for (const stage of REGRESSION_STAGES) {
    assert.ok(stage.timeoutMs > 0)
    if (stage.tiers.length) assert.ok(stage.commands.every(command =>
      command.cmd !== 'cargo' && !command.args.some(arg => arg === 'build' || arg.startsWith('build:'))))
    if (stage.tiers.includes('fast')) {
      assert.ok(!stage.prerequisites?.some(file => /generated|\.wasm|\/dist\//.test(file)))
      assert.ok(!stage.commands.some(command => command.args.some(arg =>
        ['test:renderer-contracts', 'test:node-entries', 'typecheck'].includes(arg))))
    }
  }
})

test('a hanging test child exits with the deadline status', async () => {
  const started = performance.now()
  const result = await runBoundedCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    timeoutMs: 150, stdio: 'ignore',
  })
  assert.equal(result.status, 124)
  assert.equal(result.timedOut, true)
  assert.ok(performance.now() - started < 6000)
})

test('regression limits parallel commands, keeps every command and rejects invalid budgets or empty plans', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-lanes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const commands = Array.from({ length: 5 }, (_, i) => ({ cmd: String(i), args: [], cwd: '.' }))
  const stage = { id: 'bounded', boundary: 'example', tiers: ['fast'], commands, parallel: true }
  const options = { root, stages: [stage], guardedFixtures: [], stdout: makeBufferStream(), stderr: makeBufferStream() }
  for (const [args, expected] of [[[], 2], [['--concurrency=1'], 1], [['--concurrency=3'], 3]]) {
    let active = 0, peak = 0
    const seen = []
    assert.equal(await runRegressionSuite(args, {
      ...options,
      spawnImpl: async cmd => {
        seen.push(cmd)
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setImmediate(resolve))
        active--
        return { status: 0 }
      },
    }), 0)
    assert.equal(peak, expected)
    assert.deepEqual(seen, ['0', '1', '2', '3', '4'])
  }
  for (const raw of ['0', '9', '', '2.5']) {
    assert.equal(await runRegressionSuite([`--concurrency=${raw}`], options), 2)
  }
  assert.equal(await runRegressionSuite([], { ...options, stages: [] }), 2)
  assert.equal(await runRegressionSuite([], { ...options, stages: [{ ...stage, commands: [] }] }), 2)
})

test('regression records a thrown launcher or a timed-out zero exit as a failed command', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-errors-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const jsonOut = path.join(root, 'status.json')
  for (const parallel of [true, false]) {
    for (const [spawnImpl, reason, code] of [
      [() => { throw new Error('launcher rejected') }, 'runner_error', 1],
      [() => ({ status: 0, timedOut: true }), 'stage_deadline_exceeded', 124],
    ]) {
      const result = await runRegressionSuite([`--json-out=${jsonOut}`], {
        root, guardedFixtures: [], stdout: makeBufferStream(), stderr: makeBufferStream(), spawnImpl,
        stages: SAMPLE_STAGES.map(stage => ({ ...stage, parallel, prerequisites: [], tiers: ['fast'] })),
      })
      assert.equal(result, code)
      const summary = JSON.parse(await readFile(jsonOut, 'utf8'))
      assert.equal(summary.overallStatus, 'FAILED')
      assert.equal(summary.stages[0].reason, reason)
      assert.equal(summary.stages[1].status, 'NOT_RUN')
    }
  }
})

test('noisy command output retains bounded tails and a nonzero exit', async () => {
  const result = await runBoundedCommand(process.execPath, ['-e', [
    `process.stdout.write('A'.repeat(${OUTPUT_LIMIT_BYTES} + 17))`,
    `process.stderr.write('B'.repeat(${OUTPUT_LIMIT_BYTES} * 2))`,
    "process.stdout.write('EOF')", "process.stderr.write('END')", 'process.exitCode = 19',
  ].join(';')], { timeoutMs: 5000, captureOutput: true })
  assert.equal(result.status, 19)
  for (const [key, letter, count, suffix] of [
    ['stdout', 'A', 20, 'EOF'], ['stderr', 'B', OUTPUT_LIMIT_BYTES + 3, 'END'],
  ]) {
    const expected = `[runner: omitted ${count} earlier bytes]\n${letter.repeat(OUTPUT_LIMIT_BYTES - 3)}${suffix}`
    assert.equal(result[key].length, expected.length)
    assert.ok(result[key] === expected)
  }
})

test('run-regression-suite: --parallel-stages overlaps non-GPU stages, keeps GPU stages serial, and fails closed', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-reg-parallel-stages-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stages = [
    { id: 'non-gpu-a', boundary: 'a', tiers: ['standard'], timeoutMs: 10_000, commands: [{ cwd: '.', cmd: 'a', args: [] }] },
    { id: 'non-gpu-b', boundary: 'b', tiers: ['standard'], timeoutMs: 10_000, commands: [{ cwd: '.', cmd: 'b', args: [] }] },
    { id: 'gpu-e2e', boundary: 'gpu', tiers: ['standard'], gpuExclusive: true, timeoutMs: 10_000, commands: [{ cwd: '.', cmd: 'gpu', args: [] }] },
  ]
  let activeNonGpu = 0
  let maxNonGpu = 0
  let nonGpuFinished = 0
  let gpuSawActiveNonGpu = false
  let releaseBoth
  let timeoutId
  const bothStarted = new Promise((resolve, reject) => {
    releaseBoth = resolve
    timeoutId = setTimeout(() => reject(new Error('non-GPU stages did not overlap')), 2000)
  })
  const out = makeBufferStream()
  const jsonOut = path.join(root, 'parallel-stages.json')
  let code
  try {
    code = await runRegressionSuite(['--tier=standard', '--concurrency=4', '--parallel-stages', `--json-out=${jsonOut}`], {
      root,
      stages,
      guardedFixtures: [],
      stdout: out,
      stderr: makeBufferStream(),
      spawnImpl: async cmd => {
        if (cmd === 'gpu') {
          gpuSawActiveNonGpu = activeNonGpu > 0 || nonGpuFinished < 2
          return { status: 0, stdout: 'gpu:ok\n' }
        }
        activeNonGpu += 1
        maxNonGpu = Math.max(maxNonGpu, activeNonGpu)
        if (activeNonGpu === 2) releaseBoth()
        await bothStarted
        activeNonGpu -= 1
        nonGpuFinished += 1
        return { status: 0, stdout: `${cmd}:ok\n` }
      },
    })
  } finally {
    clearTimeout(timeoutId)
  }
  assert.equal(code, 0)
  assert.equal(maxNonGpu, 2)
  assert.equal(gpuSawActiveNonGpu, false)
  assert.ok(out.text.indexOf('a:ok\n') < out.text.indexOf('b:ok\n'))
  const report = JSON.parse(await readFile(jsonOut, 'utf8'))
  assert.equal(report.parallelStages, true)
  assert.deepEqual(report.stages.map(s => [s.id, s.status]), [
    ['non-gpu-a', 'PASSED'],
    ['non-gpu-b', 'PASSED'],
    ['gpu-e2e', 'PASSED'],
  ])

  // Failing a non-GPU stage must skip GPU-exclusive stages fail-closed.
  const failOut = path.join(root, 'parallel-stages-fail.json')
  let gpuCalled = false
  const failCode = await runRegressionSuite(['--tier=standard', '--concurrency=4', '--parallel-stages', `--json-out=${failOut}`], {
    root,
    stages,
    guardedFixtures: [],
    stdout: makeBufferStream(),
    stderr: makeBufferStream(),
    spawnImpl: async cmd => {
      if (cmd === 'gpu') {
        gpuCalled = true
        return { status: 0 }
      }
      return { status: cmd === 'b' ? 23 : 0 }
    },
  })
  assert.equal(failCode, 23)
  assert.equal(gpuCalled, false)
  const failReport = JSON.parse(await readFile(failOut, 'utf8'))
  assert.equal(failReport.overallStatus, 'FAILED')
  assert.equal(failReport.stages[0].status, 'PASSED')
  assert.equal(failReport.stages[1].status, 'FAILED')
  assert.equal(failReport.stages[2].status, 'NOT_RUN')
  assert.equal(failReport.stages[2].reason, 'aborted_after_earlier_stage_failure')
})
