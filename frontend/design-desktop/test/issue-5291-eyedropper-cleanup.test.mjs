// #5291 source contract and cleanup-helper behavior; no Electron launch here.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { closeTestElectron, createTestScratch, detachedTestProcess, stopTestTree } from '../../../scripts/lib/test-scratch.mjs'

const script = fileURLToPath(new URL('../scripts/check-local-tools.mjs', import.meta.url))
const node = process.execPath

const processAlive = pid => {
  try { process.kill(pid, 0); return true }
  catch (error) { return error.code === 'EPERM' }
}

async function killDetachedGroup(child) {
  if (!child?.pid) return
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit').catch(() => {})
}

test('#5291 check-local-tools stays outside the loupe edge and preserves its error and owned cleanup', async () => {
  const syntax = spawnSync(node, ['--check', script], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)
  const source = await readFile(script, 'utf8')
  assert.doesNotMatch(source, /\.unref\s*\(/)
  assert.doesNotMatch(source, /child\.kill\(/)
  assert.doesNotMatch(source, /closeOwned/)
  assert.match(source, /import \{[^}]*closeTestElectron[^}]*createTestScratch[^}]*preserveAcceptanceError[^}]*\} from '\.\.\/\.\.\/\.\.\/scripts\/lib\/test-scratch\.mjs'/)
  assert.match(source, /const scratch = await createTestScratch\('desktop-local-tools-'\)/)
  assert.match(source, /child = app\.process\(\)/)
  assert.match(source, /peerChild = peerApp\.process\(\)/)
  assert.equal([...source.matchAll(/scratch\.environment\(/g)].length, 2)
  assert.match(source, /closeTestElectron\(\{remove:async\(\)=>\{\}\},ownedApp,child\)/)
  assert.match(source, /closeTestElectron\(scratch,owned,child,\{priorError:failure\}\)/)
  assert.match(source, /scratch\.remove\(\)/)
  assert.match(source, /getByTestId\('home-new-design'\)/)
  assert.match(source, /await leaveHome\(final\.name\)/)
  assert.match(source, /home\.locator\('\.local-home-file'\)/)

  const sample = source.match(/const samplePoint=await at\((\d+),(\d+)\)/)
  assert.ok(sample, 'The eyedropper placement must remain explicit')
  assert.ok(Number(sample[1]) > 52 && Number(sample[2]) > 52, 'The sample point must clear the 52px loupe clamp')
  assert.equal(source.includes('at(50,50)'), false)
  const eyedropper = source.slice(source.indexOf('const samplePoint=await at('), source.indexOf("checked('I eyedropper"))
  assert.equal([...eyedropper.matchAll(/toBeLessThan\(0\.02\)/g)].length, 2)
})

test('#5291 close timeout preserves the original assertion, reaps only the owned tree, and removes only its scratch', { skip: !detachedTestProcess }, async t => {
  const scratch = await createTestScratch('eyedropper-cleanup-')
  const sibling = await mkdtemp(path.join(tmpdir(), 'fx-5291-sibling-'))
  const owned = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], {
    env: scratch.environment(), detached: true, stdio: 'ignore',
  })
  const unrelated = spawn(node, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true, stdio: 'ignore',
  })
  await Promise.all([once(owned, 'spawn'), once(unrelated, 'spawn')])
  t.after(async () => {
    await killDetachedGroup(owned)
    await killDetachedGroup(unrelated)
    await scratch.remove()
    await rm(sibling, { recursive: true, force: true })
  })
  await writeFile(path.join(scratch.tmp, 'profile-marker'), 'owned')
  await writeFile(path.join(sibling, 'keep'), 'unrelated')

  const assertion = new Error('color marker missed the sampled pointer')
  await assert.rejects(
    closeTestElectron(scratch, {
      process: () => owned,
      async close() { await new Promise(() => {}) },
    }, undefined, { closeTimeoutMs: 80, priorError: assertion }),
    error => {
      assert.equal(error, assertion)
      assert.equal(error.cause?.message, 'Owned Electron close timed out')
      return true
    },
  )
  assert.ok(owned.exitCode !== null || owned.signalCode !== null)
  await assert.rejects(lstat(scratch.root), { code: 'ENOENT' })
  assert.equal(processAlive(unrelated.pid), true)
  assert.equal(await readFile(path.join(sibling, 'keep'), 'utf8'), 'unrelated')
})

test('#5291 stopTestTree escalates to SIGKILL for a stubborn owned process group', { skip: !detachedTestProcess }, async t => {
  const scratch = await createTestScratch('eyedropper-stubborn-')
  const stubborn = spawn(node, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
    env: scratch.environment(), detached: true, stdio: 'ignore',
  })
  await once(stubborn, 'spawn')
  t.after(async () => {
    await killDetachedGroup(stubborn)
    await scratch.remove()
  })
  const started = performance.now()
  await stopTestTree(stubborn, 'SIGTERM', 100)
  assert.ok(stubborn.exitCode !== null || stubborn.signalCode !== null)
  assert.ok(performance.now() - started < 5000)
})

test('#5319 check-local-tools verifies unselected eyedropper Tab cycling via color-sample-label', async () => {
  const source = await readFile(script, 'utf8')
  const helper = await readFile(path.join(path.dirname(script), 'lib/color-sample-readout.mjs'), 'utf8')
  assert.doesNotMatch(source, /canvas-color-pick-hint/)
  assert.doesNotMatch(source, /rgb\(245, 245, 245\)|hsl\(0, 0%, 96%\)|hsb\(0, 0%, 96%\)/)
  assert.match(source, /verifyUnselectedColorSampling/)
  assert.match(helper, /page\.getByTestId\('color-sample-label'\)/)
  const { expectedSampleColorText } = await import('../scripts/lib/color-sample-readout.mjs')
  assert.equal(expectedSampleColorText('#f5f5f5', 'HEX'), '#F5F5F5')
  assert.equal(expectedSampleColorText('#f5f5f5', 'RGB'), 'RGB 245 245 245')
  assert.equal(expectedSampleColorText('#f5f5f5', 'HSL'), 'HSL 0° 0 96')
  assert.equal(expectedSampleColorText('#f5f5f5', 'HSB'), 'HSB 0° 0 96')
})
