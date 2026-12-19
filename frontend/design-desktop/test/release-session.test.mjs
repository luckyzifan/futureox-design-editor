import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildDesktopFlowReport, DESKTOP_FLOW } from '../scripts/release-desktop-flow.mjs'
import { attachMacDmgReadonly, bundleExecutable, enterCanvas, prepareEditableFixture, waitForSavedEdit, retainDisplayAuthority } from '../scripts/release-desktop-session.mjs'
import {
  assessObservedDesktopSession,
  bindInstalledDeb,
  bindInstalledDmg,
  bindInstalledZip,
  inspectHostSignature,
  labelWindowsSidecarCandidate,
  officialPackageBlockers,
  parseCodesignDisplay,
  planReleaseLaunch,
  windowsWorkspaceStartupFailed,
} from '../scripts/release-session-report.mjs'
import { describePackage, hashReadonlyFile } from '../scripts/release-package-resources.mjs'

const HASH_A = 'a'.repeat(64)
const SHA = 'c'.repeat(64)

test('a pre-window fault requires a prepared private profile, working catalog and rejected native workspace', () => {
  const evidence = { windowsWorkspaceProbe: { savedDefault: true, prepared: true, health: 'passed', step: 'workspace.list',
    requestErrorCode: 'WORKSPACE_UNAVAILABLE', askedForWorkspace: true },
    windowsStartup: { after: { packageMainActive: true, mainReady: true, exactPrivateProfile: true, selectionSeedExists: true,
      catalogExists: true, workspaceExists: false, browserWindowCount: 0, designRendererCount: 0 } } }
  assert.equal(windowsWorkspaceStartupFailed({}), false)
  assert.equal(windowsWorkspaceStartupFailed(evidence), true)
  evidence.windowsWorkspaceProbe.requestErrorCode = 'BACKEND_UNAVAILABLE'
  assert.equal(windowsWorkspaceStartupFailed(evidence), false)
})

test('a complete sidecar candidate cannot close published release acceptance', () => {
  const report = { packageFlow: 'closed', releaseAcceptance: 'closed', evidence: { formalRelease: true },
    steps: DESKTOP_FLOW.map(id => ({ id, status: 'passed' })) }
  const result = labelWindowsSidecarCandidate(report, { candidateSidecarSha256: SHA })
  assert.equal(result.packageFlow, 'candidate_flow_complete')
  assert.equal(result.releaseAcceptance, 'not_closed')
  assert.equal(result.evidence.formalRelease, false)
  assert.ok(result.steps.every(step => step.status === 'observed_on_sidecar_candidate'))
  result.steps[0].status = 'failed'
  assert.equal(labelWindowsSidecarCandidate(result, result.candidate).packageFlow, 'candidate_flow_incomplete')
})

test('a private home keeps the current X11 display authority outside that home', () => {
  const privateHome = '/tmp/futureox-release-home'
  const cookie = '/home/operator/.Xauthority'
  const retained = retainDisplayAuthority({
    DISPLAY: ':1',
    HOME: '/home/operator',
    FUTUREOX_ACCEPTANCE_PROFILE: '/tmp/profile',
  }, privateHome, cookie, 'linux')
  assert.equal(retained.HOME, privateHome)
  assert.equal(retained.XAUTHORITY, cookie)
  assert.equal(retained.XDG_CONFIG_HOME, path.join(privateHome, '.config'))
  assert.equal(retained.DISPLAY, ':1')
  assert.equal(retained.FUTUREOX_ACCEPTANCE_PROFILE, undefined)

  const preset = retainDisplayAuthority({
    DISPLAY: ':1',
    XAUTHORITY: 'cookies',
    HOME: '/home/operator',
  }, privateHome, cookie, 'linux')
  assert.equal(preset.XAUTHORITY, path.resolve('cookies'))
  assert.notEqual(preset.XAUTHORITY, cookie)

  const headless = retainDisplayAuthority({ HOME: '/home/operator' }, privateHome, cookie, 'linux')
  assert.equal(headless.XAUTHORITY, undefined)
  assert.equal(headless.HOME, privateHome)

  const mac = retainDisplayAuthority({ HOME: '/Users/operator', DISPLAY: ':1' }, privateHome, cookie, 'darwin')
  assert.equal(mac.HOME, '/Users/operator')
  assert.equal(mac.CFFIXED_USER_HOME, privateHome)
  assert.equal(mac.XAUTHORITY, undefined)
})

test('a mounted macOS app and its containing directory resolve the same executable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-macos-app-'))
  try {
    const app = path.join(root, 'futureox-desgin.app')
    const executable = path.join(app, 'Contents', 'MacOS', 'futureox-desgin')
    await mkdir(path.dirname(executable), { recursive: true })
    await writeFile(executable, 'fixture')
    assert.equal(bundleExecutable(app, 'darwin'), executable)
    assert.equal(bundleExecutable(root, 'darwin'), executable)
    assert.equal(bundleExecutable(root, 'linux'), path.join(root, 'futureox-desgin'))
  } finally { await rm(root, { recursive: true, force: true }) }
})

async function bundle(profile) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-session-plan-'))
  const directory = path.join(root, 'bundle')
  const resources = path.join(directory, 'resources', 'app')
  await mkdir(resources, { recursive: true })
  await writeFile(path.join(resources, 'main.mjs'), 'export const packaged = true\n')
  await writeFile(path.join(directory, 'resources', 'build-manifest.json'), JSON.stringify({
    profile,
    platform: process.platform,
    arch: process.arch,
  }))
  return { root, directory }
}

function measuredSession(report) {
  const installRoot = '/tmp/futureox-release-install/bundle'
  return {
    launched: true,
    packageSha256: report.package.sha256,
    platform: report.platform,
    arch: report.arch,
    reached: Object.fromEntries(DESKTOP_FLOW.map(id => [id, true])),
    signature: { status: 'not_run', notarization: 'not_run', tool: null, reason: 'not inspected' },
    observation: {
      expectedSidecarSha256: SHA,
      runtime: {
        isPackaged: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        profileSource: 'acceptance-profile',
        execPath: `${installRoot}/futureox-desgin`,
        resourcesPath: `${installRoot}/resources`,
        sidecarSha256: SHA,
      },
      install: {
        installRoot,
        sourceSha256: report.package.sha256,
        installedSha256: report.package.sha256,
        afterSha256: report.package.sha256,
        executable: `${installRoot}/futureox-desgin`,
        executableWithinInstall: true,
        resourcesWithinInstall: true,
        launchedFromInstall: true,
      },
      open: { ready: true, documentName: 'Original' },
      navigate: { zoomBefore: 1, zoomAfter: 2 },
      edit: { beforeName: 'Original', afterName: 'Original 验收', nodeCountBefore: 1, nodeCountAfter: 1, nodeKeyBefore: HASH_A, nodeKeyAfter: HASH_A },
      undo: { name: 'Original', nodeCount: 1, nodeKey: HASH_A },
      autosave: { text: '已自动保存到工作副本' },
      closeReopen: { name: 'Original', nodeCount: 1, nodeKey: HASH_A },
      nativeExport: {
        magic: 'FXDK',
        sha256: SHA,
        path: '/tmp/futureox-release-install/export/copy.fd',
        independent: true,
        dialog: 'electron_dialog_boundary',
        writer: 'sidecar.save',
        sidecarOpened: true,
        nodeKey: HASH_A,
        name: 'Original',
      },
      originals: {
        unchanged: true,
        directoryUnchanged: true,
        paths: ['/tmp/futureox-release-install/originals/original.fd'],
        files: [{ sha256Before: SHA, sha256After: SHA }],
      },
    },
  }
}

test('a release-profile bundle can launch and a development bundle cannot', async () => {
  const release = await bundle('release')
  const dev = await bundle('desktop-dev')
  try {
    const described = describePackage(release.directory, { platform: process.platform, arch: process.arch })
    assert.equal(described.evidence.kind, 'unsigned_release_profile_bundle')
    assert.equal(planReleaseLaunch(described, { platform: process.platform, arch: process.arch }).canLaunch, true)
    const devPlan = planReleaseLaunch(describePackage(dev.directory, { platform: process.platform, arch: process.arch }), { platform: process.platform, arch: process.arch })
    assert.equal(devPlan.canLaunch, false)
    assert.equal(devPlan.blockers.includes('development_profile'), true)
    const installer = path.join(release.root, 'Futureox.dmg')
    await writeFile(installer, 'not-an-installer')
    const hashed = planReleaseLaunch(describePackage(installer, { platform: process.platform, arch: process.arch }), { platform: process.platform, arch: process.arch })
    assert.equal(hashed.canLaunch, false)
    assert.equal(hashed.blockers.includes('installer_not_opened'), true)
    const runtime = path.join(release.root, 'dist')
    await mkdir(path.join(runtime, 'renderer'), { recursive: true })
    await writeFile(path.join(runtime, 'renderer', 'app.js'), 'export {}\n')
    const tree = planReleaseLaunch(describePackage(runtime, { platform: process.platform, arch: process.arch }), { platform: process.platform, arch: process.arch })
    assert.equal(tree.canLaunch, false)
    assert.equal(tree.blockers.includes('development_runtime'), true)
  } finally {
    await rm(release.root, { recursive: true, force: true })
    await rm(dev.root, { recursive: true, force: true })
  }
})

test('measured release steps stay open without a signature and reject an edit that did not happen', async () => {
  const release = await bundle('release')
  try {
    const baseline = buildDesktopFlowReport({ packagePath: release.directory, platform: process.platform, arch: process.arch })
    assert.equal(baseline.steps.every(step => step.status === 'not_run'), true)
    const passed = assessObservedDesktopSession(baseline, measuredSession(baseline))
    assert.equal(passed.packageFlow, 'executed_unsigned_release')
    assert.equal(passed.releaseAcceptance, 'not_closed')
    assert.equal(passed.evidence.formalRelease, false)
    assert.equal(passed.steps.every(step => step.status === 'passed'), true)
    assert.equal(passed.steps.every(step => step.packageSha256 === baseline.package.sha256), true)
    assert.equal(passed.originals.appSession, 'unchanged')
    assert.equal(passed.confirmedRuntimeFault, false)
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'macos_signed_notarized_package').status, process.platform === 'darwin' ? 'not_run' : 'blocked')
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'disk_image_or_system_installer').status, 'not_run')

    const unchanged = measuredSession(baseline)
    unchanged.observation.edit.afterName = unchanged.observation.edit.beforeName
    const rejected = assessObservedDesktopSession(baseline, unchanged)
    assert.equal(rejected.steps.find(step => step.id === 'edit').status, 'failed')
    assert.equal(rejected.releaseAcceptance, 'not_closed')
    assert.equal(rejected.packageFlow, 'incomplete')
    assert.equal(rejected.confirmedRuntimeFault, true)
    assert.equal(rejected.exitCode, 1)
  } finally {
    await rm(release.root, { recursive: true, force: true })
  }
})

test('a development bundle measurement cannot close or pass official steps', async () => {
  const dev = await bundle('desktop-dev')
  try {
    const baseline = buildDesktopFlowReport({ packagePath: dev.directory, platform: process.platform, arch: process.arch })
    const result = assessObservedDesktopSession(baseline, measuredSession(baseline))
    assert.equal(result.steps.some(step => step.status === 'passed'), false)
    assert.equal(result.releaseAcceptance, 'not_closed')
    assert.equal(result.packageFlow, 'development_bundle')
    assert.equal(result.evidence.formalRelease, false)
  } finally {
    await rm(dev.root, { recursive: true, force: true })
  }
})

test('only a verified notarized signature can close the release gate', async () => {
  const release = await bundle('release')
  try {
    const baseline = buildDesktopFlowReport({ packagePath: release.directory, platform: process.platform, arch: process.arch })
    const session = measuredSession(baseline)
    session.signature = {
      status: 'signed_unnotarized',
      tool: 'codesign',
      notarization: 'rejected',
      verifyStatus: 0,
      assessStatus: 1,
      identifier: 'com.futureox.desgin',
      authority: 'Developer ID Application: Example (TEAMID)',
      team: 'TEAMID',
    }
    const unsigned = assessObservedDesktopSession(baseline, session)
    assert.equal(unsigned.releaseAcceptance, 'not_closed')
    session.signature = {
      status: 'verified',
      tool: 'codesign',
      notarization: 'accepted',
      verifyStatus: 0,
      assessStatus: 0,
      identifier: 'com.futureox.desgin',
      authority: 'Developer ID Application: Example (TEAMID)',
      team: 'TEAMID',
    }
    const closed = assessObservedDesktopSession(baseline, session)
    assert.equal(closed.releaseAcceptance, 'closed')
    assert.equal(closed.packageFlow, 'closed')
    assert.equal(closed.evidence.formalRelease, true)
    assert.equal(closed.evidence.kind, 'signed_release_bundle')
    assert.equal(closed.evidence.signature, 'verified')
    assert.equal(closed.blockedOfficialSteps.find(step => step.id === 'disk_image_or_system_installer').status, 'not_run')
  } finally {
    await rm(release.root, { recursive: true, force: true })
  }
})

test('an installed linux deb can pass the desktop steps without closing signed acceptance', async () => {
  const release = await bundle('release')
  const debSha = 'd'.repeat(64)
  try {
    const baseline = bindInstalledDeb(
      buildDesktopFlowReport({ packagePath: release.directory, platform: process.platform, arch: process.arch }),
      { debPath: '/tmp/futureox-design.deb', debSha256: debSha },
    )
    const session = measuredSession(baseline)
    session.packageSha256 = debSha
    session.installer = { linuxDeb: 'installed' }
    const payload = baseline.package.payloadSha256
    session.observation.install.method = 'dpkg'
    session.observation.install.installer = 'deb'
    session.observation.install.debSha256 = debSha
    session.observation.install.sourceSha256 = debSha
    session.observation.install.installedSha256 = payload
    session.observation.install.afterSha256 = payload
    session.observation.runtime.acceptanceHook = false
    session.observation.runtime.profileSource = 'private-home'
    session.observation.runtime.privateHome = '/tmp/fx-private-home'
    session.observation.runtime.userData = '/tmp/fx-private-home/.config/futureox-desgin'
    session.observation.runtime.realHome = '/home/ubuntu'
    const passed = assessObservedDesktopSession(baseline, session)
    assert.equal(passed.package.sha256, debSha)
    assert.notEqual(passed.package.payloadSha256, debSha)
    assert.equal(passed.steps.every(step => step.status === 'passed' && step.packageSha256 === debSha), true)
    assert.equal(passed.packageFlow, 'executed_unsigned_release')
    assert.equal(passed.releaseAcceptance, 'not_closed')
    assert.equal(passed.evidence.formalRelease, false)
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'disk_image_or_system_installer').status, 'linux_deb_installed')
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'macos_signed_notarized_package').status, process.platform === 'darwin' ? 'not_run' : 'blocked')
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'windows_authenticode_package').status, process.platform === 'win32' ? 'not_run' : 'blocked')

    const copied = measuredSession(baseline)
    copied.packageSha256 = debSha
    copied.observation.install.method = 'dpkg'
    copied.observation.install.installer = 'deb'
    copied.observation.install.debSha256 = debSha
    copied.observation.install.sourceSha256 = debSha
    copied.observation.install.installedSha256 = debSha
    copied.observation.install.afterSha256 = debSha
    copied.observation.runtime.acceptanceHook = false
    copied.observation.runtime.profileSource = 'private-home'
    copied.observation.runtime.privateHome = '/home/ubuntu'
    copied.observation.runtime.userData = '/home/ubuntu/.config/futureox-desgin'
    copied.observation.runtime.realHome = '/home/ubuntu'
    const rejected = assessObservedDesktopSession(baseline, copied)
    assert.equal(rejected.steps.find(step => step.id === 'install').status, 'failed')
    assert.equal(rejected.steps.find(step => step.id === 'open').status, 'failed')
    assert.equal(rejected.releaseAcceptance, 'not_closed')
  } finally {
    await rm(release.root, { recursive: true, force: true })
  }
})

test('a mounted DMG keeps the installer digest and the copied app digest distinct', async () => {
  const release = await bundle('release')
  try {
    const baseline = bindInstalledDmg(buildDesktopFlowReport({ packagePath: release.directory }), {
      dmgPath: '/tmp/Futureox.dmg', dmgSha256: SHA,
    })
    const session = measuredSession(baseline)
    session.installer = { macDmg: 'copied' }
    const payload = baseline.package.payloadSha256
    Object.assign(session.observation.install, {
      method: 'hdiutil', installer: 'dmg', dmgSha256: SHA, payloadSha256: payload,
      installedSha256: payload, afterSha256: payload,
    })
    const passed = assessObservedDesktopSession(baseline, session)
    assert.equal(passed.packagePath, '/tmp/Futureox.dmg')
    assert.equal(passed.releaseAcceptance, 'not_closed')
    assert.equal(passed.steps.every(step => step.status === 'passed' && step.packageSha256 === SHA), true)
    assert.equal(passed.blockedOfficialSteps.find(step => step.id === 'disk_image_or_system_installer').status, 'macos_dmg_copied')
    session.observation.install.afterSha256 = HASH_A
    assert.equal(assessObservedDesktopSession(baseline, session).steps.find(step => step.id === 'install').status, 'failed')
  } finally {
    await rm(release.root, { recursive: true, force: true })
  }
})

test('portable Windows ZIP reports bind the published digest, the private extracted tree and the runtime profile', async () => {
  const release = await bundle('release')
  try {
    const baseline = bindInstalledZip(buildDesktopFlowReport({ packagePath: release.directory }), {
      zipPath: '/downloads/release.zip', zipSha256: SHA,
    })
    baseline.platform = 'win32'
    const session = measuredSession(baseline)
    const payload = baseline.package.payloadSha256
    const runtime = session.observation.runtime
    Object.assign(session.observation.install, {
      method: 'system-tar', installer: 'portable_zip', zipSha256: SHA, sourceSha256: SHA,
      payloadSha256: payload, installedSha256: payload, afterSha256: payload,
    })
    Object.assign(runtime, {
      acceptanceHook: false, profileSource: 'windows-private-profile', privateHome: '/private-test-root',
      userData: '/private-test-root/AppData/Roaming/editor', requestedUserData: '/private-test-root/AppData/Roaming/editor',
      explicitUserDataSwitch: true,
    })
    const step = id => assessObservedDesktopSession(baseline, session).steps.find(entry => entry.id === id).status
    assert.equal(step('install'), 'passed')
    assert.equal(step('open'), 'passed')
    runtime.explicitUserDataSwitch = false
    assert.notEqual(step('open'), 'passed')
    runtime.explicitUserDataSwitch = true
    session.observation.install.afterSha256 = SHA
    assert.notEqual(step('install'), 'passed')
  } finally {
    await rm(release.root, { recursive: true, force: true })
  }
})

test('Windows Authenticode reports the actual executable signer independently from a portable ZIP', () => {
  const target = "C:\\private test\\owner's app\\futureox-desgin.exe"
  const inspect = status => inspectHostSignature({
    platform: 'win32', windowsExecutable: target,
    run(command, args) {
      assert.ok(command.endsWith('powershell.exe'))
      const encoded = Buffer.from(args.at(-1), 'base64').toString('utf16le')
      assert.ok(encoded.includes("Get-AuthenticodeSignature -LiteralPath 'C:\\private test\\owner''s app\\futureox-desgin.exe'"))
      return { status: 0, stdout: JSON.stringify({ status, thumbprint: 'a'.repeat(40) }) }
    },
  })
  assert.equal(inspect('NotSigned').status, 'unsigned_windows_executable')
  assert.equal(inspect('Valid').status, 'verified_windows_executable')
  assert.equal(inspect('NotTrusted').status, 'failed')
})

test('a historical published app verifies each declared file with its recorded native set', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-historical-macos-'))
  try {
    const app = path.join(root, 'Futureox.app')
    const resources = path.join(app, 'Contents/Resources')
    const publishedNativePaths = ['sidecar/futureox-design-desktop-backend',
      'bin/design-render', 'bin/design-prepare', 'bin/futureox-design-agent']
    const entries = []
    for (const installPath of publishedNativePaths) {
      const file = path.join(resources, installPath)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, installPath)
      const { sha256, size } = hashReadonlyFile(file)
      entries.push({ kind: 'native', installPath, sha256, size, present: true })
    }
    entries.push({ kind: 'native', installPath: 'bin/ffmpeg', sha256: null, size: null, present: false })
    await writeFile(path.join(resources, 'resource-list.json'), JSON.stringify({
      schema: 1, profile: 'release', platform: 'darwin', arch: 'arm64', entries,
    }))
    const host = { platform: 'darwin', arch: 'arm64' }
    assert.equal(describePackage(app, host).resources.declaredVersusBytes.status, 'mismatch')
    const described = () => describePackage(app, { ...host, publishedNativePaths })
    assert.equal(described().resources.declaredVersusBytes.status, 'match')
    assert.equal(planReleaseLaunch(described(), host).canLaunch, true)
    await writeFile(path.join(resources, 'bin/design-render'), 'different bytes')
    assert.deepEqual(planReleaseLaunch(described(), host).blockers, ['resource_mismatch'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('linux does not invent a codesign result', () => {
  let called = false
  const signature = inspectHostSignature({
    platform: 'linux',
    packagePath: '/tmp/futureox-bundle',
    run() { called = true; return { status: 0, stdout: '', stderr: '' } },
  })
  assert.equal(called, false)
  assert.equal(signature.status, 'not_run')
  assert.equal(signature.notarization, 'not_run')
  assert.equal(officialPackageBlockers('linux', signature).find(step => step.id === 'macos_signed_notarized_package').status, 'blocked')
  const display = [
    'Identifier=com.futureox.desgin',
    'Authority=Developer ID Application: Example (TEAMID)',
    'TeamIdentifier=TEAMID',
  ].join('\n')
  assert.deepEqual(parseCodesignDisplay(display), {
    identifier: 'com.futureox.desgin',
    authority: 'Developer ID Application: Example (TEAMID)',
    team: 'TEAMID',
  })
  assert.equal(parseCodesignDisplay('Identifier=com.futureox.desgin\nAuthority=not set\nTeamIdentifier=not set'), null)
  const verified = inspectHostSignature({
    platform: 'darwin',
    packagePath: '/tmp/Futureox.app',
    run(command, args) {
      if (args[0] === '-dv') return { status: 0, stdout: display, stderr: '' }
      return { status: 0, stdout: 'accepted', stderr: '' }
    },
  })
  assert.equal(verified.status, 'verified')
  assert.equal(verified.notarization, 'accepted')
  const unnotarized = inspectHostSignature({
    platform: 'darwin',
    packagePath: '/tmp/Futureox.app',
    run(command, args) {
      if (command === 'spctl') return { status: 3, stdout: '', stderr: 'rejected' }
      if (args[0] === '-dv') return { status: 0, stdout: display, stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(unnotarized.status, 'signed_unnotarized')
  assert.equal(unnotarized.notarization, 'rejected')
})

test('attachMacDmgReadonly stages a verified private DMG copy when hdiutil reports the source DMG busy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-dmg-busy-'))
  try {
    const dmg = path.join(root, 'futureox-design-0.0.0.1-macos-arm64.dmg')
    await writeFile(dmg, 'fake-dmg-payload-bytes')
    const dmgSha256 = hashReadonlyFile(dmg).sha256
    const output = path.join(root, 'out')
    await mkdir(output, { recursive: true })
    const calls = []
    const handle = await attachMacDmgReadonly(dmg, output, dmgSha256, {
      run(command, args) {
        calls.push({ command, args })
        if (args[0] === 'attach' && args.at(-1) === dmg) {
          return { status: 1, stdout: '', stderr: 'hdiutil: attach failed - Resource busy\n' }
        }
        return { status: 0, stdout: '', stderr: '' }
      },
    })
    assert.ok(handle.stagedImage && handle.stagedImage.startsWith(output + path.sep))
    assert.notEqual(handle.stagedImage, dmg)
    assert.equal(hashReadonlyFile(handle.stagedImage).sha256, dmgSha256)
    await handle.detach()
    assert.equal(calls.filter(item => item.args[0] === 'attach').length, 2)
    assert.equal(calls.filter(item => item.args[0] === 'detach').length, 1)
    await assert.rejects(
      attachMacDmgReadonly(dmg, output, '0'.repeat(64), {
        run(_command, args) {
          if (args[0] === 'attach') return { status: 1, stdout: '', stderr: 'Resource busy' }
          return { status: 0, stdout: '', stderr: '' }
        },
      }),
      /Staged DMG copy hash does not match/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('enterCanvas tolerates a disabled home resume button detaching when open-file mounts the canvas automatically', async () => {
  let checks = 0
  let clicked = 0
  const page = {
    locator(selector) {
      assert.equal(selector, '[data-testid="canvas"]')
      return {
        async isVisible() {
          checks += 1
          return checks >= 3
        },
        async waitFor() {
          throw new Error('should not fall through to final waitFor when canvas becomes visible')
        },
      }
    },
    getByRole() {
      return {
        first() {
          return {
            async isEnabled() {
              return false
            },
            async click() {
              clicked += 1
              throw new Error('disabled resume button should not be clicked')
            },
          }
        },
      }
    },
  }
  await enterCanvas(page, { timeout: 2000, pollMs: 5 })
  assert.equal(clicked, 0)
  assert.ok(checks >= 3)
})

test('workspace acceptance waits for an autosaved edit and a later undo on the same row', async () => {
  const base = { documentId: 'row', name: 'original', revision: 7, ids: ['layer'] }
  const calls = []
  let current = { ...base, name: 'edited', revision: 8, save: '已自动保存到工作副本，磁盘文件未更新' }
  const page = {
    async waitForFunction(_fn, input) { calls.push(['ui', input.name, input.undo]) },
    async evaluate(_fn, id) { calls.push(['read', id]); return current },
  }
  const after = await waitForSavedEdit(page, base, 'edited')
  current = { ...base, revision: 9, save: '已保存到磁盘文件' }
  const undo = await waitForSavedEdit(page, after, 'original', { undo: true })
  assert.equal(undo.revision, 9)
  assert.deepEqual(calls, [['ui', 'edited', false], ['read', 'row'], ['ui', 'original', true], ['read', 'row']])
})

test('a new title alone cannot certify a persisted edit', async () => {
  const base = { documentId: 'row', name: 'before', revision: 7, ids: ['layer'] }
  const valid = { ...base, name: 'after', revision: 8, save: '已自动保存到工作副本' }
  await Promise.all([{ revision: 7 }, { documentId: 'other' }, { ids: ['other'] },
    { save: '自动保存中…' }, { save: '已保存到磁盘文件' }, { save: '已自动保存失败' }].map(async invalid => {
    const page = { async waitForFunction() {}, async evaluate() { return { ...valid, ...invalid } } }
    await assert.rejects(waitForSavedEdit(page, base, 'after', { timeout: 25 }), /workspace revision timed out/)
  }))
})


test('the protected original stays read-only while the private editor input is writable and byte-identical', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fx-session-edit-'))
  const original = path.join(dir, 'original.fd')
  t.after(async () => {
    await chmod(original, 0o600)
    await rm(dir, { recursive: true, force: true })
  })
  const data = Buffer.from('FXDK fixture')
  await writeFile(original, data)
  await chmod(original, 0o444)
  let opens = 0
  const admit = async file => {
    opens++
    assert.deepEqual(await readFile(file), data)
    await writeFile(path.join(dir, '.' + path.basename(file) + '.futureox-lock'), '', { flag: 'wx' })
  }
  const editable = await prepareEditableFixture(original, admit)
  assert.equal(opens, 1)
  assert.deepEqual((await readdir(dir)).sort(), ['.editable.fd.futureox-lock', 'editable.fd', 'original.fd'])
  assert.notEqual(editable, original)
  assert.deepEqual(await readFile(editable), data)
  assert.equal((await stat(original)).mode & 0o222, 0)
  assert.ok((await stat(editable)).mode & 0o200)
  await writeFile(editable, 'separate file')
  assert.deepEqual(await readFile(original), data)
  await assert.rejects(prepareEditableFixture(original, admit), { code: 'EEXIST' })
  assert.equal(opens, 1)
})
