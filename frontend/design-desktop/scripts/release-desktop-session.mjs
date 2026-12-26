// Launch an installed release-profile bundle and record issue #85's desktop flow.
// A source tree, desktop-dev profile, or hashed-but-unopened installer cannot pass.
// A Linux DEB uses dpkg. A macOS DMG supplies a verified app from a read-only mount.
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { createHash } from 'node:crypto'
import { execFile, spawnSync } from 'node:child_process'
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync, lstatSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closePackagedElectron as closeApp } from '../../../scripts/lib/test-scratch.mjs'
import { Sidecar } from '../src/sidecar.mjs'
import { describePackage, hashPackageIdentity, hashReadonlyFile, verifyPublishedInstallerFile } from './release-package-resources.mjs'
import { assertProductName, bundleLaunchContract, readAsarFile, readAsarJson, resolveInstalledBundle, workspaceSelectionSeed } from './release-deb-install.mjs'
import { assessObservedDesktopSession, bindInstalledDeb, bindInstalledDmg, bindInstalledZip, desktopFlowBaseline, inspectHostSignature, labelWindowsSidecarCandidate, officialPackageBlockers, planReleaseLaunch, windowsWorkspaceStartupFailed } from './release-session-report.mjs'
import { stageWindowsSidecarCandidate, stageWindowsZip } from './release-windows-zip.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = path.resolve(desktop, '../..')
const requireClient = createRequire(path.join(core, 'frontend/design-client/package.json'))

function option(name) {
  const prefix = `--${name}=`
  const found = process.argv.find(value => value.startsWith(prefix))
  return found ? found.slice(prefix.length) : null
}

function nodeKey(ids) {
  return createHash('sha256').update([...ids].sort().join('\n')).digest('hex')
}

function directoryNames(directory) {
  return readdir(directory).then(names => names.sort())
}

export function bundleExecutable(bundle, platform = process.platform) {
  const name = platform === 'win32' ? 'futureox-design.exe' : 'futureox-desgin'
  if (platform === 'darwin' && existsSync(bundle) && lstatSync(bundle).isDirectory()) {
    if (path.extname(bundle) === '.app') return path.join(bundle, 'Contents', 'MacOS', name)
    const apps = readdirSync(bundle).filter(name => name.endsWith('.app'))
    if (apps.length === 1) return path.join(bundle, apps[0], 'Contents', 'MacOS', name)
  }
  return path.join(bundle, name)
}

async function withSidecar(binary, recovery, fn) {
  const sidecar = new Sidecar(binary, recovery)
  try {
    const health = await sidecar.request('health')
    if (health.protocolVersion !== 1) throw new Error(`Backend protocol mismatch: ${health.protocolVersion}`)
    return await fn(sidecar, health)
  } finally {
    if (!(await sidecar.stop())) throw new Error('Packaged sidecar did not stop')
  }
}

function minimalDocument() {
  return {
    schemaVersion: 6,
    id: '10000000-0000-0000-0000-000000000001',
    name: 'Release acceptance original',
    pages: [{ id: '10000000-0000-0000-0000-000000000002', name: 'Page', background: '#ffffff', children: [] }],
    nodes: {},
  }
}

async function prepareOriginal(source, destination) {
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
  const bytes = await readFile(source)
  await writeFile(destination, bytes, { flag: 'wx', mode: 0o644 })
  return destination
}

// Document admission enforces the filesystem's read-only bit. Keep the
// original protected for the refusal check and edit a separate private file.
// Do not use copyFile here: on some hosts it would carry the read-only mode.
export async function prepareEditableFixture(originalPath, admit) {
  const file = path.join(path.dirname(originalPath), 'editable.fd')
  await writeFile(file, await readFile(originalPath), { flag: 'wx', mode: 0o600 })
  // The desktop backend creates a persistent sibling lock on first writable
  // open. Establish it before taking the directory baseline, just as we do
  // for original.fd. Never filter unexpected files from the comparison.
  await admit(file)
  return file
}

export function retainDisplayAuthority(env, privateHome, authorityFile, platform = process.platform) {
  const next = { ...env }
  delete next.FUTUREOX_ACCEPTANCE_PROFILE
  if (next.XAUTHORITY && !path.isAbsolute(next.XAUTHORITY)) next.XAUTHORITY = path.resolve(next.XAUTHORITY)
  if (platform === 'darwin') {
    next.CFFIXED_USER_HOME = privateHome
    return next
  }
  if (platform === 'win32') {
    next.USERPROFILE = privateHome
    next.APPDATA = path.join(privateHome, 'AppData', 'Roaming')
    next.LOCALAPPDATA = path.join(privateHome, 'AppData', 'Local')
  }
  next.HOME = privateHome
  next.XDG_CONFIG_HOME = path.join(privateHome, '.config')
  next.XDG_DATA_HOME = path.join(privateHome, '.local', 'share')
  next.XDG_CACHE_HOME = path.join(privateHome, '.cache')
  // X11 looks in $HOME/.Xauthority after HOME moves. Keep the existing cookie
  // path so a private home can open the current display without storing user data there.
  if (!next.XAUTHORITY && next.DISPLAY && typeof authorityFile === 'string' && path.isAbsolute(authorityFile)) {
    next.XAUTHORITY = authorityFile
  }
  return next
}

function existingXauthority() {
  const home = homedir()
  if (!home) return null
  const candidate = path.join(home, '.Xauthority')
  try {
    if (!statSync(candidate).isFile()) return null
    return realpathSync(candidate)
  } catch {
    return null
  }
}

function launchEnv(profile, launch = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)) continue
    env[key] = value
  }
  env.ELECTRON_ENABLE_SECURITY_WARNINGS = 'true'
  if (launch.privateHome) return retainDisplayAuthority(env, launch.privateHome, existingXauthority())
  env.FUTUREOX_ACCEPTANCE_PROFILE = profile
  return env
}

async function readCanvas(page, documentId) {
  return page.evaluate(async documentId => {
    const presentation = document.querySelector('.kernel-presentation')
    const shell = document.querySelector('.app-shell')
    const list = await window.coreDesktop.workspace.list()
    if (list.status !== 'ok') throw new Error(list.message || list.code || 'workspace list failed')
    const entry = list.documents.filter(document => !document.deleted && (!documentId || document.id === documentId)).sort((left, right) => right.updatedAt - left.updatedAt)[0]
    let name = null, revision = null
    let ids = []
    if (entry) {
      const opened = await window.coreDesktop.workspace.open({ id: entry.id })
      if (opened.status !== 'ok') throw new Error(opened.message || opened.code || 'workspace open failed')
      const parsed = JSON.parse(opened.documentJson)
      name = parsed.name
      revision = opened.revision
      ids = Object.keys(parsed.nodes || {})
    }
    return {
      ready: shell?.getAttribute('data-desktop-ready') === 'true',
      save: document.querySelector('.save-status')?.textContent || '',
      zoom: presentation?.getAttribute('data-camera-zoom'),
      presentationReady: presentation?.getAttribute('data-presentation-ready') === 'true',
      name,
      ids,
      documentId: entry?.id,
      revision,
      renderer: document.querySelector('canvas.kernel-surface')?.getAttribute('data-renderer') || null,
    }
  }, documentId)
}

// Observe the editor first. Reopening SQLite on every UI poll competes with
// the autosave under test and can read a different, recently touched tab.
export async function waitForSavedEdit(page, previous, name, { undo = false, timeout = 30000 } = {}) {
  const stage = undo ? 'undo' : 'edit'
  if (!previous.documentId || !Number.isSafeInteger(previous.revision)) throw Error('Missing workspace baseline')
  await page.waitForFunction(({ name, undo }) => {
    const title = document.querySelector('[aria-label="文档名称"]')
    const shell = document.querySelector('.app-shell')
    const status = document.querySelector('.save-status')?.textContent || ''
    return title?.value === name && document.activeElement !== title &&
      shell?.getAttribute('aria-busy') !== 'true' && !status.includes('失败') &&
      (status.includes('已自动保存') || (undo && status.includes('已保存到磁盘文件')))
  }, { name, undo }, { timeout, polling: 150 })
  return waitFor(
    () => readCanvas(page, previous.documentId),
    current => current.documentId === previous.documentId && Number.isSafeInteger(current.revision) &&
      current.revision > previous.revision && current.name === name &&
      nodeKey(current.ids) === nodeKey(previous.ids) && !current.save.includes('失败') &&
      (current.save.includes('已自动保存') || (undo && current.save.includes('已保存到磁盘文件'))),
    timeout, stage + ' workspace revision',
  )
}

async function waitFor(read, ready, timeout, label) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    try {
      const value = await read()
      if (ready(value)) return value
      last = value
    } catch (error) {
      last = error?.message || String(error)
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (last && typeof last === 'object' && Array.isArray(last.ids)) {
    throw new Error(`${label} timed out (ready=${last.ready}, presentation=${last.presentationReady}, nodes=${last.ids.length}, revision=${last.revision})`)
  }
  throw new Error(`${label} timed out: ${typeof last === 'string' ? last : JSON.stringify(last)}`)
}

async function hostFacts(app, installRoot) {
  const facts = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(value => value.webContents.getURL().startsWith('design-app:'))
    if (!window) throw new Error('Packaged design window is absent')
    const preferences = window.webContents.getLastWebPreferences()
    return {
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      userData: app.getPath('userData'),
      execPath: process.execPath,
      resourcesPath: process.resourcesPath,
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
      argv: process.argv,
      sandbox: preferences.sandbox,
      contextIsolation: preferences.contextIsolation,
      nodeIntegration: preferences.nodeIntegration,
      webSecurity: preferences.webSecurity,
    }
  })
  const userData = realpathSync(facts.userData)
  const execPath = realpathSync(facts.execPath)
  const resourcesPath = realpathSync(facts.resourcesPath)
  const sidecar = path.join(resourcesPath, 'sidecar', `futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`)
  return {
    ...facts,
    userData,
    execPath,
    resourcesPath,
    sidecarSha256: hashReadonlyFile(sidecar).sha256,
    profileSource: userData === installRoot || userData.startsWith(installRoot + path.sep) ? 'acceptance-profile' : 'other',
    acceptanceProfile: facts.argv.includes(`--desktop-acceptance-profile=${installRoot}`) || process.env.FUTUREOX_ACCEPTANCE_PROFILE === installRoot,
  }
}

async function windowsStartupFacts(app, requested) {
  try {
    let timer
    const main = await Promise.race([app.evaluate(({ app, BrowserWindow, webContents }, expected) => {
      const fs = process.getBuiltinModule('node:fs'), paths = process.getBuiltinModule('node:path')
      const actual = app.getPath('userData')
      const same = (left, right) => {
        try { return fs.realpathSync(left).toLowerCase() === fs.realpathSync(right).toLowerCase() } catch { return false }
      }
      const windows = BrowserWindow.getAllWindows().filter(window => !window.isDestroyed())
      return { mainReady: app.isReady(), exactPrivateProfile: same(actual, expected),
        userDataSwitchMatches: same(app.commandLine.getSwitchValue('user-data-dir'), expected),
        selectionSeedExists: fs.existsSync(paths.join(actual, 'workspace-selection-v1.json')),
        packageMainActive: app.isPackaged && app.getAppPath().replaceAll('\\','/').endsWith('/resources/app.asar'),
        holdsSingleInstanceLock: app.hasSingleInstanceLock(),
        secondInstanceListeners: app.listenerCount('second-instance'), beforeQuitListeners: app.listenerCount('before-quit'),
        recoveryExists: fs.existsSync(paths.join(actual, 'recovery-v1')),
        catalogExists: fs.existsSync(paths.join(actual, 'catalog-v1.sqlite3')),
        workspaceExists: fs.existsSync(paths.join(actual, 'workspace-v1.sqlite3')),
        browserWindowCount: windows.length, visibleWindowCount: windows.filter(window => window.isVisible()).length,
        designRendererCount: webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.getURL().startsWith('design-app:')).length }
    }, requested), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Main probe deadline')), 5000) })]).finally(() => clearTimeout(timer))
    return { ...main, playwrightWindowCount: app.windows().length, cdpPageCount: app.context().pages().length }
  } catch { return { mainProbeAvailable: false } }
}

function windowsWorkspacePrompt(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Missing test Electron process ID')
  // v0.0.0.1 can ask for its workspace before creating an Electron window.
  // Only operate on the exact released chooser owned by this launch.
  const script = `
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
try {
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClient
$own=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,${pid})
$expires=(Get-Date).AddSeconds(16)
while((Get-Date) -lt $expires) {
  $windows=[Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,$own)
  foreach($win in $windows) {
    if ($win.Current.Name -match 'JavaScript Error|^Error$|应用程序错误|应用错误') { 'native_startup_error_dialog'; exit 0 }
    if ($win.Current.Name -eq '工作区未打开') { 'workspace_error_dialog'; exit 0 }
    if ($win.Current.Name -ne '选择本地工作区') { continue }
    $named=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'打开原默认工作区')
    $button=$win.FindFirst([Windows.Automation.TreeScope]::Descendants,$named)
    if ($null -ne $button -and $button.Current.IsEnabled) {
      $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      'selected_private_default'; exit 0
    }
  }
  Start-Sleep -Milliseconds 300
}
'no_workspace_chooser'
} catch { 'uia_' + $_.Exception.GetType().Name }`
  const command = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise(resolve => execFile(command, ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    { timeout: 35000, windowsHide: true }, (error, output) => {
      const status = output.trim()
      resolve(!error && /^(?:selected_private_default|workspace_error_dialog|native_startup_error_dialog|no_workspace_chooser|uia_[A-Za-z]+)$/.test(status)
        ? status : error?.killed ? 'uia_deadline' : 'uia_unavailable')
    }))
}

async function isolatedWindowsWindow(electron, executable, profile, launch) {
  // The released manual-validation entry starts the same packaged application
  // with a new private profile and no first-run chooser. Its result is a
  // diagnostic control, never substituted for the original twelve-step flow.
  const temp = await mkdtemp(path.join(launch.privateHome, 'isolated-control-'))
  let control
  const facts = { reachedMain: false, privateProfile: false, designPage: false }
  try {
    control = await electron.launch({ executablePath: executable, cwd: path.dirname(executable), chromiumSandbox: true,
      args: ['--core-cpu-only', '--desktop-isolated-profile'],
      env: { ...launchEnv(profile, launch), TMPDIR: temp, TMP: temp, TEMP: temp }, timeout: 25000 })
    facts.reachedMain = true
    let timer
    facts.privateProfile = await Promise.race([control.evaluate(({ app }, root) => {
      const paths = process.getBuiltinModule('node:path')
      return app.getPath('userData').toLowerCase().startsWith(root.toLowerCase() + paths.sep)
    }, temp), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Private profile probe deadline')), 5000) })]).finally(() => clearTimeout(timer))
    if (facts.privateProfile) {
      const page = await control.firstWindow({ timeout: 20000 })
      await page.waitForURL(/^design-app:/, { timeout: 15000, waitUntil: 'domcontentloaded' })
      facts.designPage = true
    }
  } catch { /* Preserve the individually completed native control observations. */ }
  finally { if (control) await closeApp(control) }
  return facts
}

async function launchPackaged(electron, executable, profile, extraArgs, logs, launch = {}) {
  launch.onStage?.('launch_electron')
  const app = await electron.launch({
    executablePath: executable,
    args: ['--core-cpu-only', ...(launch.windowsUserData ? ['--user-data-dir=' + launch.windowsUserData] : []), ...extraArgs],
    cwd: path.dirname(executable),
    env: launchEnv(profile, launch),
    chromiumSandbox: true,
    timeout: 90000,
  })
  launch.onStage?.('wait_for_electron_window')
  app.process().stdout?.on('data', chunk => logs.push(String(chunk)))
  app.process().stderr?.on('data', chunk => logs.push(String(chunk)))
  let chooser
  try {
    if (launch.windowsUserData) {
      const before = await windowsStartupFacts(app, launch.windowsUserData)
      launch.windowsFacts.before = before
      launch.checkpoint?.()
      if (before.exactPrivateProfile === false) throw new Error('Installed Windows app did not select the requested private profile')
      if (before.exactPrivateProfile && before.browserWindowCount === 0) chooser = windowsWorkspacePrompt(app.process().pid)
    }
    const existing = launch.windowsUserData && app.context().pages().find(candidate => candidate.url().startsWith('design-app:'))
    const page = existing || await app.firstWindow({ timeout: 90000 })
    if (process.platform === 'darwin') await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.setFocusable(false)
      window.setIgnoreMouseEvents(true)
      // The current isolated acceptance profile paints without revealing its
      // window. Older packages still need their normal inactive presentation.
      if (!process.env.FUTUREOX_ACCEPTANCE_PROFILE) window.showInactive()
    })
    page.on('pageerror', error => logs.push(`pageerror ${error}\n`))
    await page.waitForURL(/^design-app:/, { timeout: 90000, waitUntil: 'domcontentloaded' })
    return { app, page }
  } catch (error) {
    if (launch.windowsUserData) {
      launch.windowsFacts.after = await windowsStartupFacts(app, launch.windowsUserData)
      if (chooser) launch.windowsFacts.chooser = await chooser
      launch.checkpoint?.()
    }
    await closeApp(app)
    if (launch.windowsUserData && !launch.windowsFacts.after?.browserWindowCount) {
      launch.windowsFacts.isolatedControl = await isolatedWindowsWindow(electron, executable, profile, launch)
      launch.checkpoint?.()
    }
    throw error
  } finally {
    if (chooser) launch.windowsFacts.chooser = await chooser
  }
}

export async function enterCanvas(page, { timeout = 30000, pollMs = 100 } = {}) {
  const canvas = page.locator('[data-testid="canvas"]')
  const resume = page.getByRole('button', { name: /^(?:继续编辑|Continue editing)/i }).first()
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await canvas.isVisible().catch(() => false)) return
    if (await resume.isEnabled().catch(() => false)) {
      await resume.click({ timeout: 2000 }).catch(() => {})
      if (await canvas.isVisible().catch(() => false)) return
    }
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
  await canvas.waitFor({ state: 'visible', timeout: 5000 })
}

async function clickMenu(app, selector) {
  await app.evaluate(({ Menu }, selector) => {
    const labels = Array.isArray(selector) ? selector : null
    const walk = menu => {
      if (!menu) return null
      for (const item of menu.items) {
        if (labels ? labels.includes(item.label) : item.accelerator === selector) return item
        const nested = item.submenu ? walk(item.submenu) : null
        if (nested) return nested
      }
      return null
    }
    const item = walk(Menu.getApplicationMenu())
    if (!item) throw new Error(`Menu item ${JSON.stringify(selector)} is missing`)
    item.click()
  }, selector)
}

async function installSaveDialog(app, paths) {
  await app.evaluate(({ dialog }, queue) => {
    const pending = [...queue]
    globalThis.__futureoxSaveDialogCalls = 0
    const original = dialog.showSaveDialog.bind(dialog)
    dialog.showSaveDialog = async () => {
      globalThis.__futureoxSaveDialogCalls += 1
      const next = pending.shift()
      if (!next) return { canceled: true }
      return { canceled: false, filePath: next }
    }
    globalThis.__futureoxRestoreSaveDialog = () => { dialog.showSaveDialog = original }
  }, paths)
}

async function dialogCalls(app) {
  return app.evaluate(() => globalThis.__futureoxSaveDialogCalls || 0)
}

async function restoreSaveDialog(app) {
  if (!app) return
  await app.evaluate(() => {
    if (typeof globalThis.__futureoxRestoreSaveDialog === 'function') globalThis.__futureoxRestoreSaveDialog()
  }).catch(() => {})
}

async function verifyPublishedInstaller(verificationPath, installerPath) {
  const verification = JSON.parse(await readFile(verificationPath, 'utf8'))
  return verifyPublishedInstallerFile(installerPath, verification, `${process.platform}-${process.arch}`).sha256
}

async function readVerification(verificationPath, resourcesRoot, installerPath = null) {
  const verification = JSON.parse(await readFile(verificationPath, 'utf8'))
  const archive = path.join(resourcesRoot, 'app.asar')
  const actual = hashReadonlyFile(archive).sha256
  const sidecarName = `sidecar/futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`
  const sidecar = path.join(resourcesRoot, sidecarName)
  const sidecarHash = hashReadonlyFile(sidecar).sha256
  const triple = `${process.platform}-${process.arch}`
  const release = verification.packages?.[triple]
  if (release && verification.build) {
    if (verification.build.profile !== 'release') throw new Error(`release verification profile is ${verification.build.profile}, not release`)
    if (installerPath) verifyPublishedInstallerFile(installerPath, verification, triple)
    if (release.appAsarSha256 !== actual) throw new Error('release verification app.asar hash does not match this bundle')
    if (release.nativeSha256?.[sidecarName] !== sidecarHash) throw new Error('release verification sidecar hash does not match this bundle')
    const publishedNativePaths = Object.keys(release.nativeSha256)
    for (const name of publishedNativePaths) {
      if (!/^(?:bin|sidecar)\/[a-zA-Z0-9._-]+$/.test(name)) throw new Error('Invalid native path in release verification')
      if (name !== sidecarName && hashReadonlyFile(path.join(resourcesRoot, name)).sha256 !== release.nativeSha256[name]) {
        throw new Error(`Release verification native hash does not match ${name}`)
      }
    }
    if (installerPath?.toLowerCase().endsWith('.dmg')) {
      for (const name of ['bin/design-render', 'bin/design-prepare', 'bin/futureox-design-agent']) {
        if (!publishedNativePaths.includes(name)) throw new Error(`Release verification omits ${name}`)
      }
      const wasm = readAsarFile(archive, 'renderer/kernel/design_kernel_bg.wasm')
      if (createHash('sha256').update(wasm).digest('hex') !== release.kernelWasmSha256) {
        throw new Error('Release verification kernel WASM hash does not match this bundle')
      }
    }
    return { path: verificationPath, status: 'matched_release_verification', profile: 'release', appAsar: actual, publishedNativePaths }
  }
  if (verification.status !== 'passed') throw new Error(`package verification status is ${verification.status}`)
  if (verification.platform !== process.platform || verification.arch !== process.arch) throw new Error('package verification platform does not match this host')
  if (verification.build?.profile !== 'release') throw new Error(`package verification profile is ${verification.build?.profile}, not release`)
  if (verification.artifacts?.['app.asar'] !== actual) throw new Error('package verification app.asar hash does not match this bundle')
  if (verification.artifacts?.[sidecarName] !== sidecarHash) throw new Error('package verification sidecar hash does not match this bundle')
  return { path: verificationPath, status: verification.status, profile: verification.build.profile, appAsar: actual }
}

function runCommand(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 180000 })
  return { status: result.status, stdout: result.stdout || '', stderr: (result.stderr || '') + (result.error ? `\n${result.error.message}` : '') }
}

function privileged(command, args) {
  if (typeof process.getuid === 'function' && process.getuid() !== 0) return runCommand('sudo', ['-n', command, ...args])
  return runCommand(command, args)
}

async function installLinuxDeb(debPath, output, verifiedSha256) {
  const root = await mkdtemp(path.join(output, 'dpkg-root-'))
  await mkdir(path.join(root, 'var/lib/dpkg/updates'), { recursive: true, mode: 0o755 })
  await mkdir(path.join(root, 'var/lib/dpkg/info'), { recursive: true, mode: 0o755 })
  await writeFile(path.join(root, 'var/lib/dpkg/status'), '')
  await writeFile(path.join(root, 'var/lib/dpkg/available'), '')
  const listed = runCommand('dpkg-deb', ['-c', debPath])
  if (listed.status !== 0) throw new Error(`dpkg-deb could not list the package: ${listed.stderr}`)
  const installed = privileged('dpkg', ['--root', root, '--force-depends', '-i', debPath])
  if (installed.status !== 0) throw new Error(`dpkg could not install the package: ${installed.stderr}`)
  const bundle = resolveInstalledBundle(root, listed.stdout)
  if (!bundle) throw new Error('The installed .deb does not contain a futureox-desgin bundle')
  const contract = bundleLaunchContract(await readFile(path.join(bundle.resources, 'app.asar')))
  const metadata = readAsarJson(path.join(bundle.resources, 'app.asar'), 'package.json')
  return {
    root,
    ...bundle,
    contract,
    productName: metadata.productName || metadata.name,
    debSha256: verifiedSha256,
    tree: hashPackageIdentity(bundle.directory),
    dpkgStatus: installed.status,
    dpkgStderr: installed.stderr,
  }
}

export async function attachMacDmgReadonly(dmgPath, output, dmgSha256, { run = runCommand } = {}) {
  const mount = await mkdtemp(path.join(output, 'dmg-mount-'))
  const attachArgs = image => ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, image]
  let attached = run('/usr/bin/hdiutil', attachArgs(dmgPath))
  let stagedDir = null
  let stagedImage = null
  const removeStage = async () => {
    if (!stagedDir) return
    if (stagedImage) await chmod(stagedImage, 0o600).catch(() => {})
    await rm(stagedDir, { recursive: true, force: true })
  }
  if (attached.status !== 0) {
    // macOS DiskImages rejects a second -mountpoint attach of an already-mounted
    // DMG with EBUSY ("Resource busy"). Stage a verified read-only
    // private copy inside output rather than detaching another session's mount.
    stagedDir = await mkdtemp(path.join(output, 'dmg-image-'))
    stagedImage = path.join(stagedDir, path.basename(dmgPath))
    await copyFile(dmgPath, stagedImage)
    await chmod(stagedImage, 0o444)
    if (hashReadonlyFile(stagedImage).sha256 !== dmgSha256) {
      await removeStage()
      throw new Error('Staged DMG copy hash does not match the verified installer')
    }
    attached = run('/usr/bin/hdiutil', attachArgs(stagedImage))
    if (attached.status !== 0) {
      await removeStage()
      throw new Error(`Could not mount the DMG read-only: ${attached.stderr}`)
    }
  }
  return {
    mount,
    stagedImage,
    async detach() {
      try {
        const detached = run('/usr/bin/hdiutil', ['detach', mount])
        if (detached.status !== 0) throw new Error(`Could not unmount the acceptance disk image: ${detached.stderr}`)
      } finally {
        await removeStage()
      }
    },
  }
}

async function installMacDmg(dmgPath, output, dmgSha256) {
  const handle = await attachMacDmgReadonly(dmgPath, output, dmgSha256)
  const { mount } = handle
  try {
    const apps = (await readdir(mount, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    if (apps.length !== 1) throw new Error('The DMG must contain one application bundle')
    const source = path.join(mount, apps[0].name)
    const payload = hashPackageIdentity(source)
    const root = await mkdtemp(path.join(output, 'dmg-install-'))
    const directory = path.join(root, apps[0].name)
    const copied = runCommand('/usr/bin/ditto', [source, directory])
    if (copied.status !== 0) throw new Error(`Could not copy the DMG application: ${copied.stderr}`)
    const tree = hashPackageIdentity(directory)
    if (!payload.sha256 || payload.sha256 !== tree.sha256) {
      throw Object.assign(new Error('Installed app hash does not match the DMG payload'), { code: 'INSTALL_MISMATCH' })
    }
    if (hashReadonlyFile(dmgPath).sha256 !== dmgSha256) throw new Error('The source DMG changed during installation')
    return { directory, resources: path.join(directory, 'Contents/Resources'), tree, dmgSha256, payloadSha256: payload.sha256 }
  } finally {
    await handle.detach()
  }
}

async function preparePrivateHome(output, productName) {
  const outputPath = await realpath(output)
  const userHome = await realpath(homedir())
  const insideHome = outputPath === userHome || outputPath.startsWith(userHome + path.sep)
  const directory = insideHome && process.platform === 'darwin' ? await realpath(tmpdir()) : outputPath
  const home = await mkdtemp(path.join(directory, 'futureox-release-home-'))
  await chmod(home, 0o700)
  const appData = process.platform === 'darwin' ? 'Library/Application Support' : process.platform === 'win32' ? 'AppData/Roaming' : '.config'
  const config = path.join(home, appData, assertProductName(productName))
  await mkdir(config, { recursive: true, mode: 0o700 })
  await writeFile(path.join(config, 'workspace-selection-v1.json'), workspaceSelectionSeed(), { mode: 0o600 })
  return home
}

async function main() {
  const packagePath = option('package')
  if (!packagePath || !path.isAbsolute(packagePath)) {
    console.error('Usage: node scripts/release-desktop-session.mjs --package=/absolute/release-bundle [--original=/absolute/file.fd] [--verification=/absolute/package-verification.json] [--output=/absolute/empty-dir]')
    process.exit(2)
  }
  const output = option('output')
    ? path.resolve(option('output'))
    : await mkdtemp(path.join(tmpdir(), 'futureox-release-session-'))
  await mkdir(output, { recursive: true, mode: 0o700 })
  const logs = []
  const reached = {}
  const errors = {}
  const observation = { install: {}, runtime: {}, open: {}, navigate: {}, edit: {}, undo: {}, autosave: {}, closeReopen: {}, nativeExport: {}, originals: {} }
  let exitCode = 1
  let stage = 'verify_package', failureCode = null
  let report
  let plan = { canLaunch: false, blockers: ['missing_package'] }
  let launched = false
  let debInstall = null
  let dmgInstall = null
  let zipInstall = null
  let publishedNativePaths
  let launchOptions = {}
  let flowPackage = packagePath
  let signature = { status: 'not_run', notarization: 'not_run' }
  const verificationPath = option('verification') || path.join(path.dirname(packagePath), 'package-verification.json')
  const linuxDeb = process.platform === 'linux' && packagePath.toLowerCase().endsWith('.deb')
  const macDmg = process.platform === 'darwin' && packagePath.toLowerCase().endsWith('.dmg')
  const windowsZip = process.platform === 'win32' && packagePath.toLowerCase().endsWith('.zip')
  const candidateSidecar = option('candidate-sidecar')
  if (candidateSidecar && !windowsZip) throw new Error('A sidecar candidate requires the published ZIP on Windows')
  report = desktopFlowBaseline({ packagePath, platform: process.platform, arch: process.arch, originalPaths: [] })
  report.blockedOfficialSteps = []
  report.signature = signature
  try {
    let bundlePath = packagePath
    if (linuxDeb) {
      const verifiedSha256 = await verifyPublishedInstaller(verificationPath, packagePath)
      debInstall = await installLinuxDeb(packagePath, output, verifiedSha256)
      bundlePath = debInstall.directory
      flowPackage = bundlePath
      launchOptions = debInstall.contract.acceptanceProfile ? {} : { privateHome: await preparePrivateHome(output, debInstall.productName) }
    } else if (macDmg) {
      const verifiedSha256 = await verifyPublishedInstaller(verificationPath, packagePath)
      dmgInstall = await installMacDmg(packagePath, output, verifiedSha256)
      bundlePath = flowPackage = dmgInstall.directory
      observation.verification = await readVerification(verificationPath, dmgInstall.resources, packagePath)
      publishedNativePaths = observation.verification.publishedNativePaths
    } else if (windowsZip) {
      const verification = JSON.parse(await readFile(verificationPath, 'utf8'))
      zipInstall = await stageWindowsZip(packagePath, output, verification)
      observation.verification = await readVerification(verificationPath, zipInstall.resources, packagePath)
      publishedNativePaths = observation.verification.publishedNativePaths
      if (candidateSidecar) {
        const original = describePackage(zipInstall.directory, { publishedNativePaths })
        if (!planReleaseLaunch(original, { platform: process.platform, arch: process.arch }).canLaunch) throw new Error('Published resource inventory failed before candidate staging')
        zipInstall = await stageWindowsSidecarCandidate(zipInstall, candidateSidecar, output)
        observation.verification.status = 'matched_published_source_before_candidate_copy'
      }
      bundlePath = flowPackage = zipInstall.directory
      if (!zipInstall.contract.acceptanceProfile) {
        const privateHome = await preparePrivateHome(output, zipInstall.productName)
        launchOptions = { privateHome, windowsUserData: path.join(privateHome, 'AppData', 'Roaming', zipInstall.productName),
          windowsFacts: observation.windowsStartup = {} }
      }
    }
    stage = 'inspect_signature'
    const signaturePath = process.platform === 'darwin' && !bundlePath.endsWith('.app') && lstatSync(bundlePath, { throwIfNoEntry: false })?.isDirectory()
      ? path.resolve(path.dirname(bundleExecutable(bundlePath)), '../..')
      : bundlePath
    signature = inspectHostSignature({ platform: process.platform, packagePath: signaturePath, windowsExecutable: zipInstall?.executable,
      run(command, args) {
        const result = spawnSync(command, args, { encoding: 'utf8', timeout: process.platform === 'win32' ? 60000 : 15000 })
        return { status: result.status, stdout: process.platform === 'win32' ? result.stdout || '' : (result.stdout || '') + (result.stderr || '') }
      },
    })
    stage = 'validate_payload'
    const windowsSidecarCandidate = zipInstall?.candidate
    const described = describePackage(bundlePath, { platform: process.platform, arch: process.arch, publishedNativePaths, windowsSidecarCandidate })
    plan = planReleaseLaunch(described, { platform: process.platform, arch: process.arch })
    report = desktopFlowBaseline({ packagePath: bundlePath, platform: process.platform, arch: process.arch, originalPaths: [], publishedNativePaths, windowsSidecarCandidate })
    if (debInstall) report = bindInstalledDeb(report, { debPath: packagePath, debSha256: debInstall.debSha256 })
    if (dmgInstall) report = bindInstalledDmg(report, { dmgPath: packagePath, dmgSha256: dmgInstall.dmgSha256 })
    if (zipInstall && !zipInstall.candidate) report = bindInstalledZip(report, { zipPath: packagePath, zipSha256: zipInstall.zipSha256 })
    report.blockedOfficialSteps = []
    report.plan = plan
    report.signature = signature
    if (!plan.canLaunch) {
      report.packageFlow = 'not_launched'
      report.releaseAcceptance = 'not_closed'
      report.blockedOfficialSteps = officialPackageBlockers(process.platform, signature)
      report.failure = `release bundle was not launched: ${plan.blockers.join(', ') || 'not a release-profile bundle'}`
      exitCode = 2
      return
    }
    let installed
    let frozenSha
    let installedHash
    if (debInstall) {
      installed = debInstall.directory
      frozenSha = debInstall.debSha256
      installedHash = debInstall.tree
    } else if (dmgInstall || zipInstall) {
      const staged = dmgInstall || zipInstall
      installed = staged.directory
      frozenSha = staged.candidate ? staged.tree.sha256 : staged.dmgSha256 || staged.zipSha256
      installedHash = staged.tree
    } else {
      const frozen = hashPackageIdentity(packagePath)
      const installParent = await mkdtemp(path.join(output, 'install-'))
      installed = path.join(installParent, path.basename(packagePath))
      await cp(packagePath, installed, { recursive: true, verbatimSymlinks: true })
      installed = await realpath(installed)
      installedHash = hashPackageIdentity(installed)
      frozenSha = frozen.sha256
      if (installedHash.sha256 !== frozenSha) throw Object.assign(new Error('Installed copy hash does not match the frozen package'), { code: 'INSTALL_MISMATCH' })
    }
    const executable = bundleExecutable(installed)
    const resourcesRoot = debInstall?.resources || dmgInstall?.resources || zipInstall?.resources || path.join(installed, described.resources.installRoot || 'resources')
    observation.install = {
      sourcePath: zipInstall?.candidate ? zipInstall.directory : packagePath,
      installRoot: installed,
      sourceSha256: frozenSha,
      installedSha256: installedHash.sha256,
      afterSha256: null,
      executable,
      executableWithinInstall: realpathSync(executable).startsWith(realpathSync(installed) + path.sep),
      resourcesWithinInstall: realpathSync(resourcesRoot).startsWith(realpathSync(installed) + path.sep),
      launchedFromInstall: false,
      ...(debInstall ? {
        method: 'dpkg',
        installer: 'deb',
        debSha256: debInstall.debSha256,
        dpkgRoot: debInstall.root,
        payloadSha256: debInstall.tree.sha256,
      } : dmgInstall ? {
        method: 'hdiutil', installer: 'dmg', dmgSha256: dmgInstall.dmgSha256,
        payloadSha256: dmgInstall.payloadSha256,
      } : zipInstall && !zipInstall.candidate ? {
        method: 'system-tar', installer: 'portable_zip', zipSha256: zipInstall.zipSha256, payloadSha256: zipInstall.tree.sha256,
      } : { method: 'directory_copy' }),
    }
    const sidecarBinary = path.join(resourcesRoot, 'sidecar', `futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`)
    if (!debInstall && process.platform !== 'darwin') await chmod(executable, 0o755)
    if (!existsSync(verificationPath)) throw Object.assign(new Error('package-verification.json is missing; run verify-package for this bundle first'), { code: 'VERIFICATION_MISSING' })
    observation.verification ??= await readVerification(verificationPath, resourcesRoot, debInstall ? packagePath : null)
    observation.expectedSidecarSha256 = hashReadonlyFile(sidecarBinary).sha256
    let contract = debInstall?.contract || zipInstall?.contract
    if (process.platform === 'darwin') {
      const archive = path.join(resourcesRoot, 'app.asar')
      const pkg = readAsarJson(archive, 'package.json')
      contract = bundleLaunchContract(readAsarFile(archive, pkg.main))
      if (!contract.acceptanceProfile) {
        launchOptions = { privateHome: await preparePrivateHome(output, pkg.productName || pkg.name) }
      }
    }
    stage = 'prepare_test_profile'
    const profile = await mkdtemp(path.join(output, 'profile-'))
    await chmod(profile, 0o700)
    const originalSource = option('original')
      ? path.resolve(option('original'))
      : path.join(core, 'docs/branding/futureox-desgin.fd')
    if (!path.isAbsolute(originalSource) || !existsSync(originalSource)) throw new Error('original design file is missing')
    const sourceHashBefore = hashReadonlyFile(originalSource).sha256
    const originalPath = await prepareOriginal(originalSource, path.join(output, 'originals', 'original.fd'))
    stage = 'open_source_with_packaged_sidecar'
    const recovery = await mkdtemp(path.join(output, 'sidecar-'))
    let originalOpened
    try {
      originalOpened = await withSidecar(sidecarBinary, recovery, sidecar => sidecar.request('open', { path: originalPath }))
      observation.originalSource = 'copied_file'
    } catch (error) {
      await chmod(originalPath, 0o644)
      await withSidecar(sidecarBinary, recovery, sidecar => sidecar.request('save', { path: originalPath, document: minimalDocument(), expectedHash: null }))
      originalOpened = await withSidecar(sidecarBinary, recovery, sidecar => sidecar.request('open', { path: originalPath }))
      observation.originalSource = 'packaged_sidecar_fixture'
      observation.originalFixtureReason = error.message
    }
    await chmod(originalPath, 0o444)
    const editablePath = await prepareEditableFixture(originalPath, file =>
      withSidecar(sidecarBinary, recovery, sidecar => sidecar.request('open', { path: file })))
    const originalDirectory = path.dirname(originalPath)
    const namesBefore = await directoryNames(originalDirectory)
    const originalBefore = hashReadonlyFile(originalPath)
    const editableBefore = hashReadonlyFile(editablePath)
    if (editableBefore.sha256 !== originalBefore.sha256) throw Error('The editable fixture differs from the protected original')
    observation.originals = {
      paths: [originalPath, editablePath],
      sourcePath: originalSource,
      sourceUnchanged: null,
      sourceHashBefore,
      files: [
        { path: originalPath, sha256Before: originalBefore.sha256, sha256After: null },
        { path: editablePath, sha256Before: editableBefore.sha256, sha256After: null },
      ],
      namesBefore,
      unchanged: null,
      directoryUnchanged: null,
    }
    if (zipInstall) {
      stage = 'probe_published_workspace_startup'
      launchOptions.checkpoint = () => writeFileSync(path.join(output, 'windows-progress.json'), JSON.stringify({
        phase: stage, windowsStartup: observation.windowsStartup, windowsWorkspaceProbe: observation.windowsWorkspaceProbe,
        installedSha256: observation.install.installedSha256, sourceKind: observation.originalSource,
        completedActions: ['open', 'navigate', 'edit', 'undo', 'autosave', 'closeReopen', 'nativeExport'].filter(key => Object.keys(observation[key]).length),
      }))
      launchOptions.checkpoint()
      const diagnosticDir = await mkdtemp(path.join(output, 'windows-root-probe-'))
      const probe = spawnSync(executable, [path.join(desktop,'scripts','release-windows-startup-probe.mjs'), resourcesRoot, diagnosticDir], {
        env: { ...launchEnv(profile, launchOptions), ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 70000, windowsHide: true,
      })
      observation.windowsWorkspaceProbe = { exitCode: probe.status, completed: false }
      try {
        const last = (probe.stdout || '').trim().split(/\r?\n/).at(-1)
        Object.assign(observation.windowsWorkspaceProbe, JSON.parse(last))
      } catch { /* The process exit code still records native execution of the probe. */ }
      launchOptions.checkpoint()
    }
    stage = 'load_playwright'
    launchOptions.onStage = value => { stage = value; launchOptions.checkpoint?.() }
    const { _electron: electron } = requireClient('@playwright/test')
    let app
    let page
    try {
      // The macOS host accepts Finder file events and its Open menu. Launching
      // the executable directly does not synthesize a Finder open-file event.
      const openOnArgv = process.platform !== 'darwin' && (contract?.argvFiles ?? true)
      ;({ app, page } = await launchPackaged(electron, executable, profile, openOnArgv ? [editablePath] : [], logs, launchOptions))
      launched = true
      launchOptions.onStage('measure_packaged_runtime')
      observation.install.launchedFromInstall = true
      reached.open = true
      const runtime = await hostFacts(app, profile)
      const profileReal = realpathSync(profile)
      const realHome = realpathSync(homedir())
      observation.runtime = {
        isPackaged: runtime.isPackaged,
        sandbox: runtime.sandbox,
        contextIsolation: runtime.contextIsolation,
        nodeIntegration: runtime.nodeIntegration,
        webSecurity: runtime.webSecurity,
        userData: runtime.userData,
        profileSource: 'other',
        execPath: runtime.execPath,
        resourcesPath: runtime.resourcesPath,
        appPath: runtime.appPath,
        sidecarSha256: runtime.sidecarSha256,
        versions: runtime.versions,
        argv: runtime.argv,
        chromiumSandbox: !runtime.argv.includes('--no-sandbox'),
      }
      if (runtime.argv.includes('--no-sandbox')) throw new Error('Chromium process sandbox was disabled')
      if (!launchOptions.privateHome) {
        observation.runtime.profileSource = runtime.userData === profileReal ? 'acceptance-profile' : 'other'
        observation.runtime.acceptanceHook = true
        if (observation.runtime.profileSource !== 'acceptance-profile') {
          throw new Error(`Packaged process userData ${runtime.userData} did not use acceptance profile ${profileReal}`)
        }
      } else {
        const privateHome = realpathSync(launchOptions.privateHome)
        observation.runtime.profileSource = 'private-home'
        observation.runtime.acceptanceHook = false
        observation.runtime.privateHome = privateHome
        observation.runtime.realHome = realHome
        if (!runtime.userData.startsWith(privateHome + path.sep)) {
          throw new Error(`Packaged process userData ${runtime.userData} is outside the private home ${privateHome}`)
        }
        if (launchOptions.windowsUserData) {
          const requested = realpathSync(launchOptions.windowsUserData)
          const explicit = runtime.argv.includes('--user-data-dir=' + launchOptions.windowsUserData)
          if (realpathSync(runtime.userData) !== requested || !explicit) throw new Error('Windows user-data-dir did not bind the isolated profile')
          Object.assign(observation.runtime, { profileSource: 'windows-private-profile', userData: requested, requestedUserData: requested, explicitUserDataSwitch: true })
        } else if (runtime.userData === realHome || runtime.userData.startsWith(realHome + path.sep)) {
          throw new Error(`Packaged process userData ${runtime.userData} is inside the real home`)
        }
      }
      launchOptions.onStage('open_design')
      if (process.platform === 'darwin') {
        await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 60000 })
        await app.evaluate(({ app }, file) => app.emit('open-file', { preventDefault() {} }, file), editablePath)
        observation.openMethod = 'native_open_file_event'
      } else if (!openOnArgv) {
        await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 60000 })
        await app.evaluate(({ dialog }, file) => {
          const original = dialog.showOpenDialog.bind(dialog)
          dialog.showOpenDialog = async () => {
            dialog.showOpenDialog = original
            return { canceled: false, filePaths: [file] }
          }
        }, editablePath)
        await page.getByRole('button', { name: /^(打开设计文件|Open design file)$/i }).click()
        observation.openMethod = 'native_open_home'
      } else {
        observation.openMethod = 'argv'
      }
      const opened = await waitFor(async () => readCanvas(page), value => value.ready && value.name === originalOpened.document.name, 90000, 'open document')
      await enterCanvas(page)
      observation.open = { ready: opened.ready, documentName: opened.name, renderer: (await readCanvas(page)).renderer }
      reached.navigate = true
      launchOptions.onStage('navigate')
      await page.locator('[data-testid="canvas"]').click()
      const zoomReady = await waitFor(
        async () => readCanvas(page),
        value => Number.isFinite(Number(value.zoom)) && Number(value.zoom) > 0,
        20000,
        'initial zoom',
      )
      const zoomBefore = Number(zoomReady.zoom)
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.keyboard.press(`${modifier}+Equal`)
      let zoomAfter = Number((await waitFor(async () => readCanvas(page), value => Number(value.zoom) > zoomBefore, 10000, 'zoom').catch(() => ({ zoom: zoomBefore }))).zoom)
      if (!(zoomAfter > zoomBefore)) {
        await page.keyboard.press(`${modifier}+Plus`)
        zoomAfter = Number((await waitFor(async () => readCanvas(page), value => Number(value.zoom) > zoomBefore, 10000, 'zoom plus')).zoom)
      }
      observation.navigate = { zoomBefore, zoomAfter }
      await page.waitForFunction(() => document.querySelector('.app-shell')?.getAttribute('data-history-backend') === 'graph-api', null, { timeout: 20000 })
      await page.locator('.app-shell[data-editor-ready="true"]:not([aria-busy="true"])').waitFor({ timeout: 30000 })
      const beforeEdit = await readCanvas(page, opened.documentId)
      const editedName = `${beforeEdit.name} acceptance`
      reached.edit = true
      launchOptions.onStage('edit')
      const title = page.getByLabel('文档名称', { exact: true })
      const canvas = page.locator('[data-testid="canvas"]')
      await title.focus()
      await title.fill(editedName)
      await title.press('Enter')
      await canvas.focus()
      const afterEdit = await waitForSavedEdit(page, beforeEdit, editedName)
      observation.edit = {
        beforeName: beforeEdit.name,
        afterName: afterEdit.name,
        nodeCountBefore: beforeEdit.ids.length,
        nodeCountAfter: afterEdit.ids.length,
        nodeKeyBefore: nodeKey(beforeEdit.ids),
        nodeKeyAfter: nodeKey(afterEdit.ids),
      }
      reached.undo = true
      launchOptions.onStage('undo')
      await canvas.focus()
      await page.keyboard.press(`${modifier}+z`)
      const undone = await waitForSavedEdit(page, afterEdit, beforeEdit.name, { undo: true })
      observation.undo = { nodeCount: undone.ids.length, nodeKey: nodeKey(undone.ids), name: undone.name }
      reached.autosave = true
      launchOptions.onStage('autosave')
      // Undo can return to the exact source bytes. The editor then says
      // "saved to disk", even though the workspace just advanced again.
      observation.autosave = { text: afterEdit.save, editRevision: afterEdit.revision, undoRevision: undone.revision }
      await closeApp(app)
      app = undefined
      ;({ app, page } = await launchPackaged(electron, executable, profile, [], logs, launchOptions))
      reached.close_reopen = true
      launchOptions.onStage('close_reopen')
      const reopened = await waitFor(
        async () => readCanvas(page),
        value => value.ready && value.name === observation.open.documentName && nodeKey(value.ids) === observation.undo.nodeKey,
        90000,
        'reopen',
      )
      observation.closeReopen = { name: reopened.name, nodeCount: reopened.ids.length, nodeKey: nodeKey(reopened.ids) }
      await enterCanvas(page)
      const exportPath = path.join(output, 'export', 'acceptance-export.fd')
      launchOptions.onStage('native_export')
      await mkdir(path.dirname(exportPath), { recursive: true, mode: 0o700 })
      reached.native_export = true
      await installSaveDialog(app, [originalPath, exportPath])
      await clickMenu(app, ['Export design copy (.fd)…', '导出设计副本 (.fd)…'])
      await waitFor(async () => dialogCalls(app), value => value >= 1, 20000, 'rejected original export dialog')
      const duringReject = hashReadonlyFile(originalPath)
      if (duringReject.sha256 !== originalBefore.sha256) throw new Error('Original design file changed while export to that path was rejected')
      if (existsSync(exportPath)) throw new Error('Export file appeared before the independent destination was chosen')
      // The first save handler still owns the desktop operation until it returns.
      // A menu click during that window is ignored, so pause and try again.
      await new Promise(resolve => setTimeout(resolve, 600))
      for (let attempt = 0; attempt < 3 && await dialogCalls(app) < 2; attempt += 1) {
        await clickMenu(app, ['Export design copy (.fd)…', '导出设计副本 (.fd)…'])
        await new Promise(resolve => setTimeout(resolve, 700))
      }
      await waitFor(async () => dialogCalls(app), value => value >= 2, 20000, 'independent export dialog')
      await waitFor(async () => existsSync(exportPath), value => value === true, 20000, 'export file')
      const exportedBytes = await readFile(exportPath)
      if (exportedBytes.subarray(0, 4).toString('ascii') !== 'FXDK') throw new Error('Native export is not an FXDK file')
      await restoreSaveDialog(app)
      await closeApp(app)
      app = undefined
      const exportedOpened = await withSidecar(sidecarBinary, recovery, sidecar => sidecar.request('open', { path: exportPath }))
      const exportedIds = Object.keys(exportedOpened.document?.nodes || {})
      observation.nativeExport = {
        magic: 'FXDK',
        sha256: hashReadonlyFile(exportPath).sha256,
        path: exportPath,
        independent: exportPath !== originalPath && exportPath !== editablePath,
        dialog: 'electron_dialog_boundary',
        writer: 'sidecar.save',
        sidecarOpened: true,
        nodeKey: nodeKey(exportedIds),
        nodeCount: exportedIds.length,
        name: exportedOpened.document?.name,
      }
      if (observation.nativeExport.nodeKey !== observation.undo.nodeKey) throw new Error('Exported document nodes do not match the undone editor state')
    } finally {
      await restoreSaveDialog(app)
      await closeApp(app)
    }
    const namesAfter = await directoryNames(originalDirectory)
    const originalAfter = hashReadonlyFile(originalPath)
    const sourceHashAfter = hashReadonlyFile(originalSource).sha256
    observation.originals.files[0].sha256After = originalAfter.sha256
    observation.originals.files[1].sha256After = hashReadonlyFile(editablePath).sha256
    observation.originals.unchanged = observation.originals.files.every(file => file.sha256After === file.sha256Before)
    observation.originals.directoryUnchanged = namesBefore.join('\n') === namesAfter.join('\n')
    observation.originals.sourceUnchanged = sourceHashAfter === observation.originals.sourceHashBefore
    observation.originals.namesAfter = namesAfter
    if (!observation.originals.sourceUnchanged) throw new Error('The source design file given to the runner changed')
    if (process.argv.includes('--full-gui-journey')) {
      stage = 'full_packaged_gui_journey'
      const { runFullPackagedGuiJourney } = await import('./lib/full-packaged-gui-journey.mjs')
      observation.fullGuiJourney = await runFullPackagedGuiJourney({
        executable,
        sidecarBinary,
        outputDir: output,
      })
    }
    observation.install.afterSha256 = hashPackageIdentity(installed).sha256
    reached.freeze_release_package = true
    reached.record_package_hash_and_platform = true
    reached.install = true
    reached.original_design_sha_unchanged = true
    reached.distinguish_dev_package_from_release = true
  } catch (error) {
    failureCode = typeof error.code === 'string' ? error.code : null
    errors[Object.keys(reached).at(-1) || 'launch'] = error.message
    report.error = error.message
    if (error.code === 'VERIFICATION_MISSING' || error.code === 'INSTALL_MISMATCH') exitCode = 2
  } finally {
    const failure = report.error || report.failure
    const session = {
      launched,
      packageSha256: report.package.sha256,
      platform: process.platform,
      arch: process.arch,
      reached,
      errors,
      signature,
      observation,
    }
    if (plan.canLaunch && session.launched) {
      let baseline = desktopFlowBaseline({
        packagePath: flowPackage,
        platform: process.platform,
        arch: process.arch,
        originalPaths: observation.originals.paths || [],
        publishedNativePaths,
        windowsSidecarCandidate: zipInstall?.candidate,
      })
      if (debInstall) {
        baseline = bindInstalledDeb(baseline, { debPath: packagePath, debSha256: debInstall.debSha256 })
        session.packageSha256 = debInstall.debSha256
        session.installer = { linuxDeb: 'installed' }
      }
      if (dmgInstall) {
        baseline = bindInstalledDmg(baseline, { dmgPath: packagePath, dmgSha256: dmgInstall.dmgSha256 })
        session.packageSha256 = dmgInstall.dmgSha256
        session.installer = { macDmg: 'copied' }
      }
      if (zipInstall && !zipInstall.candidate) {
        baseline = bindInstalledZip(baseline, { zipPath: packagePath, zipSha256: zipInstall.zipSha256 })
        session.packageSha256 = zipInstall.zipSha256
        session.installer = { windowsZip: 'extracted' }
      }
      report = assessObservedDesktopSession(baseline, session)
      if (failure) report.error = failure
    } else {
      report.packageFlow = 'not_launched'
      report.releaseAcceptance = 'not_closed'
      report.confirmedRuntimeFault = process.platform === 'win32' && windowsWorkspaceStartupFailed(observation)
      report.blockedOfficialSteps = officialPackageBlockers(process.platform, signature, dmgInstall ? { macDmg: 'copied' } : null)
      if (failure) report.failure = failure
    }
    if (failure) {
      report.failureStage = stage
      report.failureCode = failureCode
      if (process.platform === 'win32') {
        const firstHostFailure = logs.flatMap(chunk => chunk.split(/\r?\n/)).find(line => /Desktop startup failed|uncaught exception|error:|fatal:/i.test(line))
        if (firstHostFailure) report.hostFailureHint = firstHostFailure.slice(0, 400)
      }
    }
    // Keep completed install/sidecar observations when the GUI fails to launch.
    report.observation = observation
    if (zipInstall?.candidate) labelWindowsSidecarCandidate(report, zipInstall.candidate)
    report.output = output
    await writeFile(path.join(output, 'host.log'), logs.join(''))
    await writeFile(path.join(output, 'session.json'), JSON.stringify(report, null, 2))
    if (plan.canLaunch && session.launched) exitCode = report.exitCode
    console.log(JSON.stringify({
      output,
      exitCode,
      packageFlow: report.packageFlow,
      releaseAcceptance: report.releaseAcceptance,
      confirmedRuntimeFault: report.confirmedRuntimeFault,
      packageSha256: report.package?.sha256,
      signature: report.signature?.status || signature.status,
      steps: report.steps?.map(step => ({ id: step.id, status: step.status })),
      error: report.error || errors[Object.keys(errors).at(-1)] || null,
    }, null, 2))
    process.exitCode = exitCode
  }
}

const invoked = isMainScript(import.meta.url)
if (invoked) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
