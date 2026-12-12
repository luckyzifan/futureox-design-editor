import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildReport } from '../scripts/mcp-client-acceptance.mjs'

const execFileAsync = promisify(execFile)
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SESSION = path.join(desktop, 'scripts/release-desktop-session.mjs')
const TOKEN = 'bridge-token-harness-sentinel'

test('the external-client checklist stays not_run and never calls a GUI tools/list a pass', () => {
  const report = buildReport({
    env: { FUTUREOX_DESIGN_BRIDGE_TOKEN: TOKEN },
    lookup: () => null,
  })
  assert.equal(report.issue, 84)
  assert.equal(report.classification, 'acceptance_gap')
  assert.equal(report.packagedInstaller.status, 'missing_environment')
  assert.deepEqual(report.steps.map(step => step.id), [
    'handshake',
    'read',
    'edit',
    'screenshot',
    'undo',
    'revoke_rejects_old_resource',
  ])
  assert.equal(report.steps.every(step => step.status === 'not_run'), true)
  assert.equal(report.clients.some(client => client.status === 'passed'), false)
  assert.equal(JSON.stringify(report).includes(TOKEN), false)
})

test('release-desktop-session refuses a relative package path before creating acceptance evidence', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [SESSION, '--package=relative/package.dmg'], { cwd: desktop, timeout: 30_000 }),
    error => error.code === 2 && /Usage: node scripts\/release-desktop-session\.mjs/.test(error.stderr),
  )
})

test('a missing release package produces not_closed with every desktop step not_run', async () => {
  const output = await mkdtemp(path.join(tmpdir(), 'fx-release-harness-'))
  try {
    const session = path.join(output, 'session')
    const missing = path.join(output, 'missing.dmg')
    await assert.rejects(
      execFileAsync(process.execPath, [SESSION, `--package=${missing}`, `--output=${session}`], {
        cwd: desktop,
        timeout: 60_000,
      }),
      error => error.code !== 0,
    )
    const report = JSON.parse(await readFile(path.join(session, 'session.json'), 'utf8'))
    assert.equal(report.packageFlow, 'not_launched')
    assert.equal(report.releaseAcceptance, 'not_closed')
    assert.equal(report.confirmedRuntimeFault, false)
    assert.equal(report.packageSha256 ?? null, null)
    assert.equal(report.steps.every(step => step.status === 'not_run'), true)
    assert.equal(JSON.stringify(report).includes('"passed"'), false)
  } finally {
    await rm(output, { recursive: true, force: true })
  }
})