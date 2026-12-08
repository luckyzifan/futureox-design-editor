// Host rules and close-error retention for the Sketch acceptance scripts.
// This file does not launch Electron, Sketch.app, or a Windows GUI.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { lstat, readFile } from 'node:fs/promises'
import test from 'node:test'
import { inspect } from 'node:util'
import { fileURLToPath } from 'node:url'
import {
  acceptanceChord, commandModifier, invokeNativeSketchTool, nativeSketchToolInvocation, nativeSketchToolReport, sketchAcceptanceLaunchArgs,
} from '../scripts/lib/acceptance-host.mjs'
import { closeTestElectron, createTestScratch, detachedTestProcess, preserveAcceptanceError } from '../../../scripts/lib/test-scratch.mjs'

const layoutScript = fileURLToPath(new URL('../scripts/check-sketch-layout-selection.mjs', import.meta.url))
const workflowScript = fileURLToPath(new URL('../scripts/check-sketch-file-workflow.mjs', import.meta.url))
const scratchModule = new URL('../../../scripts/lib/test-scratch.mjs', import.meta.url).href

async function runAcceptance(scratch, app, body, options) {
  let failure
  try {
    await body()
  } catch (error) {
    failure = error
  } finally {
    await closeTestElectron(scratch, app, undefined, { ...options, priorError: failure })
  }
}

test('acceptance chords use Meta on macOS and Control on Windows and Linux', () => {
  assert.equal(commandModifier('darwin'), 'Meta')
  assert.equal(commandModifier('win32'), 'Control')
  assert.equal(commandModifier('linux'), 'Control')
  assert.equal(commandModifier('freebsd'), 'Control')
  assert.equal(acceptanceChord('g', 'darwin'), 'Meta+g')
  assert.equal(acceptanceChord('Alt+f', 'darwin'), 'Meta+Alt+f')
  assert.equal(acceptanceChord('p', 'darwin'), 'Meta+p')
  assert.equal(acceptanceChord('g', 'win32'), 'Control+g')
  assert.equal(acceptanceChord('Alt+f', 'win32'), 'Control+Alt+f')
  assert.equal(acceptanceChord('p', 'win32'), 'Control+p')
  assert.equal(acceptanceChord('g', 'linux'), 'Control+g')
  assert.equal(acceptanceChord('Alt+f', 'linux'), 'Control+Alt+f')
  assert.equal(commandModifier(), process.platform === 'darwin' ? 'Meta' : 'Control')
  assert.throws(() => acceptanceChord('Meta+g', 'win32'), /Invalid acceptance chord/)
  assert.throws(() => acceptanceChord('', 'linux'), /Invalid acceptance chord/)
})

test('Linux acceptance fixes display scale and selects CPU while macOS and Windows keep native defaults', () => {
  const desktop = '/editor/desktop'
  const profile = '/tmp/editor-profile'
  const args = [desktop, `--desktop-acceptance-profile=${profile}`]
  assert.deepEqual(sketchAcceptanceLaunchArgs(desktop, profile, 'linux'), ['--force-device-scale-factor=1', ...args, '--core-cpu-only'])
  for (const platform of ['darwin', 'win32']) assert.deepEqual(sketchAcceptanceLaunchArgs(desktop, profile, platform), args)
})

test('native sketchtool diff and migrate stay on macOS and report not-run elsewhere', async () => {
  for (const platform of ['win32', 'linux']) {
    const plan = nativeSketchToolInvocation({ platform, envPath: 'sketchtool' })
    assert.equal(plan.run, false)
    assert.equal(plan.nativeSketchTool, 'not-run')
    assert.equal(plan.executable, undefined)
    assert.equal(plan.reason, 'Native Sketch.app diff and migrate run on macOS only')
    assert.deepEqual(nativeSketchToolReport(plan), {
      nativeSketchTool: 'not-run',
      nativeSketchToolReason: plan.reason,
    })
    let calls = 0
    await invokeNativeSketchTool(plan, () => { calls += 1 })
    assert.equal(calls, 0)
  }
  const defaults = nativeSketchToolInvocation({ platform: 'darwin', envPath: '' })
  assert.equal(defaults.run, true)
  assert.equal(defaults.executable, '/Applications/Sketch.app/Contents/MacOS/sketchtool')
  const custom = nativeSketchToolInvocation({ platform: 'darwin', envPath: 'sketchtool' })
  assert.deepEqual(nativeSketchToolReport(custom), { nativeSketchTool: 'checked' })
  let seen
  await invokeNativeSketchTool(custom, executable => { seen = executable })
  assert.equal(seen, 'sketchtool')
  await assert.rejects(invokeNativeSketchTool({ run: true, executable: '' }, () => {}), /executable is missing/)
  const here = nativeSketchToolInvocation()
  assert.equal(here.run, process.platform === 'darwin')
  if (process.platform !== 'darwin') {
    assert.equal(here.nativeSketchTool, 'not-run')
    assert.equal(nativeSketchToolReport(here).nativeSketchTool, 'not-run')
  }
})

test('acceptance scripts delegate chords, sketchtool, and the original assertion', async () => {
  for (const file of [layoutScript, workflowScript]) {
    const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    assert.equal(checked.status, 0, checked.stderr)
  }
  const layout = await readFile(layoutScript, 'utf8')
  const workflow = await readFile(workflowScript, 'utf8')
  assert.equal(layout.includes('Meta+'), false)
  assert.equal(workflow.includes('Meta+'), false)
  assert.equal(workflow.includes('/Applications/Sketch.app'), false)
  assert.equal(workflow.includes('process.env.SKETCHTOOL'), false)
  assert.equal(layout.includes("acceptanceChord('g')"), true)
  assert.equal(layout.includes("acceptanceChord('Alt+f')"), true)
  assert.equal(layout.includes('priorError: failure'), true)
  assert.equal(layout.includes('sketchAcceptanceLaunchArgs(desktop, profile)'), true)
  assert.equal(workflow.includes('sketchAcceptanceLaunchArgs(desktop, profile)'), true)
  assert.match(layout, /if \(process\.platform === 'darwin'\) \{\s*const selectRow/)
  assert.match(layout, /nativeSmartLayoutMenu: process\.platform === 'darwin' \? 'checked' : 'not-run'/)
  assert.equal(layout.includes('shortcutModifier: commandModifier()'), true)
  assert.equal(workflow.includes("acceptanceChord('p')"), true)
  assert.equal([...workflow.matchAll(/invokeNativeSketchTool\(sketchtool,/g)].length, 2)
  assert.equal([...workflow.matchAll(/execFileSync\(executable,/g)].length, 2)
  assert.equal([...workflow.matchAll(/execFileSync\(/g)].length, 2)
  assert.equal(workflow.includes('nativeSketchToolReport(sketchtool)'), true)
  assert.equal(workflow.includes('priorError: failure'), true)
})

test('an assertion with an existing cause still leads the close failure', () => {
  const prior = new Error('selection mismatch')
  prior.cause = new Error('earlier')
  const closeError = new Error('Owned Electron close timed out')
  const preserved = preserveAcceptanceError(prior, closeError)
  assert.ok(preserved instanceof AggregateError)
  assert.equal(preserved.message, 'selection mismatch')
  assert.equal(preserved.errors[0], prior)
  assert.equal(preserved.errors[1], closeError)
  assert.equal(prior.cause.message, 'earlier')
  const frozen = Object.freeze(new Error('frozen assertion'))
  const aggregated = preserveAcceptanceError(frozen, closeError)
  assert.ok(aggregated instanceof AggregateError)
  assert.equal(aggregated.errors[0], frozen)
  assert.equal(aggregated.message, 'frozen assertion')
})

test('a passing acceptance close still removes its scratch directory', async () => {
  const scratch = await createTestScratch('winacc-')
  await runAcceptance(scratch, { async close() {}, process() { return undefined } }, async () => {})
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('a close failure without an assertion still rejects with that close error', async () => {
  const scratch = await createTestScratch('winacc-')
  const closeError = new Error('simulated IPC close failure')
  await assert.rejects(
    runAcceptance(scratch, { async close() { throw closeError }, process() { return undefined } }, async () => {}),
    error => error === closeError,
  )
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('a successful close still reports the original assertion', async () => {
  const scratch = await createTestScratch('winacc-')
  const assertion = new Error('Meta+g did not group')
  await assert.rejects(
    runAcceptance(scratch, { async close() {}, process() { return undefined } }, async () => { throw assertion }),
    error => error === assertion && assertion.cause === undefined,
  )
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('an immediate close failure does not replace the original assertion', async () => {
  const scratch = await createTestScratch('winacc-')
  const assertion = new Error('Meta+g did not group')
  await assert.rejects(
    runAcceptance(scratch, {
      async close() { throw new Error('Owned Electron close timed out') },
      process() { return undefined },
    }, async () => { throw assertion }),
    error => {
      assert.equal(error, assertion)
      assert.equal(error.cause.message, 'Owned Electron close timed out')
      const text = inspect(error)
      assert.ok(text.indexOf('Meta+g did not group') < text.indexOf('Owned Electron close timed out'))
      return true
    },
  )
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('a close timeout remains the failure when the acceptance body passed', async () => {
  const scratch = await createTestScratch('winacc-')
  const started = performance.now()
  await assert.rejects(
    closeTestElectron(scratch, {
      async close() { await new Promise(() => {}) },
      process() { return undefined },
    }, undefined, { closeTimeoutMs: 80 }),
    error => error instanceof Error && !(error instanceof AggregateError) && error.message === 'Owned Electron close timed out' && error.cause === undefined,
  )
  assert.ok(performance.now() - started < 15_000)
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('a close timeout keeps the assertion and still stops the owned process', async t => {
  const scratch = await createTestScratch('winacc-')
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: scratch.environment(), detached: detachedTestProcess, stdio: 'ignore',
  })
  await once(child, 'spawn')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill('SIGKILL')
      await exit
    }
    await scratch.remove()
  })
  const assertion = new Error('Meta+g did not group')
  const started = performance.now()
  await assert.rejects(
    runAcceptance(scratch, {
      process: () => child,
      async close() { await new Promise(() => {}) },
    }, async () => { throw assertion }, { closeTimeoutMs: 100 }),
    error => {
      assert.equal(error, assertion)
      assert.equal(error.cause.message, 'Owned Electron close timed out')
      return true
    },
  )
  assert.ok(performance.now() - started < 15_000)
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
})

test('process stderr prints the assertion before the Electron close timeout', () => {
  const script = `
import { closeTestElectron, createTestScratch } from ${JSON.stringify(scratchModule)}
const scratch = await createTestScratch('winacc-')
const assertion = new Error('Meta+g did not group')
let failure
try {
  throw assertion
} catch (error) {
  failure = error
} finally {
  await closeTestElectron(scratch, {
    async close() { await new Promise(() => {}) },
    process() { return undefined },
  }, undefined, { closeTimeoutMs: 80, priorError: failure })
}
`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 15_000,
  })
  assert.equal(result.error, undefined, result.error?.message)
  assert.notEqual(result.status, 0)
  assert.ok(result.stderr.indexOf('Meta+g did not group') >= 0)
  assert.ok(result.stderr.indexOf('Owned Electron close timed out') >= 0)
  assert.ok(result.stderr.indexOf('Meta+g did not group') < result.stderr.indexOf('Owned Electron close timed out'))
})
