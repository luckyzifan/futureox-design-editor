import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPECTED_RECOVERY_TESTS, RELEASE_FLOW, buildReport } from '../scripts/accept-autosave-recovery.mjs'
import { SIGNED_PACKAGE_CASES, SIGNED_PACKAGE_GAPS } from '../scripts/signed-package-autosave.mjs'

const completed = names => names.map(name => `test ${name} ... ok`).join('\n')

test('simulated autosave recovery passes do not close the release-package flow', () => {
  const report = buildReport({ cargo: { status: 0, stdout: completed(EXPECTED_RECOVERY_TESTS) }, releasePackagePresent: false, platform: 'linux', arch: 'x64' })
  assert.equal(report.confirmedRuntimeFault, false)
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.issue, 86)
  for (const id of ['exit_during_save', 'storage_full_or_write_failure', 'reopen_last_consistent_version', 'upgrade_migration', 'original_import_unchanged']) {
    assert.equal(report.faults.find(item => item.id === id).status, 'passed')
  }
  for (const id of RELEASE_FLOW) {
    const step = report.faults.find(item => item.id === id)
    assert.equal(step.status, 'not_run')
    assert.equal(step.scope, 'release_package')
  }
  assert.equal(JSON.stringify(report).includes('File saved'), false)
})

test('a cargo failure keeps every simulated fault failed and still does not invent a release pass', () => {
  const report = buildReport({ cargo: { status: 1 }, releasePackagePresent: true })
  assert.equal(report.faults.filter(item => item.scope === 'simulated_backend').every(item => item.status === 'failed'), true)
  assert.equal(report.faults.filter(item => item.scope === 'release_package').every(item => item.status === 'not_run'), true)
})

test('a successful cargo process with zero selected tests cannot pass simulated recovery', () => {
  const report = buildReport({ cargo: { status: 0, stdout: 'running 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored\n' } })
  assert.equal(report.faults.some(item => item.scope === 'simulated_backend' && item.status === 'passed'), false)
})

test('a missing required recovery case remains not run even when the cargo process succeeds', () => {
  const [missing, ...rest] = EXPECTED_RECOVERY_TESTS
  const report = buildReport({ cargo: { status: 0, stdout: completed(rest) } })
  assert.deepEqual(report.cargo.missingTests, [missing])
  assert.equal(report.faults.filter(item => item.scope === 'simulated_backend').every(item => item.status === 'not_run'), true)
})

test('an ignored recovery case does not certify a pass', () => {
  const [ignored, ...rest] = EXPECTED_RECOVERY_TESTS
  const report = buildReport({ cargo: { status: 0, stdout: completed(rest) + `\ntest ${ignored} ... ignored\n` } })
  assert.deepEqual(report.cargo.missingTests, [ignored])
  assert.equal(report.faults.some(item => item.scope === 'simulated_backend' && item.status === 'passed'), false)
})

test('a published sidecar crash and reopen is reported separately with its verified identity', () => {
  const observation = { version: '0.0.0.1', sidecarSha256: 'e'.repeat(64) }
  const report = buildReport({
    cargo: { status: 0, stdout: completed(EXPECTED_RECOVERY_TESTS) },
    packagedCrash: {
      identity: observation,
      cargo: { status: 0, stdout: completed(['autosave_recovery_killed_process_reopens_last_commit']) },
    },
  })
  assert.deepEqual(report.packagedCrash.identity, observation)
  assert.equal(report.faults.find(item => item.id === 'packaged_exit_during_save').status, 'passed')
  assert.equal(report.faults.find(item => item.id === 'install_release_package').status, 'not_run')
  assert.equal(report.releaseAcceptance, 'not_closed')
})

test('zero selected packaged crash tests cannot pass merely by exiting successfully', () => {
  const report = buildReport({ packagedCrash: { identity: {}, cargo: { status: 0, stdout: 'running 0 tests' } } })
  assert.equal(report.faults.find(item => item.id === 'packaged_exit_during_save').status, 'not_run')
})

test('an unsigned release candidate keeps its own sidecar result and never closes release acceptance', () => {
  const identity = { kind: 'unsigned_release_candidate', packageProfile: 'release', sidecarSha256: 'f'.repeat(64) }
  const report = buildReport({
    cargo: { status: 0, stdout: completed(EXPECTED_RECOVERY_TESTS) },
    releasePackagePresent: true,
    candidateCrash: {
      identity,
      cargo: { status: 0, stdout: completed(['autosave_recovery_killed_process_reopens_last_commit']) },
    },
  })
  assert.deepEqual(report.candidateCrash.identity, identity)
  assert.equal(report.faults.find(item => item.id === 'candidate_exit_during_save').status, 'passed')
  assert.equal(report.faults.find(item => item.id === 'candidate_exit_during_save').scope, 'candidate_sidecar')
  assert.equal(report.faults.some(item => item.id === 'packaged_exit_during_save'), false)
  assert.equal(report.faults.find(item => item.id === 'install_release_package').status, 'not_run')
  assert.equal(report.releaseAcceptance, 'not_closed')
})

test('an unsigned release candidate with zero selected crash tests stays not run', () => {
  const report = buildReport({ candidateCrash: { identity: {}, cargo: { status: 0, stdout: 'running 0 tests' } } })
  assert.equal(report.faults.find(item => item.id === 'candidate_exit_during_save').status, 'not_run')
  assert.equal(report.releaseAcceptance, 'not_closed')
})

test('a verified linux sidecar reports each fault independently and leaves installer gaps not run', () => {
  const report = buildReport({
    cargo: { status: 0, stdout: completed(EXPECTED_RECOVERY_TESTS) },
    signedPackage: {
      verification: 'passed',
      identity: { sourceCommit: 'a'.repeat(40), packageSha256: 'b'.repeat(64), formalRelease: false },
      cargo: { status: 0, stdout: completed(SIGNED_PACKAGE_CASES.map(item => item.test)) },
    },
  })
  assert.equal(report.signedLinuxPackageFaults, 'passed')
  assert.equal(report.faults.find(item => item.id === 'signed_package_signature').status, 'passed')
  for (const item of SIGNED_PACKAGE_CASES) {
    assert.equal(report.faults.find(fault => fault.id === item.id).status, 'passed')
    assert.equal(report.faults.find(fault => fault.id === item.id).scope, 'signed_linux_package_sidecar')
  }
  for (const gap of SIGNED_PACKAGE_GAPS) {
    assert.equal(report.faults.find(item => item.id === gap.id).status, 'not_run')
  }
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.faults.find(item => item.id === 'install_release_package').status, 'not_run')
  assert.equal(JSON.stringify(report).includes('File saved'), false)
})

test('one failed signed sidecar fault does not pass its siblings or close release acceptance', () => {
  const [failed, ...rest] = SIGNED_PACKAGE_CASES
  const report = buildReport({
    cargo: { status: 0, stdout: completed(EXPECTED_RECOVERY_TESTS) },
    signedPackage: {
      verification: 'passed',
      cargo: { status: 1, stdout: `${completed(rest.map(item => item.test))}\ntest ${failed.test} ... FAILED\n` },
    },
  })
  assert.equal(report.faults.find(item => item.id === failed.id).status, 'failed')
  for (const item of rest) assert.equal(report.faults.find(fault => fault.id === item.id).status, 'passed')
  assert.equal(report.signedLinuxPackageFaults, 'failed')
  assert.equal(report.releaseAcceptance, 'not_closed')
})

test('a rejected signature does not run sidecar faults and does not close release acceptance', () => {
  const report = buildReport({
    signedPackage: { verification: 'failed', reason: 'Signed package statement signature did not verify' },
  })
  assert.equal(report.faults.find(item => item.id === 'signed_package_signature').status, 'failed')
  for (const item of SIGNED_PACKAGE_CASES) {
    assert.equal(report.faults.find(fault => fault.id === item.id).status, 'not_run')
  }
  assert.equal(report.signedLinuxPackageFaults, 'failed')
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.faults.find(item => item.id === 'macos_installer_autosave_fault').status, 'not_run')
  assert.equal(report.faults.find(item => item.id === 'windows_installer_autosave_fault').status, 'not_run')
})
