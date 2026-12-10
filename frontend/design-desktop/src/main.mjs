import { desktopText, localizeNativeMenu } from './native-locale.mjs'
import { appUserModelId, desktopProductName } from './app-identity.mjs'
import { ensureLinuxFdMimeRegistered, pendingNativeFileMenuLabel } from './linux-mime.mjs'
import { jumpListCommandFromArgv, windowBackgroundColor, windowsJumpListTasks } from './windows-shell.mjs'
import { createDesignAiHost } from './design-ai.mjs'
import { createDesignAgentHost, resolveDesignAgentBinary } from './design-agent-host.mjs'
import { createExternalMcpHost } from './external-mcp-host.mjs'
import { createDesignSkillsHost } from './skills-host.mjs'
import { createDesignMemoryHost } from './memory-host.mjs'
import { createDesignKnowledgeHost } from './knowledge-host.mjs'
import { createCloudCollaboration } from './cloud-collaboration.mjs'
import { createRenderDiagnostics, sanitizeRecord, sanitizeBatch, PREFIX } from './render-terminal-diagnostics.mjs'
import { createPetHost } from './pet/host.mjs'
import { diagnosticFileAdapter } from './diagnostic-file.mjs'
import { crossPlatformAccelerator, forwardNativeEditorShortcut, nativeSettingsAccelerator } from './keyboard-shortcuts.mjs'
import { registerAutomationBridge } from './automation-bridge.mjs'
import { desktopMcpClientConfig, startDesktopFigmaMcp } from './figma-mcp-host.mjs'
import { SketchSessionHost } from './sketch-session.mjs'
import { serveSourceBitmap } from './source-bitmap.mjs'
import { LargeDocumentHost } from './large-document.mjs'
import { publishedDocumentJson } from './document-json.mjs'
import { assertIndependentExport } from './independent-export.mjs'
import { launchFilesFromArgv, resolveAcceptanceProfile, selectDesktopProfile } from './release-launch.mjs'
import { killProcessTree } from './process-tree.mjs'
import { readDesignClipboard, writeDesignClipboard } from './clipboard.mjs'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell } from 'electron'
import path from 'node:path'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, mkdir, open, realpath, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import {
  APP_URL,
  CSP,
  assertSender,
  documentFromString,
  isAppResource,
  record,
  resourcePath,
  resultError,
  validHandle,
} from './security.mjs'
import { Sidecar } from './sidecar.mjs'
import { createWorkspaceSqliteCodec, SQLITE_OFFTHREAD_BYTES } from './workspace-sqlite-worker-host.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES, STARTUP_MEMORY, assertDocumentSerialization, windowsDocumentChildEnvironment } from './document-capacity.mjs'
import {
  ASSET_ZIP_BYTE_LIMIT,
  FD_EXPORT_BYTE_LIMIT,
  HTML_ZIP_BYTE_LIMIT,
  exportDialogName,
  normalizeExportChoice,
  publishProductExport,
  validateProductExport,
} from './product-export.mjs'
import { registerVideoEncode } from './ffmpeg-encode.mjs'
import { registerNativeRender } from './native-render.mjs'
import { registerNativePreparation } from './preparation.mjs'
import { formatForNativePath, sketchInspection } from './kernel-admission.mjs'
import { DirectoryGrants } from './directory-grants.mjs'
import { fitWindowState, readWindowState, writeWindowState, writeWindowStateSync, constrainWindowToDisplays } from './window-state.mjs'
import { handleQuerySessionEnd } from './session-end.mjs'
import { planLegacyUserDataMigration, runLegacyUserDataMigration } from './legacy-user-data.mjs'
import { renderCheckConfig, renderCheckHandler } from './render-check.mjs'
import { WorkspaceRoots, workspaceRootError } from './workspace-roots.mjs'
import { selectGpuWorkingBudgetMiB } from './gpu-working-budget.mjs'
import {
  applyWindowsShaderCacheFeatures,
  gpuPreferenceSwitches,
  selectGpuColdStartFallbackMs,
  selectGpuColdStartPrograms,
  selectGpuColdStartReference,
  selectGpuPreference,
  selectNativeRenderTimeoutMs,
} from './gpu-preference.mjs'
import { displayCapabilityArguments, selectDisplayDither, selectHdrDisplay } from './display-policy.mjs'
import { createPluginCatalogWatcher, createPluginDirectoryHost, scanDeclaredPlugins } from './plugin-package.mjs'
import { createPluginStorageHost } from './plugin-storage-host.mjs'
import { compilePluginTypeScript } from './plugin-source.mjs'
import sketchPrototypeMenu from './sketch-prototype-menu.json' with { type: 'json' }
import { createPrototypeWindow } from './prototype-window.mjs'
import { createPluginUiHost } from './plugin-ui.mjs'

let interfaceLocale = 'zh-CN'
let interfaceMode = 'figma'
let sketchSmartLayoutPause = null
let sketchLibrarySwap = 'none'
let sketchLibraryEdit = 'none'
let sketchView = { commandBar:'Mod+K', selection:true, highlight:true, guides:true, comments:true, resolved:false, pixelFitting:false }
let sketchThumbnailChecked = false
let sketchStackState = null
let sketchSharedStyleState = null
let sketchFrameOrder='ltr'
let figmaKeyboardLayout = 'us-qwerty'
let rebuildApplicationMenu = () => {}

const renderDiagnosticsEnabled = !app.isPackaged && ['1','detail'].includes(process.env.CORE_RENDER_DIAGNOSTICS)
const terminalDiagnostics=createRenderDiagnostics({enabled:renderDiagnosticsEnabled,source:'host',session:Math.floor(Math.random()*1e12),sink:record=>console.log(PREFIX+JSON.stringify(record))})
const smoke = process.argv.includes('--desktop-smoke')
const cpuOnly = process.argv.includes('--core-cpu-only') || smoke
if (smoke && process.platform === 'darwin') app.setActivationPolicy('accessory')
const gpuWorkingBudgetMiB = selectGpuWorkingBudgetMiB(process.env.CORE_GPU_WORKING_BUDGET_MIB,
  { platform: process.platform, arch: process.arch, ...STARTUP_MEMORY })
const guiTest = process.argv.includes('--desktop-gui-test')
// Manual/native UI validation uses its own catalog/recovery without running
// the scripted GUI test menu or touching a developer's regular profile.
const isolatedProfile = process.argv.includes('--desktop-isolated-profile')
const renderCheck = renderCheckConfig(process.argv, app.isPackaged)
const gpuPreference = selectGpuPreference(process.env.CORE_GPU_PREFERENCE)
const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs(process.env.CORE_GPU_COLD_START_FALLBACK_MS, { platform: process.platform })
const gpuColdStartReference = selectGpuColdStartReference(process.env.CORE_GPU_COLD_START_REFERENCE, { platform: process.platform, cpuOnly })
const gpuColdStartPrograms = selectGpuColdStartPrograms(process.env.CORE_GPU_COLD_START_PROGRAMS, { platform: process.platform, cpuOnly })
// Host-owned HDR display launch policy, default off. A strict CPU launch has no
// GPU display surface, so it never forwards the bit. The preload pins the value
// into the renderer's execution policy before application code starts.
const hdrDisplay = !cpuOnly && selectHdrDisplay({
  flag: process.argv.includes('--desktop-hdr-display'),
  env: process.env.CORE_HDR_DISPLAY,
})
// Host-owned 8-bit display dither launch policy, default off. It only changes
// the final canvas present (never a texture pass), so exports and readbacks stay
// byte-identical; a strict CPU launch has no display surface to dither.
const displayDither = !cpuOnly && selectDisplayDither({
  flag: process.argv.includes('--desktop-display-dither'),
  env: process.env.CORE_DISPLAY_DITHER,
})
// Host-owned request bound for the native design-render sidecar. It is read only
// from the trusted host environment: a renderer or document never selects it.
const nativeRenderTimeoutMs = selectNativeRenderTimeoutMs(process.env.CORE_NATIVE_RENDER_TIMEOUT_MS, { platform: process.platform })
if (cpuOnly) {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-software-rasterizer')
} else {
  for (const name of gpuPreferenceSwitches(gpuPreference)) app.commandLine.appendSwitch(name)
}
applyWindowsShaderCacheFeatures(app.commandLine, process.env.CORE_GPU_SHADER_CACHE_LIMITS, { platform: process.platform, cpuOnly })
const applicationName = app.isPackaged ? app.getName() : desktopProductName(process.platform)
app.setName(applicationName)
// Windows taskbar identity. It is set before any window exists so the first
// window already groups under the packaged product id registered by the installer.
if (process.platform === 'win32') app.setAppUserModelId(appUserModelId(applicationName))
app.enableSandbox()
protocol.registerSchemesAsPrivileged([
  { scheme: 'design-pet', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  {
    scheme: 'design-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])
// GUI checks and the packaged acceptance profile never touch a developer's
// regular recovery directory. The acceptance path is reused across a close
// and reopen; smoke and gui-test still get a fresh temporary directory.
let acceptanceHome
try { acceptanceHome = app.getPath('home') } catch { acceptanceHome = undefined }
const acceptanceProfile = resolveAcceptanceProfile(process.argv, {
  defaultUserData: app.getPath('userData'),
  home: acceptanceHome,
  env: process.env,
})
const inactiveAcceptance = process.platform === 'darwin' && !!acceptanceProfile
if (inactiveAcceptance) app.setActivationPolicy('accessory')
const desktopProfile = selectDesktopProfile({
  smoke,
  guiTest,
  isolatedProfile,
  acceptanceProfile,
  createTemporary: () => mkdtempSync(path.join(realpathSync(tmpdir()), isolatedProfile ? `forma-desktop-manual-${randomUUID()}-` : 'forma-desktop-smoke-')),
})
if (desktopProfile) {
  app.setPath('userData', desktopProfile.profile)
  app.setPath('sessionData', desktopProfile.profile)
  console.log(`DESKTOP_SMOKE_PROFILE ${desktopProfile.profile}`)
  if (desktopProfile.source === 'acceptance-profile') console.log(`DESKTOP_ACCEPTANCE_PROFILE ${desktopProfile.profile}`)
}
const peerWindowId=process.argv.find(value=>value.startsWith('--local-peer='))?.slice('--local-peer='.length)
const localSessionId=randomUUID()
let workspaceRoot=app.getPath('userData')
let initialWorkspaceId
if(peerWindowId!==undefined){
  if(!/^[0-9a-f-]{36}$/.test(peerWindowId)||!process.env.FORMA_LOCAL_WORKSPACE_ROOT||!path.isAbsolute(process.env.FORMA_LOCAL_WORKSPACE_ROOT))throw new Error('Invalid local window launch')
  workspaceRoot=realpathSync(process.env.FORMA_LOCAL_WORKSPACE_ROOT)
  const profile=mkdtempSync(path.join(workspaceRoot,'local-window-'))
  app.setPath('userData',profile);app.setPath('sessionData',profile)
  initialWorkspaceId=process.env.FORMA_LOCAL_DOCUMENT_ID
  if(!/^[0-9a-f-]{36}$/.test(initialWorkspaceId||''))throw new Error('Invalid local document launch')
}
const localChildren=new Set()
let pendingPeerLaunches = 0
if (!desktopProfile && peerWindowId === undefined) {
  // 3917bba91 renamed the app (Forma* → futureox-desgin*), which re-homes every
  // durable store under the new productName. Carry the old profile's catalog,
  // workspace, recovery and window state forward once — before the sidecar
  // opens the databases — so a rename never looks like lost work.
  try {
    const migrated = runLegacyUserDataMigration(planLegacyUserDataMigration({
      appData: app.getPath('appData'),
      userData: app.getPath('userData'),
    }))
    if (migrated) console.log(`LEGACY_USER_DATA_MIGRATED ${migrated.source} ${migrated.copied.length}`)
  } catch (error) {
    console.warn(`Legacy user data migration skipped: ${error}`)
  }
}
if (!desktopProfile && peerWindowId === undefined && typeof app.setPath === 'function') {
  app.setPath('userData', app.getPath('userData'))
}
if (process.platform === 'darwin') app.setName('Futureox Design')
const here = path.dirname(fileURLToPath(import.meta.url))
const assets = app.isPackaged ? app.getAppPath() : path.resolve(here, '../dist')
const rendererRoot = renderCheck?.rendererRoot || path.join(assets, 'renderer')
const renderCheckOutput = path.join(app.getPath('userData'), 'render-check')
const serveRenderCheck = renderCheckHandler(renderCheck, renderCheckOutput, () => ({
  host: 'electron', electron: process.versions.electron, chromium: process.versions.chrome,
  platform: process.platform, arch: process.arch, cpuOnly,
  gpuFeatureStatus: app.getGPUFeatureStatus(),
  windowVisible: window?.isVisible(), windowFocused: window?.isFocused(),
}))
if (renderCheck) console.log(`DESKTOP_RENDER_CHECK_OUTPUT ${renderCheckOutput}`)
const executable = path.join(
  app.isPackaged ? process.resourcesPath : assets,
  'sidecar',
  `futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`,
)
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
}
let smokeProtocolFailures = 0
let window
let backend
const sqliteCodec = createWorkspaceSqliteCodec()
let pendingWorkspaceRoot
const workspaceRoots = new WorkspaceRoots({
  profileRoot: app.getPath('userData'), dialog, getWindow: () => window,
  canSwitch: () => peerWindowId === undefined && localChildren.size === 0 && pendingPeerLaunches === 0,
  probe: async ({ recoveryDir, catalogDb, workspaceDb }) => {
    const candidate = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, sqliteCodec })
    try {
      const health = await candidate.request('health')
      if (health.protocolVersion !== 1 || health.documentCapacity?.memoryBytes !== DOCUMENT_MEMORY_BYTES || health.documentTransferVersion !== 1) throw new Error('Backend protocol mismatch')
      // Health alone succeeds when either SQLite store failed to open.
      await candidate.request('workspace.list', {})
      await candidate.request('catalog.list', {})
    } finally {
      if (!(await candidate.stop())) throw Object.assign(new Error('Candidate backend did not stop'), { code: 'WORKSPACE_ROOT_BUSY' })
    }
  },
})
const automationBridge = registerAutomationBridge({
  workspace: {
    getRoot: () => workspaceRoots.current,
    verifyRoot: root => workspaceRoots.verify(root),
    status: () => workspaceRoots.status(),
    select: useDefault => stageWorkspaceRoot(useDefault),
    activate: selectionId => activateWorkspaceRoot(selectionId),
  },
  ipcMain, getWindow: () => window, assertSender, dialog, clipboard,
  openPermissions: () => sendCommand('automation-settings'),
  figmaMcp: config => startDesktopFigmaMcp(config, app.isPackaged ? process.resourcesPath : undefined),
  clientConfig: (config, format) => desktopMcpClientConfig(config, { format, resourcesPath: app.isPackaged ? process.resourcesPath : undefined }),
  storage: (method, params) => backend.request(method, params),
  audit: entry => backend.request('automation.audit.append', {
    event: entry.event === 'edit' ? 'edit' : entry.method === 'bridge.enable' ? 'grant' : entry.method === 'bridge.disable' ? 'revoke' : 'execute',
    source: entry.source ?? 'automation', ...(entry.summary ? { summary: entry.summary } : {}),
    method: entry.method, documentId: entry.documentId, session: entry.session, scope: entry.scope,
    status: entry.status === 'ok' ? 'succeeded' : entry.code === 'CANCELLED' ? 'cancelled' : ['TIMEOUT', 'DISCONNECTED', 'SESSION_CLOSED', 'IMPORT_COPY_OUTCOME_UNKNOWN', 'IMPORT_COPY_COMMITTED_UNVERIFIED', 'IMPORT_COPY_COMMITTED_ACCESS_ENDED'].includes(entry.code) ? 'unknown' : 'failed',
    ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
    ...(entry.requestId ? { requestId: entry.requestId } : {}),
    ...(entry.code ? { code: entry.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64) } : {}),
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
  }),
})
const sketchSessions = new SketchSessionHost((method, params) => backend.request(method, params), dialog, () => window)
const largeDocuments = new LargeDocumentHost((method, params) => backend.request(method, params), dialog, () => window, () => backend.cancelLargeDocument())
let dirty = true
let permitClose = false
let closePending = false
let closeFinalizing = false
let closeRequestId
let closeTimer
let operationActive = false
let recoveryId = randomUUID()
let shutdownPromise
let shutdownComplete = false
let quitRequested = false
function processExitReason(reason) { return ['clean-exit','abnormal-exit','killed','crashed','oom','launch-failed','integrity-failure','memory-eviction'].indexOf(reason)+1 }
app.on('child-process-gone', (_event,details)=>{
  if(details.type!=='GPU')return
  terminalDiagnostics.record('gpu-exit',{exitCode:details.exitCode,reasonCode:processExitReason(details.reason),quitRequested,permitClose})
  terminalDiagnostics.flush()
})
let hostReady = false
let windowOpening
let detachedOpenDialog = false
let sessionConfigured = false
let windowStateTimer
let windowStateWrites = Promise.resolve()
let windowLayoutWidths = {}
let restoreLayoutWidth = false
let windowCleanup = Promise.resolve()
const pendingFiles = []
const pendingCommands = []
let rendererReady = false
let pendingOverflow = false
let fontListing
let fontListedAt = 0
const grants = new Map()
const directoryGrants = new DirectoryGrants()
let activeHandle
const recoveryGrants = new Map()
const recoveredSources = new Map()
const fileFilters = () => [{ name: desktopText[interfaceLocale].designFileFilter, extensions: ['fd'] }]
const IMPORT_DESIGN_EXTENSIONS = new Set(['.json', '.svg', '.svgz', '.fig', '.sketch', '.pdf'])
const IMPORT_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.tif', '.tiff'])
const RASTER_IMPORT_BYTE_LIMIT = 64 * 1024 * 1024
const LARGE_DOCUMENT_BYTES = 64 * 1024 * 1024
const openFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'svg', 'svgz', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'svg', 'svgz', 'pdf', 'json'] },
  { name: desktopText[interfaceLocale].imageFilesFilter, extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'tif', 'tiff'] },
  { name: desktopText[interfaceLocale].allFilesFilter, extensions: ['*'] },
]
let sketchInspectionEpoch = 0

function grant(filePath, hash, directoryHandle, pendingPath, sourcePath = filePath) {
  const handle = randomUUID()
  // Bound retained grants; old renderer capabilities are not accepted forever.
  if (grants.size >= 9) {
    const unused = [...grants.keys()].find((key) => key !== activeHandle)
    if (unused) grants.delete(unused)
  }
  grants.set(handle, { path: filePath, hash, directoryHandle, pendingPath, sourcePath })
  return handle
}
async function lookup(handle, metadataOnly = false) {
  if (!validHandle(handle) || !grants.has(handle)) throw new Error('Unknown file handle')
  const target = grants.get(handle)
  if (target.directoryHandle && !metadataOnly) await directoryGrants.lookup(target.directoryHandle)
  return target
}
function cancelled() {
  return { status: 'cancelled' }
}
function requireFd(filePath) {
  if (formatForNativePath(filePath) !== 'fd') {
    throw new Error('Choose a .fd file')
  }
  return filePath
}
function noteRecent(filePath) {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try { app.addRecentDocument(filePath) } catch (error) { console.warn('Could not update recent documents:', error.message) }
  }
}
function enqueueNativeFile(filePath) {
  try { requireFd(filePath) } catch { return false }
  if (pendingFiles.includes(filePath)) return true
  if (pendingFiles.length >= 16) {
    pendingOverflow = true
    if (hostReady) reportPendingOverflow()
    return false
  }
  const wasEmpty = pendingFiles.length === 0
  pendingFiles.push(filePath)
  if (hostReady && wasEmpty) rebuildApplicationMenu()
  if (hostReady && !quitRequested) void createWindow().then(() => sendCommand('openPending')).catch(reportWindowError)
  return true
}
for (const filePath of launchFilesFromArgv(process.argv, process.platform)) enqueueNativeFile(filePath)
const initialJumpCommand = process.platform === 'win32' ? jumpListCommandFromArgv(process.argv) : undefined
if (initialJumpCommand) pendingCommands.push(initialJumpCommand)
function refreshWindowsJumpList() {
  if (process.platform !== 'win32' || smoke || renderCheck || guiTest) return
  try {
    app.setUserTasks?.(windowsJumpListTasks({ execPath: process.execPath, locale: interfaceLocale }))
  } catch (error) {
    console.warn('Could not register Windows Jump List tasks:', error.message)
  }
}
function reportPendingOverflow() {
  if (!pendingOverflow) return
  pendingOverflow = false
  void dialog.showMessageBox({ type: 'warning', message: desktopText[interfaceLocale].tooManyPendingFiles })
}
// Finder can deliver files before Electron readiness. Only OS/main paths enter
// this queue; the renderer cannot submit paths or consume one before accepting it.
app.on('open-file', (event, filePath) => { event.preventDefault(); enqueueNativeFile(filePath) })
function reportWindowError(error) { console.error('Could not open desktop window:', error.message) }
const desktopWindowLayout = () => process.platform === 'darwin' ? interfaceMode : undefined

function constrainEditorWindow(target, { fitBounds = true } = {}) {
  const layout = desktopWindowLayout()
  const placement = constrainWindowToDisplays(target, screen.getAllDisplays(), screen.getPrimaryDisplay(), {
    fitBounds, layout, preferredWidth: restoreLayoutWidth ? windowLayoutWidths[layout] : undefined,
  })
  if (placement && fitBounds && !placement.maximized && !placement.fullscreen) restoreLayoutWidth = false
}

function currentWindowState(target) {
  const state = { version: 1, bounds: target.getNormalBounds(), maximized: target.isMaximized(), fullscreen: target.isFullScreen() }
  const layout = desktopWindowLayout()
  if (!layout) return state
  // During a fullscreen/maximized layout switch the OS still reports the
  // outgoing normal bounds. Keep the incoming preference until restore.
  if (!restoreLayoutWidth) windowLayoutWidths[layout] = state.bounds.width
  return { ...state, layout, layoutWidths: { ...windowLayoutWidths } }
}
function saveWindowState(target) {
  clearTimeout(windowStateTimer)
  if (!target || target.isDestroyed()) return windowStateWrites
  const state = currentWindowState(target)
  windowStateWrites = windowStateWrites.then(() => writeWindowState(path.join(app.getPath('userData'), 'window-state-v1.json'), state))
    .catch(error => { console.warn('Could not save window preferences:', error.message) })
  return windowStateWrites
}
async function exclusive(action) {
  if (operationActive) return resultError({ code: 'BUSY' })
  operationActive = true
  try {
    return await action()
  } catch (error) {
    return resultError(error)
  } finally {
    operationActive = false
  }
}
function register(name, action, exclusiveOperation = true) {
  ipcMain.handle(`design-desktop:${name}`, async (event, value) => {
    assertSender(event, window)
    if (exclusiveOperation) return exclusive(() => action(value))
    try { return await action(value) } catch (error) { return resultError(error) }
  })
}
const cloud = createCloudCollaboration({
  root: () => app.getPath('userData'),
  safeStorage,
  documentLimit: DOCUMENT_BYTE_LIMIT,
  findLocalMutation: async (id, mutationId) =>
    (await backend.request('workspace.mutationRevision', { id, mutationId })).revision,
})
register('cloud-status', () => cloud.status(), false)
register('cloud-configure', value => cloud.configure(value), false)
register('cloud-request', value => cloud.request(value), false)
register('cloud-cancel', value => cloud.cancel(value), false)
register('cloud-read-cursor', value => cloud.readCursor(value), false)
register('cloud-write-cursor', value => cloud.writeCursor(value), false)
// Renderer may choose presentation only. register retains current-window sender validation.
const designAi = createDesignAiHost()
register('design-ai-status', () => designAi.status(), false)
register('design-ai-configure', value => designAi.configure(value), false)
register('design-ai-run', value => designAi.run(value), false)
register('design-ai-cancel', value => designAi.cancel(value), false)
const designAgentBin = resolveDesignAgentBinary({
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
})
const designAgent = createDesignAgentHost({
  bin: designAgentBin,
  storePath: () => path.join(app.getPath('userData'), 'design-agent-providers.json'),
})
register('design-agent-status', () => designAgent.status(), false)
register('design-agent-turn', value => designAgent.turn(value), false)
register('design-agent-upsert', value => designAgent.upsert(value), false)
register('design-agent-activate', value => designAgent.activate(value), false)
register('design-agent-remove', value => designAgent.remove(value), false)
register('design-agent-cancel', value => designAgent.cancel(value), false)
register('design-agent-presets', () => designAgent.presets(), false)
register('design-agent-probe', value => designAgent.probe(value), false)
register('design-agent-models', value => designAgent.models(value), false)
register('design-agent-config-get', () => designAgent.getConfig(), false)
register('design-agent-config-set', value => designAgent.setConfig(value), false)
register('design-agent-privacy-test', value => designAgent.testPrivacy(value), false)
register('design-agent-usage', () => designAgent.usage(), false)
register('design-agent-usage-reset', () => designAgent.resetUsage(), false)
register('design-agent-stream-abort', value => designAgent.abortStream(value?.streamId), false)
ipcMain.handle('design-desktop:design-agent-stream', async (event, value) => {
  assertSender(event, window)
  const streamId = typeof value?.streamId === 'string' && value.streamId ? value.streamId : randomUUID()
  const sender = event.sender
  return designAgent.stream({ ...(value && typeof value === 'object' ? value : {}), streamId }, ev => {
    if (!sender.isDestroyed()) sender.send('design-desktop:design-agent-stream-event', { streamId, event: ev })
  })
})
const externalMcp = createExternalMcpHost({
  storePath: () => path.join(app.getPath('userData'), 'mcp.json'),
})
register('external-mcp-list', () => externalMcp.list(), false)
register('external-mcp-upsert', value => externalMcp.upsert(value), false)
register('external-mcp-import-json', value => externalMcp.importJson(value), false)
register('external-mcp-remove', value => externalMcp.remove(value), false)
register('external-mcp-set-trust', value => externalMcp.setTrust(value), false)
register('external-mcp-connect', value => externalMcp.connect(value), false)
register('external-mcp-disconnect', value => externalMcp.disconnect(value), false)
register('external-mcp-call', value => externalMcp.call(value), false)
const designSkills = createDesignSkillsHost({
  skillsDir: () => path.join(app.getPath('userData'), 'design-skills'),
})
register('design-skills-list', () => designSkills.list(), false)
register('design-skills-load', value => designSkills.load(value), false)
register('design-skills-save', value => designSkills.save(value), false)
register('design-skills-remove', value => designSkills.remove(value), false)
register('design-skills-toggle', value => designSkills.toggle(value), false)
const designMemory = createDesignMemoryHost({
  storePath: () => path.join(app.getPath('userData'), 'design-memory.json'),
})
register('design-memory-list', () => designMemory.list(), false)
register('design-memory-set-enabled', value => designMemory.setEnabled(value), false)
register('design-memory-add', value => designMemory.add(value), false)
register('design-memory-update', value => designMemory.update(value), false)
register('design-memory-remove', value => designMemory.remove(value), false)
register('design-memory-clear', () => designMemory.clear(), false)
register('design-memory-search', value => designMemory.search(value), false)
const designKnowledge = createDesignKnowledgeHost({
  storePath: () => path.join(app.getPath('userData'), 'design-knowledge.json'),
})
register('design-knowledge-list', () => designKnowledge.list(), false)
register('design-knowledge-add', value => designKnowledge.add(value), false)
register('design-knowledge-update', value => designKnowledge.update(value), false)
register('design-knowledge-remove', value => designKnowledge.remove(value), false)
register('design-knowledge-search', value => designKnowledge.search(value), false)
register('set-interface-locale', value => {
  if (value !== 'en' && value !== 'zh-CN') throw new TypeError('Unsupported interface locale')
  interfaceLocale = value
  if (window && !window.isDestroyed?.()) {
    window.setTitle?.(interfaceLocale === 'en' ? 'Futureox Design · Design Studio' : 'Futureox Design · 设计工作室')
  }
  rebuildApplicationMenu()
  return { status: 'ok' }
}, false)
const prototypeWindow = createPrototypeWindow({
  session, BrowserWindow, ipcMain, getWindow: () => window, isSketch: () => interfaceMode === 'sketch',
  root: rendererRoot, preload: path.join(here, 'prototype-preload.cjs'), mime: MIME,
})
register('prototype-open', prototypeWindow.open, false)
register('prototype-update', prototypeWindow.update, false)
register('prototype-close', value => {
  if (typeof value !== 'string') throw new TypeError('Missing prototype owner')
  return prototypeWindow.close(value)
}, false)
register('set-interface-mode', value => {
  if (value !== 'figma' && value !== 'sketch') throw new TypeError('Unsupported interface mode')
  if (value !== interfaceMode) {
    const layout = desktopWindowLayout()
    const constrain = layout && window && !window.isDestroyed()
    if (constrain) {
      if (!restoreLayoutWidth) windowLayoutWidths[layout] = window.getNormalBounds().width
      restoreLayoutWidth = true
    }
    interfaceMode = value
    if (constrain) {
      constrainEditorWindow(window)
      void saveWindowState(window)
    }
    if (value !== 'sketch') prototypeWindow.close()
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-sketch-view-options', value => {
  const requiredBoolKeys = ['selection', 'highlight', 'guides', 'comments', 'resolved']
  if (!value || typeof value.commandBar !== 'string' ||
      !/^Mod[+](?:Ctrl[+])?(?:Alt[+])?(?:Shift[+])?[A-Z]$/.test(value.commandBar) ||
      !requiredBoolKeys.every(key => typeof value[key] === 'boolean'))
    throw new TypeError('Unsupported Sketch view options')
  if (value.pixelFitting !== undefined && typeof value.pixelFitting !== 'boolean')
    throw new TypeError('Unsupported Sketch pixel fitting state')
  if (value.thumbnail !== undefined && typeof value.thumbnail !== 'boolean')
    throw new TypeError('Unsupported Sketch thumbnail state')
  if (value.stack !== undefined && value.stack !== null && (typeof value.stack !== 'object' || typeof value.stack.active !== 'boolean'))
    throw new TypeError('Unsupported Sketch stack state')
  if (value.sharedStyle !== undefined && value.sharedStyle !== null && (typeof value.sharedStyle !== 'object' || !['none', 'layer', 'text'].includes(value.sharedStyle.kind)))
    throw new TypeError('Unsupported Sketch shared style state')
  const librarySwap = value.librarySwap ?? 'none'
  if (!['none','all','selection'].includes(librarySwap)) throw new TypeError('Unsupported library scope')
  const libraryEdit = value.libraryEdit ?? 'none'
  if (!['none','available','unavailable'].includes(libraryEdit)) throw new TypeError('Unsupported library state')
  const frameOrder = value.frameOrder === undefined ? 'ltr' : value.frameOrder
  if (!['ltr','rtl'].includes(frameOrder)) throw new TypeError('Unsupported Sketch frame order')
  const nextPixelFitting = value.pixelFitting === undefined ? sketchView.pixelFitting : value.pixelFitting
  const nextThumbnail = value.thumbnail === undefined ? sketchThumbnailChecked : value.thumbnail
  const nextStack = value.stack === undefined ? sketchStackState : value.stack
  const nextSharedStyle = value.sharedStyle === undefined ? sketchSharedStyleState : value.sharedStyle
  const nextView = {
    commandBar: value.commandBar,
    selection: value.selection,
    highlight: value.highlight,
    guides: value.guides,
    comments: value.comments,
    resolved: value.resolved,
    pixelFitting: nextPixelFitting,
  }
  const changed =
    sketchFrameOrder !== frameOrder ||
    sketchLibraryEdit !== libraryEdit ||
    sketchLibrarySwap !== librarySwap ||
    sketchThumbnailChecked !== nextThumbnail ||
    Object.keys(nextView).some(key => nextView[key] !== sketchView[key]) ||
    JSON.stringify(sketchStackState) !== JSON.stringify(nextStack) ||
    JSON.stringify(sketchSharedStyleState) !== JSON.stringify(nextSharedStyle)
  if (changed) {
    sketchFrameOrder = frameOrder
    sketchLibrarySwap = librarySwap
    sketchLibraryEdit = libraryEdit
    sketchThumbnailChecked = nextThumbnail
    sketchStackState = nextStack
    sketchSharedStyleState = nextSharedStyle
    sketchView = nextView
    if (interfaceMode === 'sketch') rebuildApplicationMenu()
  }
  return { status:'ok' }
}, false)
register('set-sketch-smart-layout-pause', value => {
  if (value !== null && typeof value !== 'boolean') throw new TypeError('Invalid Smart Layout pause state')
  if (value !== sketchSmartLayoutPause) {
    sketchSmartLayoutPause = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-keyboard-layout', value => {
  if (value !== 'us-qwerty' && value !== 'de-qwertz') throw new TypeError('Unsupported Figma keyboard layout')
  if (value !== figmaKeyboardLayout) {
    figmaKeyboardLayout = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
let petHost = null
function getPetHost() {
  if (!petHost) {
    petHost = createPetHost({ BrowserWindow, session, ipcMain, screen, powerMonitor, app })
    if (window && !window.isDestroyed()) petHost.attachEditor(window)
  }
  return petHost
}
register('pet-configure', mode => getPetHost().configure(mode), false)
register('pet-event', event => petHost ? petHost.event(event) : { ok: true, accepted: false }, false)
let pluginDirectories = null
let pluginUi = null
let localPlugins = []
let pluginScan = null
let pluginCatalogWatcher = null
let pendingPluginLaunch = null
function pluginDirectoryHost() {
  if (!pluginDirectories) pluginDirectories = createPluginDirectoryHost()
  return pluginDirectories
}
const pluginStorage = createPluginStorageHost({
  folderScope: grant => pluginDirectoryHost().storageScope(grant),
  request: async (method, params, bytes, assertCurrent) => {
    if (bytes < SQLITE_OFFTHREAD_BYTES) return backend.request(method, params)
    const id = randomUUID()
    const prepared = await sqliteCodec.encodeRequest(id, method, params)
    assertCurrent()
    return backend.requestFrame(method, id, prepared.frame, prepared.wireBytes)
  },
})
function publicDeclaredPlugin(plugin) {
  return { grant: plugin.grant, id: plugin.id, name: plugin.name, displayName: plugin.displayName, manifestText: plugin.manifestText }
}
function loadDeclaredPlugins() {
  if (pluginScan) return pluginScan
  pluginScan = (async () => {
    const profile = app.getPath('userData')
    pluginCatalogWatcher ??= createPluginCatalogWatcher(profile, async () => {
      try {
        await pluginScan
        if (!quitRequested) await loadDeclaredPlugins()
      } catch { console.warn('Local plugin refresh skipped') }
    })
    const watchFolders = new Set()
    let scanned
    try { scanned = await scanDeclaredPlugins(path.join(profile, 'plugins'), { watchFolders }) }
    catch {
      scanned = { plugins: [], skipped: 0, truncated: false }
      console.warn('Local plugin scan skipped')
    }
    pluginCatalogWatcher.update(watchFolders)
    const next = pluginDirectoryHost().enableDeclared(scanned.plugins)
    const changed = next.length !== localPlugins.length || next.some((plugin, index) => plugin.grant !== localPlugins[index]?.grant)
    localPlugins = next
    if (changed) {
      rebuildApplicationMenu()
      console.log(`LOCAL_PLUGINS_ENABLED ${localPlugins.length}${scanned.skipped ? ` skipped ${scanned.skipped}` : ''}${scanned.truncated ? ' truncated' : ''}`)
    }
  })().finally(() => { pluginScan = null })
  return pluginScan
}
function pluginUiHost() {
  if (!pluginUi) pluginUi = createPluginUiHost({
    BrowserWindow, session, ipcMain,
    preloadPath: path.join(here, 'plugin-ui-preload.cjs'),
    send: (channel, value) => { if (window && !window.isDestroyed()) window.webContents.send(channel, value) },
  })
  return pluginUi
}
register('plugins-pick', async () => {
  const selected = await dialog.showOpenDialog({
    title: desktopText[interfaceLocale].openPlugin,
    properties: ['openDirectory'],
  })
  if (selected.canceled || selected.filePaths.length !== 1) return { status: 'cancelled' }
  return { status: 'ok', ...await pluginDirectoryHost().take(selected.filePaths[0]) }
}, false)
register('plugins-list', async value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  await loadDeclaredPlugins()
  return { status: 'ok', plugins: localPlugins.map(publicDeclaredPlugin) }
}, false)
register('plugins-read', async value => {
  record(value, ['grant', 'paths'])
  return { status: 'ok', ...await pluginDirectoryHost().read(value.grant, value.paths) }
}, false)
register('plugins-compile-source', async value => {
  const { source } = record(value, ['source'])
  return { status: 'ok', script: await compilePluginTypeScript(source) }
}, false)
register('plugins-storage-begin', async value => {
  const { source } = record(value, ['source'])
  return { status: 'ok', token: pluginStorage.begin(source) }
}, false)
register('plugins-storage-call', async value => {
  const { token, operation } = record(value, ['token', 'operation'])
  return { status: 'ok', value: await pluginStorage.call(token, operation) }
}, false)
register('plugins-storage-end', async value => {
  pluginStorage.end(record(value, ['token']).token)
  return { status: 'ok' }
}, false)
register('plugins-ui-open', async value => {
  record(value, ['html', 'width', 'height', 'title', 'allowedDomains'])
  await pluginUiHost().open({ ...value, parent: window })
  return { status: 'ok' }
}, false)
register('plugins-ui-post', async value => {
  record(value, ['pluginMessage'])
  pluginUiHost().post(value.pluginMessage)
  return { status: 'ok' }
}, false)
register('plugins-ui-close', async value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  if (pluginUi) pluginUi.close()
  return { status: 'ok' }
}, false)

function flushPluginLaunch() {
  if (!pendingPluginLaunch || !window || window.isDestroyed() || !rendererReady) return
  const grant = pendingPluginLaunch
  pendingPluginLaunch = null
  window.webContents.send('design-desktop:plugin-launch', { grant })
}
function launchDeclaredPlugin(grant) {
  if (!localPlugins.some(plugin => plugin.grant === grant)) return
  if (closePending || quitRequested || shutdownComplete) return
  pendingPluginLaunch = grant
  sendCommand('plugins')
  flushPluginLaunch()
}
async function openFromFileMenu() {
  if (detachedOpenDialog || closePending || quitRequested || shutdownComplete) return
  if ((window && !window.isDestroyed()) || windowOpening) {
    sendCommand('open')
    return
  }
  if (!hostReady) return
  // Without a window there is no renderer user activation for a file input.
  // Queue the native picker result with Finder items before creating a window.
  detachedOpenDialog = true
  try {
    const selected = await dialog.showOpenDialog({
      title: desktopText[interfaceLocale].openDesign,
      properties: ['openFile'],
      filters: fileFilters(),
    })
    if (!selected.canceled && selected.filePaths.length === 1 && !quitRequested && !shutdownComplete) {
      enqueueNativeFile(selected.filePaths[0])
    }
  } finally {
    detachedOpenDialog = false
  }
}
function sendCommand(command) {
  if (closePending || quitRequested || shutdownComplete) return
  if (!window || window.isDestroyed() || !rendererReady) {
    if (pendingCommands.length < 32) pendingCommands.push(command)
    else console.warn('Desktop command queue is full; wait for the editor to finish loading')
    if ((!window || window.isDestroyed()) && hostReady) void createWindow().catch(reportWindowError)
    return
  }
  window.webContents.send('design-desktop:command', command)
}
const diagnosticFiles = diagnosticFileAdapter(path.join(app.getPath('userData'), 'diagnostics'))
let diagnosticWritePending = false
register('diagnostics-read', async () => ({ok:true, data:await diagnosticFiles.read()}), false)
register('diagnostics-write', async value => {
  if (diagnosticWritePending) return {ok:false, error:{code:'BUSY'}}
  diagnosticWritePending = true
  try { await diagnosticFiles.write(value); return {ok:true} } finally { diagnosticWritePending = false }
}, false)
register('renderer-ready', (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  rendererReady = true
  for (const command of pendingCommands.splice(0)) sendCommand(command)
  flushPluginLaunch()
  return { status: 'ok' }
}, false)

// Native design-render (Metal/wgpu) serve-mode bridge: opt-in renderer path
// for real GPU frames and the E6 four-bucket memory ledger. The renderer's
// default WASM worker path is unaffected.
const closeNativeRender = registerNativeRender(ipcMain, {
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  cpuOnly,
  timeoutMs: nativeRenderTimeoutMs,
  gpuPreference,
  gpuWorkingBudgetMiB,
  pipelineCacheDir: path.join(app.getPath('userData'), 'gpu-pipeline-cache'),
  assertSender: (event) => assertSender(event, window),
})
const closeNativePreparation = registerNativePreparation(ipcMain, {
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  assertSender: event => assertSender(event, window),
  resolveSourceSnapshot: (token, senderId) => largeDocuments.resolveCanvasSnapshot(token, senderId),
  sourceBitmaps: senderId=>largeDocuments.bitmapGrant(senderId,workspaceRoots.config(workspaceRoots.current).recoveryDir),
})
registerVideoEncode(ipcMain, {
  packaged: () => app.isPackaged,
  resourcesPath: () => process.resourcesPath,
  resourcesRoot: assets,
  getSidecar: () => backend,
  assertSender: event => assertSender(event, window),
})

function publicDirectory(entry, directory) {
  return { id: directory.id, projectId: directory.projectId, updatedAt: directory.updatedAt,
    displayName: path.basename(directory.path), directoryHandle: entry?.handle,
    requiresReselection: !entry }
}
// Workspace IDs are logical identities; native paths never cross this API.
function workspaceIdentity(value) {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\x00-\x1f]/.test(value)) throw new Error('Invalid workspace identity')
  return value
}
function workspaceRevision(value, nullable = false) {
  if (nullable && value === null) return value
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid workspace revision')
  return value
}
function workspacePublic(result) {
  const { document, documentJson, ...metadata } = result
  const json = publishedDocumentJson({ document, documentJson })
  return { status: 'ok', ...metadata, cacheScope: workspaceCacheScope, ...(json ? { documentJson: json } : {}) }
}
let workspaceCacheScope
// Selection is an opaque native capability. A complete process restart is the
// storage boundary; no live renderer or callback ever sees a swapped backend.
const rootAction = action => async value => {
  try { return await action(value) } catch (error) { return workspaceRootError(error) }
}
register('workspace-root-status', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return workspaceRoots.status()
}), false)
function stageWorkspaceRoot(useDefault = false) {
  if (closePending || quitRequested || pendingWorkspaceRoot) throw Object.assign(new Error('Closing'), { code: 'BUSY' })
  return workspaceRoots.stage(useDefault)
}
register('workspace-root-select', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return stageWorkspaceRoot()
}))
register('workspace-root-default', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return stageWorkspaceRoot(true)
}))
async function activateWorkspaceRoot(selectionId) {
  if (closePending || quitRequested || pendingWorkspaceRoot) throw Object.assign(new Error('Closing'), { code: 'BUSY' })
  const root = await workspaceRoots.take(selectionId)
  if (root.storagePath === workspaceRoots.current.storagePath) return { status: 'ok', restarting: false }
  pendingWorkspaceRoot = root
  window.close() // Existing renderer close handshake drains/asks about dirty edits.
  return { status: 'ok', restarting: true }
}
register('workspace-root-activate', rootAction(async value => {
  const request = record(value, ['selectionId'])
  return activateWorkspaceRoot(request.selectionId)
}))
register('live-initial',()=>({status:'ok',documentId:initialWorkspaceId||null,sessionId:localSessionId}),false)
register('live-observe',async value=>{
  const request=record(value,['documentId','pageId','view','cursor','selection','viewHash'])
  if(request.viewHash!==undefined&&(typeof request.viewHash!=='string'||request.viewHash.length>128))throw new Error('Invalid local view version')
  const result=await backend.request('workspace.observe',{
    control:{messageType:'subscribe',view_name:'workspace',view_hash:typeof request.viewHash==='string'?request.viewHash:''},
    presence:{id:localSessionId,name:`本机窗口 ${localSessionId.slice(0,4)}`,documentId:request.documentId,pageId:request.pageId,view:request.view,cursor:request.cursor??null,selection:request.selection},
  })
  return {status:'ok',...result}
},false)
register('live-new-window',async value=>{
  const request=record(value,['id']);workspaceIdentity(request.id)
  // All peer processes are direct children of the main host, so its close gate
  // accounts for every launch it owns. A peer cannot create hidden descendants.
  if (peerWindowId !== undefined || closePending || closeFinalizing || pendingWorkspaceRoot || quitRequested)
    throw Object.assign(new Error('Window launch unavailable during workspace transition'), { code: 'BUSY' })
  if(localChildren.size>=8)throw new Error('请先关闭不再使用的本机窗口')
  pendingPeerLaunches++
  try {
    await backend.request('workspace.open',{id:request.id})
    if (closePending || closeFinalizing || pendingWorkspaceRoot || quitRequested) throw Object.assign(new Error('Closing'), { code: 'BUSY' })
    const id=randomUUID(),child=spawn(process.execPath,[...(app.isPackaged?[]:[app.getAppPath()]),`--local-peer=${id}`],{
      detached:true,stdio:'ignore',env:windowsDocumentChildEnvironment({...process.env,FORMA_LOCAL_WORKSPACE_ROOT:workspaceRoot,FORMA_LOCAL_DOCUMENT_ID:request.id}),
    })
    // Track before waiting for spawn; a simultaneous native close cannot overlook it.
    localChildren.add(child);child.once('exit',()=>localChildren.delete(child));child.once('error',()=>localChildren.delete(child))
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
    child.unref()
    return {status:'ok',windowId:id}
  } finally { pendingPeerLaunches-- }
})
register('workspace-list', async (value) => {
  const r = value === undefined ? {} : record(value, ['includeDeleted', 'limit'])
  if (r.includeDeleted !== undefined && typeof r.includeDeleted !== 'boolean') throw new Error('Invalid workspace filter')
  if (r.limit !== undefined && (!Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > 10000)) throw new Error('Invalid workspace list limit')
  return { status: 'ok', ...await backend.request('workspace.list', r) }
}, false)
register('workspace-head', async (value) => {
  const { id } = record(value, ['id'])
  workspaceIdentity(id)
  return workspacePublic(await backend.request('workspace.head', { id }))
}, false)
// Tab switches read an already-admitted workspace row. They must not take the
// file-dialog/write gate, or an in-progress import/open reports BUSY and the
// current canvas cannot change. The sidecar still admits the read on its own queue.
register('workspace-open', async (value) => {
  const r = record(value, ['id', 'revision'])
  workspaceIdentity(r.id)
  if (r.revision !== undefined) workspaceRevision(r.revision)
  return workspacePublic(await backend.request('workspace.open', r))
}, false)
register('workspace-open-current', async (value) => {
  const r = record(value, ['id', 'revision', 'hash'])
  workspaceIdentity(r.id)
  workspaceRevision(r.revision)
  if (typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.hash)) throw new Error('Invalid workspace digest')
  return workspacePublic(await backend.request('workspace.openCurrent', r))
}, false)
// Large document writes share the same off-thread validation and framing.
async function requestDocumentWrite(method, { documentJson, documentDeflate }, params) {
  if (documentDeflate === undefined) {
    const bytes = typeof documentJson === 'string' ? Buffer.byteLength(documentJson, 'utf8') : Infinity
    if (bytes > DOCUMENT_BYTE_LIMIT)
      throw new Error('Document exceeds the available document working-memory allowance')
    if (bytes < SQLITE_OFFTHREAD_BYTES)
      return backend.request(method, { ...params, document: documentFromString(documentJson) })
  } else if (documentJson !== undefined || !(documentDeflate instanceof Uint8Array) ||
      !documentDeflate.byteLength || documentDeflate.byteLength > DOCUMENT_BYTE_LIMIT) {
    throw new Error('Invalid compressed document')
  }
  const input = documentDeflate === undefined ? { documentJson } : { documentDeflate }
  const id = randomUUID()
  const encoded = await sqliteCodec.encodeRequest(id, method, { ...params, ...input })
  return backend.requestFrame(method, id, encoded.frame, encoded.wireBytes)
}
register('workspace-commit', async (value) => {
  const r = record(value, ['documentJson', 'documentDeflate', 'expectedRevision', 'mutationId'])
  workspaceRevision(r.expectedRevision, true); workspaceIdentity(r.mutationId)
  return workspacePublic(await requestDocumentWrite('workspace.commit', r, {
    expectedRevision: r.expectedRevision, mutationId: r.mutationId,
  }))
})
register('workspace-commit-delta', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'delta'])
  workspaceIdentity(r.id); workspaceRevision(r.expectedRevision); workspaceIdentity(r.mutationId)
  assertDocumentSerialization(r.delta, 256 * 1024)
  return workspacePublic(await backend.request('workspace.commitDelta', r))
})
register('workspace-trash', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'deleted'])
  workspaceIdentity(r.id); workspaceIdentity(r.mutationId); workspaceRevision(r.expectedRevision)
  if (r.deleted !== undefined && typeof r.deleted !== 'boolean') throw new Error('Invalid trash state')
  return workspacePublic(await backend.request('workspace.trash', r))
})
register('workspace-revisions', async (value) => {
  const r = record(value, ['id', 'beforeRevision'])
  workspaceIdentity(r.id)
  if (r.beforeRevision !== undefined) workspaceRevision(r.beforeRevision)
  return { status: 'ok', ...await backend.request('workspace.revisions', r) }
}, false)
register('workspace-restore', async (value) => {
  const r = record(value, ['id', 'revision', 'expectedRevision', 'mutationId'])
  workspaceIdentity(r.id); workspaceIdentity(r.mutationId); workspaceRevision(r.revision); workspaceRevision(r.expectedRevision)
  return workspacePublic(await backend.request('workspace.restore', r))
})
register('workspace-reveal', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const root = workspaceRoots.current
  if (!root?.storagePath) throw Object.assign(new Error('Workspace is unavailable'), { code: 'WORKSPACE_UNAVAILABLE' })
  const library = workspaceRoots.config(root).workspaceDb
  const target = existsSync(library) ? library : root.storagePath
  try { shell.showItemInFolder(target) }
  catch { throw Object.assign(new Error('Could not reveal the workspace'), { code: 'WORKSPACE_REVEAL_FAILED' }) }
  return { status: 'ok' }
}, false)
register('fonts-list', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  // Reuse the first bounded enumeration across document/window changes. Reads
  // still validate the actual font hash; expiration or stale reads trigger a rescan.
  if (!fontListing || Date.now() - fontListedAt > 5 * 60_000) {
    fontListedAt = Date.now()
    fontListing = backend.request('fonts.list').catch(error => { fontListing = undefined; throw error })
  }
  return { status: 'ok', ...await fontListing }
}, false)
register('fonts-read', async (value) => {
  const r = record(value, ['id']); workspaceIdentity(r.id)
  try { return { status: 'ok', ...await backend.request('fonts.read', r) } }
  catch (error) { if (['FONT_CHANGED', 'FONT_NOT_FOUND'].includes(error.code)) fontListing = undefined; throw error }
}, false)
register('text-command', async (value) => {
  if (!['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll'].includes(value)) throw new Error('Invalid text command')
  window.webContents[value]()
  return { status: 'ok' }
}, false)
register('clipboard-read', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return {status:'ok',...await readDesignClipboard(clipboard,32 * 1024 * 1024)}
}, false)
register('clipboard-write', async (value) => {
  const r=record(value,['forma','text','svg','image'])
  await writeDesignClipboard(clipboard,ClipboardItem,nativeImage,r,32 * 1024 * 1024)
  return {status:'ok'}
}, false)

register('catalog-list', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const catalog = await backend.request('catalog.list')
  const directories = []
  for (const directory of catalog.directories) {
    let entry = [...directoryGrants.entries.values()].find((item) => item.directoryId === directory.id)
    if (entry) { try { await directoryGrants.lookup(entry.handle) } catch { entry = undefined } }
    directories.push(publicDirectory(entry, directory))
  }
  return { status: 'ok', projects: catalog.projects, directories, files: catalog.files }
}, false)
register('catalog-select', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selection = await dialog.showOpenDialog(window, {
    title: desktopText[interfaceLocale].chooseProjectFolder, properties: ['openDirectory'],
  })
  if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
  // Keep the accepted document's root alive, just as file-grant eviction preserves activeHandle.
  const entry = await directoryGrants.create(selection.filePaths[0], grants.get(activeHandle)?.directoryHandle)
  try {
    const registered = await backend.request('catalog.register', { path: entry.path })
    await directoryGrants.lookup(entry.handle)
    entry.directoryId = registered.directory.id
    return { status: 'ok', project: registered.project, directory: publicDirectory(entry, registered.directory) }
  } catch (error) { await directoryGrants.revoke(entry.handle); throw error }
})
register('catalog-scan', async (value) => {
  const params = record(value, ['directoryHandle'])
  const entry = await directoryGrants.lookup(params.directoryHandle)
  const scanned = await backend.request('catalog.scan', { directoryId: entry.directoryId, path: entry.path })
  await directoryGrants.lookup(entry.handle)
  entry.files = new Map(scanned.files.map((file) => [file.id, file.relativePath]))
  return { status: 'ok', ...scanned }
}, false)
register('catalog-open', async (value) => {
  const params = record(value, ['directoryHandle', 'fileId'])
  const selected = await directoryGrants.file(params.directoryHandle, params.fileId)
  const opened = await backend.request('open', { path: selected.path, directoryId: selected.entry.directoryId })
  await directoryGrants.lookup(selected.entry.handle)
  return { status: 'ok', handle: grant(opened.path, opened.hash, selected.entry.handle),
    displayName: path.basename(opened.path), documentJson: publishedDocumentJson(opened) }
})

register('sketch-session-open', value => sketchSessions.open(value))
register('large-document-status', value => largeDocuments.status(value), false)
register('large-document-open', value => largeDocuments.open(value), false)
register('large-document-open-file', value => {
  const selected = record(value, ['path'])
  if (typeof selected.path !== 'string' || selected.path.length > 32768 || !path.isAbsolute(selected.path)) throw Error('Invalid selected file')
  return largeDocuments.open(undefined, selected.path)
}, false)
register('large-document-read', value => largeDocuments.read(value), false)
register('large-document-children', value => largeDocuments.children(value), false)
register('large-document-canvas-layout', value => largeDocuments.canvasLayout(value), false)
register('large-document-canvas-snapshot', value => largeDocuments.canvasSnapshot(value), false)
register('large-document-canvas-preview', value => largeDocuments.canvasPreview(value), false)
register('large-document-opening-view', value => largeDocuments.openingView(value), false)
register('large-document-apply', value => largeDocuments.apply(value), false)
register('large-document-project', value => largeDocuments.project(value), false)
register('large-document-scene', value => largeDocuments.scene(value), false)
register('large-document-scene-commit', value => largeDocuments.sceneCommit(value), false)
register('large-document-commit-canvas', value => largeDocuments.commitCanvas(value), false)
register('large-document-undo', value => largeDocuments.history('undo', value), false)
register('large-document-redo', value => largeDocuments.history('redo', value), false)
register('large-document-export', value => largeDocuments.export(value), false)
register('large-document-close', value => largeDocuments.close(value), false)
register('large-document-cancel', value => largeDocuments.cancel(value), false)
register('large-document-progress', value => largeDocuments.progress(value), false)
register('sketch-session-rename', value => sketchSessions.rename(value))
register('sketch-session-text-targets', value => sketchSessions.textTargets(value), false)
register('sketch-session-text-value', value => sketchSessions.textValue(value), false)
register('sketch-session-resize-legacy-container', value => sketchSessions.resizeLegacyContainer(value))
register('sketch-session-set-text-override', value => sketchSessions.setTextOverride(value))
register('sketch-session-save-as', value => sketchSessions.saveAs(value))
register('sketch-session-leaf-frame', value => sketchSessions.leafFrame(value), false)
register('sketch-session-set-leaf-frame', value => sketchSessions.setLeafFrame(value))
register('sketch-session-preview', value => sketchSessions.preview(value), false)
register('sketch-session-status', value => sketchSessions.status(value))
register('sketch-session-undo', value => sketchSessions.undo(value))
register('sketch-session-redo', value => sketchSessions.redo(value))
register('sketch-session-close', value => sketchSessions.close(value))

// A separate, read-only native admission lane. It never grants a futureox-desgin save handle.
register('sketch-inspect', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  if (sketchInspectionEpoch >= Number.MAX_SAFE_INTEGER) throw new Error('Sketch inspection epoch exhausted')
  const epoch = ++sketchInspectionEpoch, requester = window
  const selection = await dialog.showOpenDialog(requester, {
    title: desktopText[interfaceLocale].inspectSketch,
    properties: ['openFile'], filters: [{ name: desktopText[interfaceLocale].sketchFileFilter, extensions: ['sketch'] }],
  })
  if (selection.canceled || selection.filePaths.length !== 1 || window !== requester || requester.isDestroyed()) return cancelled()
  const selected = selection.filePaths[0]
  if (formatForNativePath(selected) !== 'sketch') throw new Error('Choose a .sketch file')
  const documentId = randomUUID()
  // Extension is routing only. Rust reads bounded bytes and validates the actual archive.
  const result = await backend.request('sketch.inspect', { path: selected, documentId, sessionEpoch: epoch })
  if (window !== requester || requester.isDestroyed() || sketchInspectionEpoch !== epoch) return cancelled()
  return { status: 'ok', ...sketchInspection(result, documentId, epoch, path.basename(selected)) }
})

async function readPortableDesign(selected) {
  const opened = await backend.request('open', { path: requireFd(selected) })
  return {
    status: 'ok',
    handle: grant(opened.path, opened.hash),
    displayName: path.basename(opened.path),
    documentJson: publishedDocumentJson(opened),
  }
}

register('open', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selection = await dialog.showOpenDialog(window, {
    title: desktopText[interfaceLocale].openDesign,
    properties: ['openFile'],
    filters: fileFilters(),
  })
  if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
  return readPortableDesign(selection.filePaths[0])
})
register('open-file-dialog', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selection = await dialog.showOpenDialog(window, {
    title: desktopText[interfaceLocale].openDesign,
    properties: ['openFile'],
    filters: openFileFilters(),
  })
  if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
  const selected = selection.filePaths[0]
  if (typeof selected !== 'string' || selected.length > 32 * 1024 || selected.includes('\0') || !path.isAbsolute(selected)) {
    throw Object.assign(new Error('Invalid native document path'), { code: 'INVALID_PATH' })
  }
  const extension = path.extname(selected).toLowerCase()
  if (extension === '.fd') {
    const opened = await readPortableDesign(selected)
    return { ...opened, kind: 'fd' }
  }
  const isImage = IMPORT_IMAGE_EXTENSIONS.has(extension)
  if (!isImage && !IMPORT_DESIGN_EXTENSIONS.has(extension)) {
    throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
  }
  const info = await stat(selected)
  if (!info.isFile()) {
    throw Object.assign(new Error('Selected path is not a regular file'), { code: 'INVALID_PATH' })
  }
  if ((extension === '.json' || extension === '.sketch') && info.size > LARGE_DOCUMENT_BYTES) {
    const opened = await largeDocuments.open(undefined, selected)
    if (opened?.status === 'ok') return { status: 'ok', kind: 'large', displayName: path.basename(selected), large: opened }
    return opened
  }
  const limit = isImage ? RASTER_IMPORT_BYTE_LIMIT : DOCUMENT_BYTE_LIMIT
  if (info.size > limit) {
    throw Object.assign(new Error('Selected file exceeds the current working-memory allowance'), { code: 'DOCUMENT_TOO_LARGE' })
  }
  const file = await open(selected, 'r')
  const changed = () => Object.assign(new Error('Selected file changed while opening'), { code: 'FILE_CHANGED' })
  try {
    const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
      current.size === info.size && current.mtimeMs === info.mtimeMs
    if (!sameFile(await file.stat())) throw changed()
    const bytes = new Uint8Array(info.size)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
      if (!bytesRead) throw changed()
      offset += bytesRead
    }
    if (!sameFile(await file.stat())) throw changed()
    return {
      status: 'ok',
      kind: isImage ? 'image' : 'import',
      displayName: path.basename(selected),
      bytes,
    }
  } finally {
    await file.close()
  }
})
register('open-picked-fd', (value) => readPortableDesign(record(value, ['path']).path))
register('open-pending', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selected = pendingFiles[0]
  if (!selected) return cancelled()
  let opened
  try { opened = await backend.request('open', { path: selected }) }
  catch (error) {
    // A permanently invalid Finder item is reported once and cannot block later
    // valid items. Transient backend/IO failure retains it for explicit retry.
    if (['NOT_FOUND', 'INVALID_PATH', 'INVALID_DOCUMENT', 'DOCUMENT_TOO_LARGE'].includes(error.code) && pendingFiles[0] === selected) {
      pendingFiles.shift()
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    throw error
  }
  return { status: 'ok', handle: grant(opened.path, opened.hash, undefined, selected),
    displayName: path.basename(opened.path), documentJson: publishedDocumentJson(opened), pendingCount: pendingFiles.length - 1 }
})
register('document-accept', async (value) => {
  const params = record(value, ['handle'])
  const target = await lookup(params.handle)
  activeHandle = params.handle
  if (target.pendingPath) {
    const index = pendingFiles.indexOf(target.pendingPath)
    if (index >= 0) {
      pendingFiles.splice(index, 1)
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    delete target.pendingPath
  }
  noteRecent(target.path)
  return { status: 'ok' }
})
register('save', async (value) => {
  const params = record(value, ['handle', 'documentJson', 'documentDeflate', 'saveAs'])
  if (params.saveAs !== undefined && typeof params.saveAs !== 'boolean')
    throw new Error('Invalid save mode')
  if (params.handle !== undefined && !validHandle(params.handle))
    throw new Error('Invalid file handle')
  const useOffthreadDeflate = params.documentDeflate !== undefined
  let eagerDocument
  if (!useOffthreadDeflate) {
    const bytes = typeof params.documentJson === 'string' ? Buffer.byteLength(params.documentJson, 'utf8') : Infinity
    if (bytes > DOCUMENT_BYTE_LIMIT)
      throw new Error('Document exceeds the available document working-memory allowance')
    if (bytes < SQLITE_OFFTHREAD_BYTES)
      eagerDocument = documentFromString(params.documentJson)
  } else if (params.documentJson !== undefined || !(params.documentDeflate instanceof Uint8Array) ||
      !params.documentDeflate.byteLength || params.documentDeflate.byteLength > DOCUMENT_BYTE_LIMIT) {
    throw new Error('Invalid compressed document')
  }
  let target = params.handle ? await lookup(params.handle, params.saveAs === true) : null
  const sourcePath = target?.sourcePath
  let handle = params.handle
  if (params.saveAs || !target || target.path === sourcePath) {
    const selection = await dialog.showSaveDialog(window, {
      title: desktopText[interfaceLocale].saveDesign,
      defaultPath: target?.path ? target.path.replace(/\.fd$/i,'-copy.fd') : 'Untitled.fd',
      filters: fileFilters(),
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) return cancelled()
    let selected = selection.filePath
    if (!path.extname(selected)) selected += '.fd'
    requireFd(selected)
    await assertIndependentExport(selected,sourcePath)
    const current = await backend.request('stat', { path: selected })
    if (selected !== selection.filePath && current.hash !== null) {
      const overwrite = await dialog.showMessageBox(window, {
        type: 'warning',
        title: desktopText[interfaceLocale].replaceTitle,
        message: desktopText[interfaceLocale].replaceMessage(path.basename(selected)),
        detail: desktopText[interfaceLocale].replaceDetail(selected),
        buttons: [desktopText[interfaceLocale].cancel, desktopText[interfaceLocale].replace],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (overwrite.response !== 1) return cancelled()
    }
    // Dialog owns overwrite consent; stat supplies a precise CAS baseline for the sidecar.
    target = { path: current.path, hash: current.hash, sourcePath }
    handle = undefined
  }
  await assertIndependentExport(target.path,sourcePath)
  const saveParams = {
    path: target.path,
    expectedHash: target.hash,
    ...(target.directoryHandle ? { directoryId: (await directoryGrants.lookup(target.directoryHandle)).directoryId } : {}),
  }
  const saved = eagerDocument !== undefined
    ? await backend.request('save', { ...saveParams, document: eagerDocument })
    : await requestDocumentWrite('save', params, saveParams)
  if (handle) grants.set(handle, { ...target, path: saved.path, hash: saved.hash })
  else handle = grant(saved.path, saved.hash, undefined, undefined, sourcePath ?? null)
  activeHandle = handle
  noteRecent(saved.path)
  return {
    status: 'ok',
    handle,
    displayName: path.basename(saved.path),
    ...(saved.warning ? { warning: saved.warning } : {}),
  }
})
// Panel FD and ZIP exports. This does not adopt the file, grant a path, or
// widen the blob allowlist. The native dialog is the only destination.
register('export-product-file', async value => {
  const params = record(value, ['kind', 'filename', 'bytes'])
  const kind = params.kind
  const text = desktopText[interfaceLocale]
  if (kind !== 'fd' && kind !== 'html-zip' && kind !== 'assets-zip') {
    return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected(kind) }
  }
  const expected = kind === 'fd' ? '.fd' : '.zip'
  const limit = kind === 'fd' ? Math.min(FD_EXPORT_BYTE_LIMIT, DOCUMENT_BYTE_LIMIT)
    : kind === 'assets-zip' ? ASSET_ZIP_BYTE_LIMIT : HTML_ZIP_BYTE_LIMIT
  let admitted
  try { admitted = validateProductExport(kind, params.bytes, limit) }
  catch (error) {
    if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected(kind) }
    }
    throw error
  }
  const selection = await dialog.showSaveDialog(window, {
    title: text.exportDesign,
    defaultPath: exportDialogName(kind, params.filename),
    filters: [{ name: text.exportFileFilter, extensions: [expected.slice(1)] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  })
  if (selection.canceled || !selection.filePath) return cancelled()
  let choice
  try { choice = normalizeExportChoice(kind, selection.filePath) }
  catch (error) {
    const actual = typeof error?.actual === 'string' ? error.actual : ''
    return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportExtension(actual, expected) }
  }
  try { await publishProductExport(choice, admitted) }
  catch (error) {
    if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
      const message = error.reason === 'exists' ? text.exportAppendedExists(expected) : text.productExportRejected(kind)
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message }
    }
    throw error
  }
  return { status: 'ok', displayName: choice.basename }
})
register('recovery-write', async (value) => {
  const params = record(value, ['handle', 'documentJson', 'documentDeflate', 'displayName'])
  if (
    params.displayName !== undefined &&
    (typeof params.displayName !== 'string' || params.displayName.length > 256)
  ) {
    throw new Error('Invalid display name')
  }
  const source = params.handle === undefined ? null : await lookup(params.handle, true)
  const saved = await requestDocumentWrite('recovery.write', params, {
    recoveryId,
    sourcePath: source?.path ?? null,
    sourceHash: source?.hash ?? null,
  })
  return { status: 'ok', ...(saved.warning ? { warning: saved.warning } : {}) }
})
register('recovery-clear', async (value) => {
  const params = value === undefined ? {} : record(value, ['recoveryHandle'])
  if (
    params.recoveryHandle !== undefined &&
    (!validHandle(params.recoveryHandle) || !recoveredSources.has(params.recoveryHandle))
  )
    throw new Error('Unknown adopted recovery handle')
  await backend.request('recovery.remove', { recoveryId })
  if (params.recoveryHandle) {
    await backend.request('recovery.remove', {
      recoveryId: recoveredSources.get(params.recoveryHandle),
    })
    recoveredSources.delete(params.recoveryHandle)
  }
  recoveryId = randomUUID()
  return { status: 'ok' }
})
register('recovery-read', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const found = await backend.request('recovery.list')
  const entries = [...found.entries].sort((a, b) => b.updatedAt - a.updatedAt)
  if (!entries.length) {
    if (found.issues.length)
      return {
        status: 'error',
        code: 'RECOVERY_INVALID',
        message: desktopText[interfaceLocale].recoveryUnreadable,
      }
    return cancelled()
  }
  const recoveryWarning = found.issues.length
    ? desktopText[interfaceLocale].recoveryWarning(found.issues.length)
    : ''
  // Read-only recovery selection. Never reattach an original writable capability.
  for (const candidate of entries) {
    const answer = await dialog.showMessageBox(window, {
      type: 'question',
      title: desktopText[interfaceLocale].recoverTitle,
      message: desktopText[interfaceLocale].recoverMessage(String(candidate.name).slice(0, 160)),
      detail:
        recoveryWarning +
        desktopText[interfaceLocale].recoverDetail,
      buttons: [desktopText[interfaceLocale].recoverCopy, desktopText[interfaceLocale].nextSnapshot, desktopText[interfaceLocale].cancel],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    if (answer.response === 2) return cancelled()
    if (answer.response === 1) continue
    const restored = await backend.request('recovery.read', { recoveryId: candidate.recoveryId })
    const recoveryHandle = randomUUID()
    if (recoveryGrants.size >= 16) recoveryGrants.delete(recoveryGrants.keys().next().value)
    recoveryGrants.set(recoveryHandle, { recoveryId: candidate.recoveryId, hash: restored.hash })
    return {
      status: 'ok',
      recoveryHandle,
      displayName: `${String(restored.name).slice(0, 160)} (Recovered)`,
      documentJson: publishedDocumentJson(restored),
    }
  }
  return cancelled()
})
register('recovery-accept', async (value) => {
  const params = record(value, ['recoveryHandle'])
  if (!validHandle(params.recoveryHandle) || !recoveryGrants.has(params.recoveryHandle))
    throw new Error('Unknown recovery handle')
  const source = recoveryGrants.get(params.recoveryHandle)
  const sourceId = source.recoveryId
  const restored = await backend.request('recovery.read', { recoveryId: sourceId })
  if (restored.hash !== source.hash)
    throw Object.assign(new Error('Recovery changed'), { code: 'CONFLICT' })
  const nextId = randomUUID()
  // Fork the writable identity without consuming a snapshot slot yet. The source remains
  // durable and immutable, including when all recovery slots are full. A user can restore
  // and save that source to free a slot; later edits report quota errors rather than evicting.
  recoveryId = nextId
  recoveredSources.set(params.recoveryHandle, sourceId)
  recoveryGrants.delete(params.recoveryHandle)
  return { status: 'ok' }
})
register(
  'dirty',
  (value) => {
    if (typeof value !== 'boolean') throw new Error('Invalid dirty state')
    dirty = value
    window.setDocumentEdited(dirty)
  },
  false,
)
register(
  'close-response',
  async (value) => {
    const answer = record(value, ['allow', 'requestId'])
    if (typeof answer.allow !== 'boolean') throw new Error('Invalid close response')
    if (!closePending || closeFinalizing || answer.requestId !== closeRequestId) return { accepted: false }
    clearTimeout(closeTimer)
    closeFinalizing = true
    try {
      if (answer.allow && await sketchSessions.beforeWindowClose()) {
        if (!(await commitWorkspaceSwitch())) return { accepted: false }
        permitClose = true
        window.close()
      } else {
        pendingWorkspaceRoot = undefined
        quitRequested = false
        // A rejected Sketch/native approval must also thaw the renderer close fence.
        return { accepted: !answer.allow }
      }
      return { accepted: true }
    } finally { closePending = false; closeFinalizing = false }
  },
  false,
)

async function commitWorkspaceSwitch() {
  if (!pendingWorkspaceRoot) return true
  const target = pendingWorkspaceRoot
  pendingWorkspaceRoot = undefined
  try {
    if (!workspaceRoots.canSwitch()) throw Object.assign(new Error('Other windows are open'), { code: 'WORKSPACE_ROOT_PEERS' })
    await workspaceRoots.verify(target)
    await workspaceRoots.probe(workspaceRoots.config(target))
    await workspaceRoots.persist(target)
    try { app.relaunch() }
    catch {
      await workspaceRoots.persist(workspaceRoots.current)
      throw Object.assign(new Error('Relaunch unavailable'), { code: 'WORKSPACE_ROOT_RESTART' })
    }
    quitRequested = true
    return true
  } catch (error) {
    quitRequested = false
    await dialog.showMessageBox(window, { type: 'error', title: desktopText[interfaceLocale].workspaceNotChanged, message: workspaceRootError(error).message, buttons: [desktopText[interfaceLocale].keepWorkspace], noLink: true })
    return false
  }
}

async function closeFallback() {
  if (!closePending || !window || window.isDestroyed()) return
  const requestId = closeRequestId
  const requestWindow = window
  // A renderer that failed to load/crashed cannot approve discarding work implicitly.
  const answer = await dialog.showMessageBox(requestWindow, {
    type: 'warning',
    title: desktopText[interfaceLocale].unresponsiveTitle,
    message: desktopText[interfaceLocale].closeUnsavedMessage,
    detail: desktopText[interfaceLocale].closeUnsavedDetail,
    buttons: [desktopText[interfaceLocale].keepOpen, desktopText[interfaceLocale].closeWithoutSaving],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  if (
    !closePending || closeFinalizing ||
    closeRequestId !== requestId ||
    window !== requestWindow ||
    requestWindow.isDestroyed()
  )
    return
  closeFinalizing = true
  try {
    if (answer.response === 1 && await sketchSessions.beforeWindowClose()) {
      if (!(await commitWorkspaceSwitch())) return
      permitClose = true
      window.close()
    } else { pendingWorkspaceRoot = undefined; quitRequested = false }
  } finally { closePending = false; closeFinalizing = false }
}

async function createWindow() {
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore()
    window.focus()
    return window
  }
  if (windowOpening) return windowOpening
  if (quitRequested || shutdownComplete) return
  windowOpening = buildWindow().finally(() => { windowOpening = undefined })
  return windowOpening
}
async function buildWindow() {
  await windowCleanup
  await windowStateWrites
  let saved
  try { saved = await readWindowState(path.join(app.getPath('userData'), 'window-state-v1.json')) }
  catch (error) { console.warn('Could not restore window preferences:', error.message) }
  if (desktopWindowLayout() && saved?.layout) {
    interfaceMode = saved.layout
    windowLayoutWidths = saved.layoutWidths
  }
  restoreLayoutWidth = false
  const layout = desktopWindowLayout()
  const placement = fitWindowState(saved, screen.getAllDisplays(), screen.getPrimaryDisplay(), {
    layout, preferredWidth: windowLayoutWidths[layout],
  })
  permitClose = !!renderCheck; closePending = false; closeRequestId = undefined; dirty = !renderCheck; rendererReady = false
  const isolated = session.fromPartition('persist:forma-desktop')
  if (!sessionConfigured) {
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.setDevicePermissionHandler(() => false)
  isolated.on('will-download', (event, item, contents) => {
    const name = Array.from(path.basename(item.getFilename()))
      .map((character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || '/\\'.includes(character)
          ? '_'
          : character,
      )
      .join('')
      .slice(0, 200)
      const extension = path.extname(name).toLowerCase()
      // FD and ZIP panel exports use export-product-file.
      const allowed = ['.png', '.svg', '.svgz', '.jpg', '.jpeg', '.webp', '.tiff', '.tif', '.heic', '.pdf', '.json', '.fdlib', '.sketch', '.fig'].includes(
      extension,
    )
    if (
      !window ||
      contents !== window.webContents ||
      contents.mainFrame.url !== APP_URL ||
      item.getInitiatorOrigin() !== 'design-app://app' ||
      !/^blob:design-app:\/\/app\/[0-9a-f-]+$/.test(item.getURL())
    ) {
      event.preventDefault()
      return
    }
    if (!allowed) {
      event.preventDefault()
      void dialog.showMessageBox(window, {
        type: 'error',
        message: desktopText[interfaceLocale].rejectedDownload(extension),
      })
      return
    }
    const total = item.getTotalBytes()
    if (!Number.isSafeInteger(total) || total <= 0 || total > 64 * 1024 * 1024) {
      event.preventDefault()
      void dialog.showMessageBox(window, {
        type: 'error',
        message: desktopText[interfaceLocale].exportUnknownSize,
      })
      return
    }
    // Existing React export buttons use Blob downloads. Retain them behind a native Save
    // dialog, without exposing paths, arbitrary MIME writes, network downloads or shell APIs.
    item.setSaveDialogOptions({
      title: desktopText[interfaceLocale].exportDesign,
      defaultPath: name,
      filters: [{ name: desktopText[interfaceLocale].exportFileFilter, extensions: [path.extname(name).slice(1)] }],
      properties: ['showOverwriteConfirmation'],
    })
    let sizeFailed = false
    const sketchURL = extension === '.sketch' ? item.getURL() : null
    item.once('done', (_event, state) => {
      if (sketchURL && !contents.isDestroyed() && contents.mainFrame.url === APP_URL) {
        contents.send('design-desktop:sketch-download', {
          url: sketchURL, completed: state === 'completed' && !sizeFailed,
        })
      }
      if (state === 'interrupted' && window && !window.isDestroyed())
        void dialog.showMessageBox(window, {
          type: 'error',
          message: desktopText[interfaceLocale].exportInterrupted,
        })
    })
    item.on('updated', () => {
      if (
        !sizeFailed &&
        (item.getReceivedBytes() > 64 * 1024 * 1024 || item.getTotalBytes() > 64 * 1024 * 1024)
      ) {
        sizeFailed = true
        item.cancel()
        void dialog.showMessageBox(window, {
          type: 'error',
          message: desktopText[interfaceLocale].exportTooLarge,
        })
      }
    })
  })
  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        !isAppResource(details.url) &&
        !details.url.startsWith('blob:design-app://app/') &&
        !details.url.startsWith('data:'),
    })
  })
  await isolated.protocol.handle('design-app', async (request) => {
    try {
      if(isAppResource(request.url)&&new URL(request.url).pathname.startsWith('/source-image/')){
        return await serveSourceBitmap(request,owner=>largeDocuments.bitmapOwner(owner),workspaceRoots.config(workspaceRoots.current).recoveryDir)
      }
      if (renderCheck && isAppResource(request.url)) {
        const response = await serveRenderCheck(request)
        if (response) return response
      }
      if (request.method !== 'GET' || !isAppResource(request.url)) {
        if (smoke) smokeProtocolFailures++
        return new Response('Forbidden', { status: 403 })
      }
      const asset = new URL(request.url)
      // Packaged Electron apps ship NotoSansSC.ttf once in Resources/fonts/ rather than
      // duplicating the 17.77 MiB font inside app.asar/renderer/fonts/.
      const sharedFontsRoot = app.isPackaged ? process.resourcesPath : assets
      const resource = asset.pathname === '/fonts/NotoSansSC.ttf'
        ? await resourcePath(sharedFontsRoot, request.url).catch(() => resourcePath(rendererRoot, request.url))
        : await resourcePath(rendererRoot, request.url)
      const mime = MIME[path.extname(resource)]
      if (!mime) {
        if (smoke) smokeProtocolFailures++
        return new Response('Not found', { status: 404 })
      }
      const bytes = await readFile(resource)
      const immutable = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|wasm|woff2?|ttf)$/.test(asset.pathname) ||
        (asset.pathname === '/kernel/design_kernel_bg.wasm' || /^\/fonts\/[A-Za-z0-9_./-]+\.ttf$/.test(asset.pathname)) && /^[0-9a-f]{64}$/.test(asset.searchParams.get('v') ?? '')
      return new Response(bytes, {
        headers: {
          'Content-Type': mime,
          'Content-Length': String(bytes.byteLength),
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
        },
      })
    } catch {
      if (smoke) smokeProtocolFailures++
      return new Response('Not found', { status: 404 })
    }
  })
  sessionConfigured = true
  }
  const brandIcon = path.resolve(here, '../assets/branding', process.platform === 'win32' ? 'futureox-desgin.ico' : process.platform === 'darwin' ? 'futureox-desgin-macos.png' : 'futureox-desgin.png')
  if (process.platform === 'darwin') app.dock?.setIcon(brandIcon)
  window = new BrowserWindow({
    icon: brandIcon,
    ...placement.bounds,
    minWidth: placement.minWidth,
    minHeight: placement.minHeight,
    title: applicationName,
    show: false,
    backgroundColor: windowBackgroundColor(nativeTheme),
    // The editor draws its own top bar; keep the native menu reachable with Alt
    // on Windows instead of a permanent second menu row.
    autoHideMenuBar: process.platform === 'win32',
    // macOS only. hiddenInset draws the traffic lights in the web content, so
    // they sit in the single editor bar (Figma 38px, Sketch 53px) instead of a
    // system title bar plus a second 48–64px header. Linux and Windows skip
    // this branch and keep the default frame; the page origin stays the top of
    // the web content, and this does not insert a 31pt title bar on Linux.
    // trafficLightPosition is placed for the shorter Figma bar (about 12px
    // lights, top at 12px). Those lights still fall inside the taller Sketch
    // bar. The renderer adds left padding only for data-window-controls="inset"
    // (Electron whose user agent reports Mac OS X). Dragging the empty part of
    // the bar moves the window; controls opt out with -webkit-app-region.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 12, y: 12 },
    } : {}),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      additionalArguments: [
        `--core-document-memory-bytes=${DOCUMENT_MEMORY_BYTES}`,
        ...(cpuOnly ? ['--core-cpu-only'] : []),
        ...(hdrDisplay ? ['--desktop-hdr-display'] : []),
        ...(displayDither ? ['--desktop-display-dither'] : []),
        ...displayCapabilityArguments(screen.getPrimaryDisplay()),
        ...(gpuWorkingBudgetMiB === undefined ? [] : [`--core-gpu-working-budget-mib=${gpuWorkingBudgetMiB}`]),
        ...(gpuColdStartFallbackMs === undefined || cpuOnly ? [] : [`--core-gpu-cold-start-fallback-ms=${gpuColdStartFallbackMs}`]),
        ...(gpuColdStartReference && !cpuOnly ? ['--core-gpu-cold-start-reference'] : []),
        ...(gpuColdStartPrograms && !cpuOnly ? ['--core-gpu-cold-start-programs'] : []),
        ...(renderDiagnosticsEnabled?['--core-render-diagnostics',...(process.env.CORE_RENDER_DIAGNOSTICS==='detail'?['--core-render-diagnostics-detail']:[])]:[]),
      ],
      session: isolated,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      // Isolated validation must not inherit occlusion-based timer throttling
      // when the operator reads the report in another app. Product policy stays unchanged.
      backgroundThrottling: !renderCheck && !smoke && !inactiveAcceptance,
      spellcheck: false,
    },
  })
  const ownedWindow = window
  // Moving across displays must not clamp the in-progress drag back to its origin.
  ownedWindow.on('move', () => constrainEditorWindow(ownedWindow, { fitBounds: false }))
  for (const event of ['unmaximize', 'leave-full-screen'])
    ownedWindow.on(event, () => constrainEditorWindow(ownedWindow))
  petHost?.attachEditor(ownedWindow)
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'])
    window.on(event, () => { clearTimeout(windowStateTimer); windowStateTimer = setTimeout(() => void saveWindowState(ownedWindow), 200) })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Forward renderer console logs to terminal (for debugging)
  window.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if(renderDiagnosticsEnabled && message.startsWith(PREFIX) && message.length < 262144) {
      try { const value=JSON.parse(message.slice(PREFIX.length)); if(value.batch){const batch=sanitizeBatch(value.batch);if(batch.length)console.log(PREFIX+JSON.stringify({batch}))}else{const record=sanitizeRecord(value); if(record) console.log(PREFIX+JSON.stringify(record))} } catch {}
      return
    }
    if (message.includes('[imageLevel]') || message.includes('[Image Pixel Check]') || message.includes('GPU')) {
      const levelName = ['', 'INFO', 'WARN', 'ERROR'][level] || 'LOG'
      console.log(`[RENDERER ${levelName}] ${message}`)
    }
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    terminalDiagnostics.record('renderer-exit',{exitCode:details.exitCode,reasonCode:processExitReason(details.reason),quitRequested,permitClose})
    terminalDiagnostics.flush()
  })
  window.webContents.on('before-input-event', (event, input) => {
    forwardNativeEditorShortcut(event, input, {
      platform: process.platform, interfaceMode, figmaKeyboardLayout, sendCommand,
      setIgnoreMenuShortcuts: (ignore) => ownedWindow.webContents.setIgnoreMenuShortcuts(ignore),
    })
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      prototypeWindow.close()
      void automationBridge.close()
    }
  })
  window.webContents.on('render-process-gone', () => {
    prototypeWindow.close()
    void automationBridge.close()
    pluginStorage.clear()
    dirty = true
  })
  window.once('ready-to-show', () => {
    if (smoke || inactiveAcceptance) return
    if (placement.maximized) ownedWindow.maximize()
    if (placement.fullscreen) ownedWindow.setFullScreen(true)
    ownedWindow.show()
  })
  let tabCloseRequestId
  function requestRendererClose(intent) {
    // A real window close or quit supersedes a pending tab-only request.
    if (closePending && (intent === 'tab' || closeRequestId !== tabCloseRequestId || closeFinalizing)) return
    clearTimeout(closeTimer)
    closePending = true
    closeRequestId = randomUUID()
    tabCloseRequestId = intent === 'tab' ? closeRequestId : undefined
    ownedWindow.webContents.send('design-desktop:close-request',
      intent === 'tab' ? { requestId: closeRequestId, intent } : { requestId: closeRequestId })
    closeTimer = setTimeout(() => void closeFallback(), 20_000)
  }
  window.on('close', (event) => {
    void saveWindowState(ownedWindow)
    if (permitClose) return
    // Always let the renderer drain recovery/save work, even if the last dirty flag was false.
    event.preventDefault()
    requestRendererClose()
  })
  if (process.platform === 'win32') {
    let sessionEndRefused = false
    // Flush the latest placement synchronously, then use the regular close
    // handshake to drain pending renderer and backend writes.
    ownedWindow.on('query-session-end', event => {
      handleQuerySessionEnd(event, {
        platform: process.platform,
        shutdownComplete,
        alreadyRefused: sessionEndRefused,
        flush: () => {
          sessionEndRefused = true
          quitRequested = true
          writeWindowStateSync(path.join(app.getPath('userData'), 'window-state-v1.json'), currentWindowState(ownedWindow))
        },
        quitAfterFlush: () => ownedWindow.close(),
        warn: () => console.warn('Could not flush the session-end window state'),
      })
    })
  }
  window.on('closed', () => {
    prototypeWindow.close()
    designAi.dispose()
    designAgent.dispose()
    externalMcp.dispose()
    if (pluginUi) pluginUi.close()
    if (pluginDirectories) pluginDirectories.clear()
    pluginStorage.clear()
    clearTimeout(closeTimer)
    clearTimeout(windowStateTimer)
    window = undefined
    rendererReady = false
    pendingCommands.length = 0
    pendingPluginLaunch = null
    activeHandle = undefined
    grants.clear(); recoveryGrants.clear(); recoveredSources.clear()
    recoveryId = randomUUID()
    windowCleanup = Promise.all([directoryGrants.clear(), closeNativeRender(), closeNativePreparation(), automationBridge.close()])
    if (process.platform !== 'darwin' || quitRequested) void shutdown()
  })
  rebuildApplicationMenu = () => {
  const sketchMenu = interfaceMode === 'sketch' && process.platform === 'darwin'
  const figmaMenu = interfaceMode === 'figma'
  const prototypeItems = family => Object.entries(sketchPrototypeMenu)
    .filter(([, [group]]) => group === family)
    .map(([id, [, zh, en]]) => ({ id, label: interfaceLocale === 'en' ? en : zh, click: () => sendCommand(id) }))
  const sketchAlignments = [
    ['Left', 'align-left', 'Control+Command+Left'],
    ['Horizontally', 'align-horizontal-center', 'Control+Command+H'],
    ['Right', 'align-right', 'Control+Command+Right'],
    ['Top', 'align-top', 'Control+Command+Up'],
    ['Vertically', 'align-vertical-center', 'Control+Command+V'],
    ['Bottom', 'align-bottom', 'Control+Command+Down'],
  ]
  const viewMenu = {
    label: 'View',
    submenu: [
      ...(guiTest ? [{
        label: 'Capture GUI test screenshot',
        accelerator: 'CmdOrCtrl+Shift+9',
        click: async () => {
          const screenshot = path.join(app.getPath('userData'), 'desktop-gui-test.png')
          try {
            await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
            console.log(`DESKTOP_GUI_SCREENSHOT ${screenshot}`)
          } catch (error) {
            console.error('Desktop GUI screenshot failed:', error)
          }
        },
      }, { type: 'separator' }] : []),
      ...(figmaMenu ? [
        { label: 'Pixel Grid', accelerator: "Shift+'", registerAccelerator: false, click: () => sendCommand('toggle-pixel-grid') },
        { label: 'Layout Grids', accelerator: 'Shift+G', registerAccelerator: false, click: () => sendCommand('toggle-layout-grids') },
        { label: 'Rulers', accelerator: 'Shift+R', registerAccelerator: false, click: () => sendCommand('toggle-rulers') },
        { label: 'Outlines', accelerator: 'Shift+O', registerAccelerator: false, click: () => sendCommand('toggle-outlines') },
        { label: 'Show/Hide UI', accelerator: 'CmdOrCtrl+\\', registerAccelerator: false, click: () => sendCommand('toggle-ui') },
        { type: 'separator' },
      ] : []),
      { label: 'Center Selection', click: () => sendCommand('center-selection') },
      ...(sketchMenu ? [
        { label: 'Canvas', accelerator: 'Control+1', registerAccelerator: false, click: () => sendCommand('sketch-show-canvas') },
        { label: 'Assets', accelerator: 'Control+2', registerAccelerator: false, click: () => sendCommand('sketch-show-assets') },
        { label: 'Sidebar', submenu: [
          { label: 'Show/Hide Sidebar', accelerator: 'Alt+Command+1', registerAccelerator: false, click: () => sendCommand('toggle-left-sidebar') },
          { label: 'Focus Layer List', accelerator: 'Control+F', registerAccelerator: false, click: () => sendCommand('sketch-focus-layers') },
          { label: 'Collapse All Groups', accelerator: 'Control+Command+C', registerAccelerator: false, click: () => sendCommand('sketch-collapse-layers') },
          { label: 'Reveal Selection in Layer List', accelerator: 'Shift+Command+J', registerAccelerator: false, click: () => sendCommand('sketch-reveal-layer') },
        ] },
        { label: 'Canvas Display', submenu: [
          { label: 'Layer Selection', type:'checkbox', checked: sketchView.selection, click: item => { if (item) item.checked = sketchView.selection; sendCommand('sketch-show-selection') } },
          { label: 'Layer Highlight', type:'checkbox', checked: sketchView.highlight, click: item => { if (item) item.checked = sketchView.highlight; sendCommand('sketch-show-highlight') } },
          { label: 'All Guides', type:'checkbox', checked: sketchView.guides, click: item => { if (item) item.checked = sketchView.guides; sendCommand('sketch-show-guides') } },
        ] },
        { label: 'Comments', submenu: [
          { label:'Show Comments', type:'checkbox', checked:sketchView.comments, accelerator:'Control+N', registerAccelerator:false,
            click: item => { if (item) item.checked = sketchView.comments; sendCommand('sketch-show-comments') } },
          { label:'Include Resolved', type:'checkbox', checked:sketchView.resolved, accelerator:'Control+Shift+N', registerAccelerator:false,
            click: item => { if (item) item.checked = sketchView.resolved; sendCommand('sketch-include-resolved') } },
        ] },
        { label: 'Show/Hide Inspector', accelerator: 'Alt+Command+2', registerAccelerator: false, click: () => sendCommand('toggle-right-inspector') },
        { label: 'Show/Hide UI', accelerator: 'Command+.', registerAccelerator: false, click: () => sendCommand('toggle-ui') },
        { label: 'Previous Frame', click: () => sendCommand('zoom-previous-frame') },
        { label: 'Next Frame', click: () => sendCommand('zoom-next-frame') },
        // Native Sketch switches pages with Fn↑/Fn↓; the renderer owns that
        // chord so the menu carries no accelerator that would double-handle it.
        { label: 'Previous Page', click: () => sendCommand('previous-page') },
        { label: 'Next Page', click: () => sendCommand('next-page') },
        { type: 'separator' },
        { label: 'Fit Canvas', accelerator: 'CmdOrCtrl+1', click: () => sendCommand('zoom-fit') },
        { label: 'Zoom to Selection', accelerator: 'CmdOrCtrl+2', click: () => sendCommand('zoom-selection') },
        { label: 'Show Pixels on Zoom', accelerator: 'Control+P', registerAccelerator: false, click: () => sendCommand('toggle-pixel-preview') },
        { label: 'Toggle Pixel Grid', accelerator: 'Control+X', registerAccelerator: false, click: () => sendCommand('toggle-pixel-grid') },
        { type: 'separator' },
      ] : figmaMenu ? [
        { label: 'Zoom to Fit', accelerator: 'Shift+1', registerAccelerator: false, click: () => sendCommand('zoom-fit') },
        { label: 'Zoom to Selection', accelerator: 'Shift+2', registerAccelerator: false, click: () => sendCommand('zoom-selection') },
        { type: 'separator' },
        { label: 'Previous Page', click: () => sendCommand('previous-page') },
        { label: 'Next Page', click: () => sendCommand('next-page') },
        { type: 'separator' },
      ] : []),
      { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => sendCommand('zoom100') },
      { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => sendCommand('zoomIn') },
      { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => sendCommand('zoomOut') },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }
  return Menu.setApplicationMenu(
    Menu.buildFromTemplate(localizeNativeMenu([
      ...(process.platform === 'darwin' ? [{
        role: 'appMenu',
        submenu: [
          { label: 'About Futureox Design', role: 'about' },
          { type: 'separator' },
          { label: 'Settings… / 设置', accelerator: nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout), registerAccelerator: false, click: () => sendCommand('settings') },
          { type: 'separator' },
          { label: 'Services', role: 'services', submenu: [] },
          { type: 'separator' },
          { label: 'Hide Futureox Design', role: 'hide' },
          { label: 'Hide Others', role: 'hideOthers' },
          { label: 'Show All', role: 'unhide' },
          { type: 'separator' },
          { label: 'Quit Futureox Design', role: 'quit' },
        ],
      }] : []),
      {
        label: 'File',
        submenu: [
          { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new') },
          // Profile-specific page chords belong to the renderer, not a global accelerator.
          { label: 'New Page', click: () => sendCommand('new-page') },
          ...(sketchMenu ? [
            { label: 'Open Workspace Document…', accelerator: 'Command+O', click: () => sendCommand('sketch-open-workspace') },
            { label: 'Document Settings…', accelerator: 'Shift+Command+,', click: () => sendCommand('sketch-document-settings') },
          ] : []),
          { label: 'Open…', accelerator: sketchMenu ? 'Shift+Command+O' : 'CmdOrCtrl+O', click: () => { void openFromFileMenu().catch(reportWindowError) } },
          ...(pendingFiles.length > 0 ? [{ label: pendingNativeFileMenuLabel(process.platform), click: () => sendCommand('openPending') }] : []),
          ...(process.platform === 'darwin' ? [{ role: 'recentDocuments', submenu: [
            { label: 'Clear Recent', role: 'clearRecentDocuments' },
          ] }] : []),
          { type: 'separator' },
          { label: 'Edits are saved automatically', enabled: false },
          ...(interfaceMode === 'sketch' ? [
            { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('save') },
            {
              label: 'Duplicate document',
              accelerator: 'CmdOrCtrl+Shift+S',
              click: () => sendCommand('duplicate-document'),
            },
          ] : []),
          {
            label: 'Export design copy (.fd)…',
            accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Alt+Shift+S' : 'CmdOrCtrl+Shift+S',
            click: () => sendCommand('saveAs'),
          },
          {
            label: 'Export…',
            accelerator: 'CmdOrCtrl+Shift+E',
            registerAccelerator: false,
            click: () => sendCommand('export-all-assets'),
          },
          {
            label: 'Export Frames to PDF…',
            click: () => sendCommand('export-frames-pdf'),
          },
          {
            label: 'Export PNG @2x',
            click: () => sendCommand('export-png'),
          },
          ...(interfaceMode === 'sketch' ? [
            { label: 'Reduce File Size…', click: () => sendCommand('sketch-reduce-file-size') },
            { label: 'Command Bar', registerAccelerator:false,
              accelerator: sketchView.commandBar.replace('Mod+', 'CmdOrCtrl+'), click: () => sendCommand('command-search') },
          ] : []),
          { label: 'Recover unsaved design…', click: () => sendCommand('recover') },
          { type: 'separator' },
          (figmaMenu || sketchMenu) ? { label: sketchMenu ? 'Close Document' : 'Close Window', accelerator: 'CmdOrCtrl+W', click: (_item, focusedWindow) => {
            if (focusedWindow === ownedWindow && rendererReady && !permitClose) requestRendererClose('tab')
            else focusedWindow?.close()
          } } : { role: 'close' },
        ],
      },
      { label: 'Edit', submenu: [
        ...(process.platform !== 'darwin' ? [
          { label: 'Settings… / 设置', accelerator: nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout), click: () => sendCommand('settings') },
          { type: 'separator' },
        ] : []),
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => sendCommand('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: () => sendCommand('redo') },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', click: () => sendCommand('cut') },
        ...(sketchMenu ? [
          { label: 'Copy', submenu: [
            { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => sendCommand('copy') },
            { label: 'Copy Properties', accelerator: 'CmdOrCtrl+Alt+C', click: () => sendCommand('copy-properties') },
            { type: 'separator' },
            { id: 'sketch-copy-css', label: 'Copy CSS Code', click: () => sendCommand('sketch-copy-css') },
            { label: 'Copy SVG Code', click: () => sendCommand('copy-as-svg') },
            { label: 'Copy as PNG', registerAccelerator: false, click: () => sendCommand('copy-as-png') },
          ] },
          { label: 'Paste', submenu: [
            { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => sendCommand('paste') },
            { label: 'Paste Over Selection', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendCommand('paste-over-selection') },
            { label: 'Paste and Replace', accelerator: 'CmdOrCtrl+Shift+R', registerAccelerator: false, click: () => sendCommand('paste-to-replace') },
            { label: 'Paste as Rich Text', accelerator: 'Alt+Shift+Command+V', registerAccelerator: false, click: () => sendCommand('paste-as-rich-text') },
            { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
            { type: 'separator' },
            { label: 'Paste Style', accelerator: 'CmdOrCtrl+Alt+V', click: () => sendCommand('paste-properties') },
            { label: 'Paste Style with Corners', accelerator: 'Control+Alt+Command+V', registerAccelerator: false, click: () => sendCommand('paste-properties-with-corners') },
            { type: 'separator' },
            { label: 'Paste Fills', click: () => sendCommand('paste-fills') },
            { label: 'Paste and Replace Fills', click: () => sendCommand('paste-replace-fills') },
            { label: 'Paste Image as Fill', click: () => sendCommand('paste-image-as-fill') },
            { label: 'Paste Borders', click: () => sendCommand('paste-borders') },
            { label: 'Paste and Replace Borders', click: () => sendCommand('paste-replace-borders') },
            { label: 'Paste Shadows', click: () => sendCommand('paste-shadows') },
            { label: 'Paste and Replace Shadows', click: () => sendCommand('paste-replace-shadows') },
            { label: 'Paste Inner Shadows', click: () => sendCommand('paste-inner-shadows') },
            { label: 'Paste and Replace Inner Shadows', click: () => sendCommand('paste-replace-inner-shadows') },
            { label: 'Paste Effects', click: () => sendCommand('paste-effects') },
            { type: 'separator' },
            { label: 'Paste Position', click: () => sendCommand('paste-position') },
            { label: 'Paste Size', click: () => sendCommand('paste-size') },
            { label: 'Paste Layout', click: () => sendCommand('paste-layout') },
            { label: 'Paste Interactions', click: () => sendCommand('paste-interactions') },
          ] },
          { label: 'Duplicate', submenu: [
            { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: () => sendCommand('duplicate') },
            { label: 'Duplicate Behind', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendCommand('duplicate-behind') },
            { label: 'Duplicate Without Interactions', click: () => sendCommand('duplicate-without-interactions') },
          ] },
          // Display ⌫ in the macOS Edit menu without hijacking Backspace from focused inputs or canvas handlers.
          { label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
          { type: 'separator' },
          { id: 'sketch-find-color', label: 'Find and Replace Color…', click: () => sendCommand('sketch-find-color') },
          { id: 'sketch-replace-selected-library', label: 'Replace Library for Selected Items…',
            enabled: sketchLibrarySwap === 'selection', click: () => sendCommand('sketch-replace-selected-library') },
          { id: 'sketch-replace-library', label: 'Replace Library…',
            enabled: sketchLibrarySwap !== 'none', click: () => sendCommand('sketch-replace-library') },
        ] : [
          { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => sendCommand('copy') },
          { label: 'Copy as PNG', accelerator: interfaceMode === 'figma' ? 'CmdOrCtrl+Shift+C' : undefined,
            registerAccelerator: false, click: () => sendCommand('copy-as-png') },
          { label: 'Copy Properties', accelerator: 'CmdOrCtrl+Alt+C', click: () => sendCommand('copy-properties') },
          { label: 'Paste Properties', accelerator: 'CmdOrCtrl+Alt+V', click: () => sendCommand('paste-properties') },
          { label: 'Copy as SVG', click: () => sendCommand('copy-as-svg') },
          { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => sendCommand('paste') },
          { label: 'Paste to Replace', accelerator: figmaMenu ? 'CmdOrCtrl+Shift+Alt+V' : 'CmdOrCtrl+Shift+R', click: () => sendCommand('paste-to-replace') },
          { label: 'Paste Over Selection', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendCommand('paste-over-selection') },
          { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
          { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: () => sendCommand('duplicate') },
          { label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
        ]),
        { type: 'separator' },
        ...(!sketchMenu ? [
          { label: 'Select Matching', accelerator: figmaMenu ? 'CmdOrCtrl+Alt+A' : undefined,
            registerAccelerator: process.platform !== 'darwin', click: () => sendCommand('select-matching') },
          { label: 'Select Inverse', accelerator: 'CmdOrCtrl+Shift+A',
            registerAccelerator: process.platform !== 'darwin', click: () => sendCommand('select-inverse') },
          { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
        ] : []),
        ...(sketchMenu ? [
          { label: 'Select', submenu: [
            { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
            { label: 'Select All Including Locked and Hidden', accelerator: 'Control+Command+A', registerAccelerator: false, click: () => sendCommand('select-all-force') },
            { label: 'Select All Frames and Graphics', accelerator: 'Shift+Command+A', registerAccelerator: false, click: () => sendCommand('select-all-top-level') },
            { label: 'Select Matching Layers', accelerator: 'CmdOrCtrl+Shift+M', registerAccelerator: false, click: () => sendCommand('select-matching') },
            { label: 'Select Next', accelerator: 'Tab', registerAccelerator: false, click: () => sendCommand('sketch-select-next') },
            { label: 'Select Previous', accelerator: 'Shift+Tab', registerAccelerator: false, click: () => sendCommand('sketch-select-previous') },
            { label: 'Select Children', accelerator: 'Return', registerAccelerator: false, click: () => sendCommand('select-children') },
            { label: 'Select Parent', accelerator: 'Escape', registerAccelerator: false, click: () => sendCommand('select-parent') },
            { label: 'Select Containing Component', accelerator: 'Shift+Escape', registerAccelerator: false, click: () => sendCommand('select-containing-symbol') },
            { label: 'Deselect', accelerator: 'Control+Escape', registerAccelerator: false, click: () => sendCommand('sketch-deselect') },
            { label: 'Find Layer', accelerator: 'Alt+Command+F', registerAccelerator: false, click: () => sendCommand('sketch-find-layer') },
          ] },
          { type: 'separator' },
          { label: 'Rename', accelerator: 'CmdOrCtrl+R', click: () => sendCommand('rename') },
        ] : []),
      ] },
      ...(figmaMenu ? [viewMenu] : []),
      ...(sketchMenu ? [{
        label: 'Insert',
        submenu: [
          { label: 'Frame', accelerator: 'F', registerAccelerator: false, click: () => sendCommand('set-tool-frame') },
          { label: 'Section', accelerator: 'S', registerAccelerator: false, click: () => sendCommand('set-tool-section') },
          { label: 'Graphic', click: () => sendCommand('set-tool-graphic') },
          { type: 'separator' },
          { label: 'Rectangle', click: () => sendCommand('set-tool-rectangle') },
          { label: 'Rounded Rectangle', accelerator: 'U', registerAccelerator: false, click: () => sendCommand('insert-rounded-rectangle') },
          { label: 'Ellipse', click: () => sendCommand('set-tool-ellipse') },
          { label: 'Triangle', click: () => sendCommand('insert-triangle') },
          { label: 'Polygon', click: () => sendCommand('set-tool-regular-polygon') },
          { label: 'Star', click: () => sendCommand('set-tool-star') },
          { label: 'Line', click: () => sendCommand('set-tool-line') },
          { label: 'Arrow', click: () => sendCommand('set-tool-arrow') },
          { type: 'separator' },
          { label: 'Pen', click: () => sendCommand('set-tool-pen') },
          { label: 'Pencil', click: () => sendCommand('set-tool-pencil') },
          { label: 'Text', click: () => sendCommand('set-tool-text') },
          { type: 'separator' },
          { label: 'Hotspot', click: () => sendCommand('set-tool-hotspot') },
          { label: 'Slice', click: () => sendCommand('set-tool-slice') },
        ],
      }, {
        // Native Sketch order: Edit, Create Symbol, Transform/Path/Combine,
        // Mask and bitmap/outline conversion, then symbol selection.
        label: 'Layer',
        submenu: [
          { id: 'sketch-edit-source', label: sketchLibraryEdit==='none'?'Edit':'Edit in Library',
            enabled: sketchLibraryEdit!=='unavailable', accelerator: 'CmdOrCtrl+Enter', click: () => sendCommand('edit-selection') },
          { label: 'Size to Fit', accelerator: 'CmdOrCtrl+Shift+F', registerAccelerator: false, click: () => sendCommand('fit-frame-content') },
          { label: 'Size to Fill', click: () => sendCommand('size-to-fill') },
          { label: 'Width', submenu: [
            { label: 'Size to Fit', click: () => sendCommand('fit-frame-width') },
            { label: 'Size to Fill', click: () => sendCommand('size-to-fill-width') },
          ] },
          { label: 'Height', submenu: [
            { label: 'Size to Fit', click: () => sendCommand('fit-frame-height') },
            { label: 'Size to Fill', click: () => sendCommand('size-to-fill-height') },
          ] },
          { label: 'Create Component', accelerator: 'CmdOrCtrl+Y', registerAccelerator: false, click: () => sendCommand('create-component') },
          { label: 'Component', submenu: [
            { id: 'sketch-send-components', label: 'Send to “Components” Page', click: () => sendCommand('sketch-send-components') },
            { label: 'Detach', accelerator: 'CmdOrCtrl+Shift+Y', registerAccelerator: false, click: () => sendCommand('detach-instance') },
            { label: 'Detach All Contents', accelerator: 'CmdOrCtrl+Alt+Shift+Y', registerAccelerator: false, click: () => sendCommand('sketch-detach-all-contents') },
          ] },
          { type: 'separator' },
          { label: 'Shared Style', submenu: [
            { label: 'Create Style', click: () => sendCommand('sketch-style-create') },
            { label: 'Detach from Style', click: () => sendCommand('sketch-style-detach') },
            { label: 'Update Style', click: () => sendCommand('sketch-style-update') },
            { label: 'Reset Overrides', accelerator: 'Control+Alt+S', registerAccelerator: false, click: () => sendCommand('sketch-style-reset') },
            { label: 'Unlink from Library', click: () => sendCommand('sketch-style-unlink') },
            { label: 'Unlink and Update Style', click: () => sendCommand('sketch-style-unlink-update') },
            { type: 'separator' },
            { label: 'Include Corners', type: 'checkbox', checked: !!sketchSharedStyleState?.includeCorners,
              click: item => { if (item) item.checked = !!sketchSharedStyleState?.includeCorners; sendCommand('sketch-style-include-corners') } },
            { label: 'Include Color', type: 'checkbox', checked: sketchSharedStyleState?.includeColor !== false,
              click: item => { if (item) item.checked = sketchSharedStyleState?.includeColor !== false; sendCommand('sketch-style-include-color') } },
            { label: 'Include Alignment', type: 'checkbox', checked: sketchSharedStyleState?.includeAlignment !== false,
              click: item => { if (item) item.checked = sketchSharedStyleState?.includeAlignment !== false; sendCommand('sketch-style-include-alignment') } },
            { type: 'separator' },
            { label: 'Select Layers Using Style', click: () => sendCommand('sketch-style-select-layers') },
            { label: 'Open in Assets View', click: () => sendCommand('sketch-style-open-assets') },
          ] },
          { label: 'Corners', submenu: [
            { label: 'Auto', click: () => sendCommand('sketch-corners-auto') },
            { label: 'Max', click: () => sendCommand('sketch-corners-max') },
            { label: 'Rounded', click: () => sendCommand('sketch-corners-rounded') },
            { label: 'Smooth', click: () => sendCommand('sketch-corners-smooth') },
            { label: 'Angled', click: () => sendCommand('sketch-corners-angled') },
            { label: 'Inside Square', click: () => sendCommand('sketch-corners-inside-square') },
            { label: 'Inside Arc', click: () => sendCommand('sketch-corners-inside-arc') },
            { type: 'separator' },
            { label: 'Reset to Default', click: () => sendCommand('sketch-corners-reset') },
          ] },
          { label: 'Image', submenu: [
            { label: 'Replace…', click: () => sendCommand('sketch-image-replace') },
            { type: 'separator' },
            { label: 'Remove Background from People', click: () => sendCommand('sketch-image-remove-bg-people') },
            { label: 'Remove Background from Object', click: () => sendCommand('sketch-image-remove-bg-object') },
            { type: 'separator' },
            { label: 'Trim Transparency', click: () => sendCommand('sketch-image-trim-transparency') },
            { label: 'Reduce Image Size…', click: () => sendCommand('sketch-image-reduce-size') },
            { label: 'Replace Image with Fill', click: () => sendCommand('sketch-image-replace-with-fill') },
          ] },
          { type: 'separator' },
          { label: 'Transform', submenu: [
            { label: 'Flip Horizontal', click: () => sendCommand('flip-horizontal') },
            { label: 'Flip Vertical', click: () => sendCommand('flip-vertical') },
          ] },
          { label: 'Path', submenu: [
            { label: 'Join', click: () => sendCommand('join-paths') },
            { type: 'separator' },
            { label: 'Close Path', click: () => sendCommand('close-path') },
            { label: 'Scissors', click: () => sendCommand('set-tool-cut') },
            { label: 'Reverse Order', click: () => sendCommand('reverse-order') },
            { type: 'separator' },
            { label: 'Rotate Copies…', click: () => sendCommand('rotate-copies') },
          ] },
          { label: 'Combine', submenu: [
            { label: 'Combine Shapes', click: () => sendCommand('boolean-add') },
            { label: 'Union', click: () => sendCommand('boolean-union') },
            { label: 'Subtract', click: () => sendCommand('boolean-subtract') },
            { label: 'Intersect', click: () => sendCommand('boolean-intersect') },
            { label: 'Exclude', click: () => sendCommand('boolean-exclude') },
            { type: 'separator' },
            { label: 'Flatten', click: () => sendCommand('flatten') },
          ] },
          { type: 'separator' },
          { label: 'Mask', submenu: [
            { label: 'Use as Mask', accelerator: 'Control+Command+M', registerAccelerator: false, click: () => sendCommand('mask-selection') },
            { label: 'Ignore Underlying Mask', click: () => sendCommand('ignore-underlying-mask') },
            { label: 'Mask Mode', submenu: [
              { label: 'Outline Mask', click: () => sendCommand('sketch-mask-outline') },
              { label: 'Alpha Mask', click: () => sendCommand('sketch-mask-alpha') },
            ] },
          ] },
          { label: 'Flatten Selection to Bitmap', click: () => sendCommand('flatten-to-bitmap') },
          { label: 'Convert to Outlines', accelerator: 'CmdOrCtrl+Alt+O', click: () => sendCommand('outline-stroke') },
          { label: 'Convert to Vector', click: () => sendCommand('convert-vector') },
          { label: 'Round to Pixel', accelerator: 'CmdOrCtrl+Shift+P', registerAccelerator: false, click: () => sendCommand('round-to-pixel') },
          { type: 'separator' },
          { label: 'Select Containing Component', click: () => sendCommand('select-containing-symbol') },
        ],
      }, {
        label: 'Text',
        submenu: [
          { label: 'Insert Text', click: () => sendCommand('set-tool-text') },
          { type: 'separator' },
          { label: 'Convert to Outlines', click: () => sendCommand('outline-stroke') },
        ],
      }, {
        label: 'Prototype',
        submenu: [
          { label: 'Preview Prototype…', accelerator: 'CmdOrCtrl+P', registerAccelerator: false, click: () => sendCommand('preview-prototype') },
          { label: 'Interaction', submenu: [
            { label: 'Create Interaction', accelerator: 'I', registerAccelerator: false, click: () => sendCommand('sketch-create-interaction') },
            { label: 'Link to Previous Frame', click: () => sendCommand('sketch-link-back') },
            { id: 'sketch-auto-link-right', label: sketchFrameOrder==='rtl' ? 'Auto Link to Left Frame' : 'Auto Link to Right Frame', click: () => sendCommand('sketch-auto-link-right') },
            { type: 'separator' },
            ...prototypeItems('trigger'),
            { label: interfaceLocale === 'en' ? 'Animation' : '动画', submenu: [
              ...prototypeItems('animation'),
              { label: interfaceLocale === 'en' ? 'Slide' : '滑动', submenu: prototypeItems('slide') },
            ] },
            { label: interfaceLocale === 'en' ? 'Easing' : '缓动', submenu: prototypeItems('easing') },
            ...prototypeItems('navigation'),
          ] },
          { label: interfaceLocale === 'en' ? 'Scrolling' : '滚动', submenu: [
            ...prototypeItems('scroll'),
            { label: interfaceLocale === 'en' ? 'Scroll Viewport' : '滚动视口', submenu: prototypeItems('viewport') },
            ...prototypeItems('fixed'),
          ] },
          { label: interfaceLocale === 'en' ? 'Visibility' : '可见性', submenu: [
            ...prototypeItems('visibility'), { type: 'separator' }, ...prototypeItems('visibilityTrigger'),
          ] },
          { type: 'separator' },
          { label: 'Use Frame as Start Point', click: () => sendCommand('set-prototype-start') },
          { label: 'Convert to Hotspot Layer', click: () => sendCommand('convert-to-hotspot') },
          ...prototypeItems('remove'),
          { label: 'Remove Links', click: () => sendCommand('remove-prototype-links') },
        ],
      }, {
        label: 'Arrange',
        submenu: [
          { label: 'Move Forward', accelerator: 'Alt+Command+Up', registerAccelerator: false, click: () => sendCommand('bring-forward') },
          { label: 'Move to Front', accelerator: 'Control+Alt+Command+Up', registerAccelerator: false, click: () => sendCommand('bring-to-front') },
          { label: 'Move Backward', accelerator: 'Alt+Command+Down', registerAccelerator: false, click: () => sendCommand('send-backward') },
          { label: 'Move to Back', accelerator: 'Control+Alt+Command+Down', registerAccelerator: false, click: () => sendCommand('send-to-back') },
          { label: 'Move to Parent', accelerator: 'CmdOrCtrl+Alt+Shift+Up', registerAccelerator: false, click: () => sendCommand('sketch-move-up') },
          { label: 'Send To', submenu: [
            { id: 'sketch-send-to', label: 'Page or Section…', click: () => sendCommand('sketch-send-to') },
            { id: 'sketch-send-new-page', label: 'New Page…', click: () => sendCommand('sketch-send-new-page') },
          ] },
          { id: 'sketch-move-to-frame', label: 'Move to Frame', click: () => sendCommand('sketch-move-to-frame') },
          { label: 'Move to Canvas', click: () => sendCommand('sketch-move-to-top') },
          { type: 'separator' },
          { label: 'Stack', submenu: [
            { label: 'Add Stack Layout', accelerator: 'CmdOrCtrl+L', registerAccelerator: false, click: () => sendCommand('auto-layout') },
            { label: 'Direction', submenu: [
              { label: 'Horizontal', type: 'checkbox', checked: sketchStackState?.direction === 'horizontal', click: item => { if (item) item.checked = sketchStackState?.direction === 'horizontal'; sendCommand('sketch-stack-horizontal') } },
              { label: 'Vertical', type: 'checkbox', checked: sketchStackState?.direction === 'vertical', click: item => { if (item) item.checked = sketchStackState?.direction === 'vertical'; sendCommand('sketch-stack-vertical') } },
            ] },
            { label: 'Align Main-Axis', submenu: [
              { label: 'Start', type: 'checkbox', checked: sketchStackState?.justify === 'start', click: item => { if (item) item.checked = sketchStackState?.justify === 'start'; sendCommand('sketch-stack-main-start') } },
              { label: 'Center', type: 'checkbox', checked: sketchStackState?.justify === 'center', click: item => { if (item) item.checked = sketchStackState?.justify === 'center'; sendCommand('sketch-stack-main-center') } },
              { label: 'End', type: 'checkbox', checked: sketchStackState?.justify === 'end', click: item => { if (item) item.checked = sketchStackState?.justify === 'end'; sendCommand('sketch-stack-main-end') } },
              { label: 'Space Between', type: 'checkbox', checked: sketchStackState?.justify === 'space-between', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-between'; sendCommand('sketch-stack-main-between') } },
              { label: 'Space Evenly', type: 'checkbox', checked: sketchStackState?.justify === 'space-evenly', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-evenly'; sendCommand('sketch-stack-main-evenly') } },
              { label: 'Space Around', type: 'checkbox', checked: sketchStackState?.justify === 'space-around', click: item => { if (item) item.checked = sketchStackState?.justify === 'space-around'; sendCommand('sketch-stack-main-around') } },
            ] },
            { label: 'Align Cross-Axis', submenu: [
              { label: 'Start', type: 'checkbox', checked: sketchStackState?.align === 'start', click: item => { if (item) item.checked = sketchStackState?.align === 'start'; sendCommand('sketch-stack-cross-start') } },
              { label: 'Center', type: 'checkbox', checked: sketchStackState?.align === 'center', click: item => { if (item) item.checked = sketchStackState?.align === 'center'; sendCommand('sketch-stack-cross-center') } },
              { label: 'End', type: 'checkbox', checked: sketchStackState?.align === 'end', click: item => { if (item) item.checked = sketchStackState?.align === 'end'; sendCommand('sketch-stack-cross-end') } },
              { label: 'Stretch', type: 'checkbox', checked: sketchStackState?.align === 'stretch', click: item => { if (item) item.checked = sketchStackState?.align === 'stretch'; sendCommand('sketch-stack-cross-stretch') } },
            ] },
            { label: 'Wrap', type: 'checkbox', checked: !!sketchStackState?.wrap, click: item => { if (item) item.checked = !!sketchStackState?.wrap; sendCommand('sketch-stack-wrap') } },
            { label: 'Wrap Alignment', submenu: [
              { label: 'Start', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'start', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'start'; sendCommand('sketch-stack-wrap-start') } },
              { label: 'Center', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'center', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'center'; sendCommand('sketch-stack-wrap-center') } },
              { label: 'End', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'end', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'end'; sendCommand('sketch-stack-wrap-end') } },
              { label: 'Space Between', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-between', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-between'; sendCommand('sketch-stack-wrap-between') } },
              { label: 'Space Evenly', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-evenly', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-evenly'; sendCommand('sketch-stack-wrap-evenly') } },
              { label: 'Space Around', type: 'checkbox', checked: sketchStackState?.wrapAlignment === 'space-around', click: item => { if (item) item.checked = sketchStackState?.wrapAlignment === 'space-around'; sendCommand('sketch-stack-wrap-around') } },
            ] },
            { label: 'Include Borders', type: 'checkbox', checked: !!sketchStackState?.includeBorders, click: item => { if (item) item.checked = !!sketchStackState?.includeBorders; sendCommand('sketch-stack-include-borders') } },
            { label: 'Layering', submenu: [
              { label: 'First on top', type: 'checkbox', checked: sketchStackState?.layering === 'first-on-top', click: item => { if (item) item.checked = sketchStackState?.layering === 'first-on-top'; sendCommand('sketch-stack-layering-first') } },
              { label: 'Last on top', type: 'checkbox', checked: sketchStackState?.layering === 'last-on-top', click: item => { if (item) item.checked = sketchStackState?.layering === 'last-on-top'; sendCommand('sketch-stack-layering-last') } },
            ] },
            { label: 'Remove Stack Layout', accelerator: 'CmdOrCtrl+Alt+L', registerAccelerator: false, click: () => sendCommand('remove-auto-layout') },
          ] },
          { label: 'Smart Layout (Legacy)', submenu: [
            { label: 'No Layout', click: () => sendCommand('sketch-smart-none') },
            { type: 'separator' },
            { label: 'Top to Bottom', click: () => sendCommand('sketch-smart-ttb') },
            { label: 'Middle', click: () => sendCommand('sketch-smart-v-center') },
            { label: 'Bottom to Top', click: () => sendCommand('sketch-smart-btt') },
            { type: 'separator' },
            { label: 'Left to Right', click: () => sendCommand('sketch-smart-ltr') },
            { label: 'Center', click: () => sendCommand('sketch-smart-h-center') },
            { label: 'Right to Left', click: () => sendCommand('sketch-smart-rtl') },
            { type: 'separator' },
            { label: 'Choose Smart Layout…', click: () => sendCommand('sketch-choose-smart-layout') },
            { id: 'sketch-toggle-smart-layout-pause', label: 'Pause Smart Layout', type: 'checkbox', checked: sketchSmartLayoutPause === true,
              enabled: sketchSmartLayoutPause !== null, click: item => {
                // The renderer owns document switching, pending edits and the accepted state.
                if (item) item.checked = sketchSmartLayoutPause === true
                if (sketchSmartLayoutPause !== null) sendCommand('sketch-toggle-smart-layout-pause')
              } },
          ] },
          { label: 'Align', submenu: [
            ...sketchAlignments.map(([label, command, accelerator]) => ({
              label, accelerator, click: () => sendCommand(command),
            })),
            { type: 'separator' },
            { label: 'Align in Frame', submenu: sketchAlignments.map(([label, command]) => ({
              label: `${label} in Frame`, click: () => sendCommand(`${command}-in-frame`),
            })) },
          ] },
          { label: 'Distribute', submenu: [
            { label: 'Horizontally', click: () => sendCommand('distribute-horizontal') },
            { label: 'Vertically', click: () => sendCommand('distribute-vertical') },
          ] },
          { label: 'Tidy', click: () => sendCommand('tidy-up') },
          { label: 'Make Grid…', click: () => sendCommand('make-grid') },
          { type: 'separator' },
          { label: 'Hide/Show Layers', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
          { label: 'Lock/Unlock Layers', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
          { label: 'Ignore Stack', accelerator: 'CmdOrCtrl+Shift+I', registerAccelerator: false, click: () => sendCommand('sketch-ignore-stack') },
          { label: 'Container', submenu: [
            { label: 'Frame', click: () => sendCommand('sketch-container-frame') },
            { label: 'Graphic', click: () => sendCommand('sketch-container-graphic') },
            { label: 'Group', click: () => sendCommand('sketch-container-group') },
            { label: 'Section', click: () => sendCommand('sketch-container-section') },
            { type: 'separator' },
            { label: 'Set as Template', click: () => sendCommand('sketch-toggle-template') },
            { label: 'Set as Thumbnail', type: 'checkbox', checked: sketchThumbnailChecked,
              click: item => { if (item) item.checked = sketchThumbnailChecked; sendCommand('sketch-set-thumbnail') } },
          ] },
          { label: 'Fit Layers to Pixel Bounds', type: 'checkbox', checked: sketchView.pixelFitting,
            accelerator: 'Control+Command+X', registerAccelerator: false,
            click: item => { if (item) item.checked = sketchView.pixelFitting; sendCommand('toggle-pixel-snapping') } },
          { type: 'separator' },
          { label: 'Group', accelerator: 'CmdOrCtrl+G', click: () => sendCommand('group') },
          { label: 'Group as Frame', accelerator: 'CmdOrCtrl+F', click: () => sendCommand('frame-selection') },
          { label: 'Group as Graphic', click: () => sendCommand('graphic-selection') },
          { label: 'Group as Section', accelerator: 'Control+S', registerAccelerator: false, click: () => sendCommand('section-selection') },
          { label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendCommand('ungroup') },
        ],
      }] : figmaMenu ? [{
        label: 'Object',
        submenu: [
          { label: 'Frame Selection', accelerator: 'CmdOrCtrl+Alt+G', registerAccelerator: false, click: () => sendCommand('frame-selection') },
          { label: 'Group', accelerator: 'CmdOrCtrl+G', click: () => sendCommand('group') },
          { label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendCommand('ungroup') },
          { type: 'separator' },
          { label: 'Create Component', accelerator: 'CmdOrCtrl+Alt+K', registerAccelerator: false, click: () => sendCommand('create-component') },
          { label: 'Detach Instance', accelerator: 'CmdOrCtrl+Alt+B', registerAccelerator: false, click: () => sendCommand('detach-instance') },
          { label: 'Use as Mask', accelerator: crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', process.platform), registerAccelerator: false, click: () => sendCommand('mask-selection') },
          { type: 'separator' },
          { label: 'Show/Hide Selection', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
          { label: 'Lock/Unlock Selection', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
          { type: 'separator' },
          { label: 'Flip Horizontal', accelerator: 'Shift+H', registerAccelerator: false, click: () => sendCommand('flip-horizontal') },
          { label: 'Flip Vertical', accelerator: 'Shift+V', registerAccelerator: false, click: () => sendCommand('flip-vertical') },
          { label: 'Outline Stroke', accelerator: 'CmdOrCtrl+Shift+O', registerAccelerator: false, click: () => sendCommand('outline-stroke') },
          {
            label: 'Boolean Groups',
            submenu: [
              { label: 'Union Selection', click: () => sendCommand('boolean-union') },
              { label: 'Subtract Selection', click: () => sendCommand('boolean-subtract') },
              { label: 'Intersect Selection', click: () => sendCommand('boolean-intersect') },
              { label: 'Exclude Selection', click: () => sendCommand('boolean-exclude') },
            ],
          },
        ],
      }, {
        label: 'Text',
        submenu: [
          { label: 'Bold', accelerator: 'CmdOrCtrl+B', registerAccelerator: false, click: () => sendCommand('text-bold') },
          { label: 'Italic', accelerator: 'CmdOrCtrl+I', registerAccelerator: false, click: () => sendCommand('text-italic') },
          { label: 'Underline', accelerator: 'CmdOrCtrl+U', registerAccelerator: false, click: () => sendCommand('text-underline') },
          { label: 'Strikethrough', accelerator: 'CmdOrCtrl+Shift+X', registerAccelerator: false, click: () => sendCommand('text-strikethrough') },
          { type: 'separator' },
          { label: 'Text Align Left', click: () => sendCommand('text-align-left') },
          { label: 'Text Align Center', click: () => sendCommand('text-align-center') },
          { label: 'Text Align Right', click: () => sendCommand('text-align-right') },
        ],
      }, {
        label: 'Arrange',
        submenu: [
          { label: 'Bring to Front', accelerator: ']', registerAccelerator: false, click: () => sendCommand('bring-to-front') },
          { label: 'Bring Forward', accelerator: 'CmdOrCtrl+]', registerAccelerator: false, click: () => sendCommand('bring-forward') },
          { label: 'Send Backward', accelerator: 'CmdOrCtrl+[', registerAccelerator: false, click: () => sendCommand('send-backward') },
          { label: 'Send to Back', accelerator: '[', registerAccelerator: false, click: () => sendCommand('send-to-back') },
          { type: 'separator' },
          { label: 'Align Left', accelerator: 'Alt+A', registerAccelerator: false, click: () => sendCommand('align-left') },
          { label: 'Align Horizontal Centers', accelerator: 'Alt+H', registerAccelerator: false, click: () => sendCommand('align-horizontal-center') },
          { label: 'Align Right', accelerator: 'Alt+D', registerAccelerator: false, click: () => sendCommand('align-right') },
          { label: 'Align Top', accelerator: 'Alt+W', registerAccelerator: false, click: () => sendCommand('align-top') },
          { label: 'Align Vertical Centers', accelerator: 'Alt+V', registerAccelerator: false, click: () => sendCommand('align-vertical-center') },
          { label: 'Align Bottom', accelerator: 'Alt+S', registerAccelerator: false, click: () => sendCommand('align-bottom') },
          { type: 'separator' },
          { label: 'Distribute Horizontal Spacing', click: () => sendCommand('distribute-horizontal') },
          { label: 'Distribute Vertical Spacing', click: () => sendCommand('distribute-vertical') },
          { label: 'Tidy Up', click: () => sendCommand('tidy-up') },
        ],
      }, {
        label: 'Vector',
        submenu: [
          { label: 'Flatten', accelerator: 'CmdOrCtrl+E', registerAccelerator: false, click: () => sendCommand('flatten') },
          { label: 'Join Selection', click: () => sendCommand('join-paths') },
          { label: 'Close Path', click: () => sendCommand('close-path') },
          { type: 'separator' },
          { label: 'Outline Stroke', click: () => sendCommand('outline-stroke') },
        ],
      }] : [{
        label: 'Object',
        submenu: [
          { label: 'Group', accelerator: 'CmdOrCtrl+G', click: () => sendCommand('group') },
          { label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendCommand('ungroup') },
        ],
      }]),
      { label: 'Plugins', submenu: [
        { label: 'Open plugin host…', click: () => sendCommand('plugins') },
        ...(localPlugins.length ? [
          { type: 'separator' },
          ...localPlugins.map(plugin => ({
            label: plugin.name,
            preserveLabel: true,
            click: () => launchDeclaredPlugin(plugin.grant),
          })),
        ] : []),
      ] },
      ...(!figmaMenu ? [viewMenu] : []),
      automationBridge.menu,
      ...(process.platform === 'darwin' ? [{
        role: 'windowMenu',
        submenu: [
          { label: 'Minimize', role: 'minimize' },
          { label: 'Zoom', role: 'zoom' },
          { type: 'separator' },
          { label: 'Bring All to Front', role: 'front' },
        ],
      }] : []),
      ...(sketchMenu ? [{
        label: 'Help',
        submenu: [
          { label: 'Run Command…', accelerator: 'CmdOrCtrl+K', click: () => sendCommand('command-search') },
        ],
      }] : figmaMenu ? [{
        label: 'Help',
        submenu: [
          { label: 'Keyboard Shortcuts', accelerator: 'Control+Shift+/', registerAccelerator: false, click: () => sendCommand('shortcut-reference') },
          { label: 'Run Command…', accelerator: 'CmdOrCtrl+K', click: () => sendCommand('command-search') },
        ],
      }] : []),
    ], interfaceLocale)),
  )
  }
  rebuildApplicationMenu()
  await window.loadURL(renderCheck?.url || APP_URL)
  window.webContents.setZoomFactor(1)
  return window
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, argv = []) => {
    if (process.platform !== 'darwin') for (const value of argv) enqueueNativeFile(value)
    const jumpCommand = process.platform === 'win32' ? jumpListCommandFromArgv(argv) : undefined
    if (hostReady) {
      void createWindow().then(() => {
        if (jumpCommand) sendCommand(jumpCommand)
      }).catch(reportWindowError)
    } else if (jumpCommand) {
      pendingCommands.push(jumpCommand)
    }
  })
  app.on('activate', () => { if (hostReady && !quitRequested) void createWindow().catch(reportWindowError) })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || quitRequested) void shutdown() })
  app.on('before-quit', (event) => {
    if (shutdownComplete) return
    event.preventDefault()
    quitRequested = true
    if (window && !window.isDestroyed()) window.close()
    else if (windowOpening) void windowOpening.then(() => window ? window.close() : shutdown())
    else void shutdown()
  })
  app
    .whenReady()
    .then(async () => {
      if (peerWindowId === undefined) {
        const selected = await workspaceRoots.startup({ isolated: !!desktopProfile || !!renderCheck })
        if (!selected) { shutdownComplete = true; app.quit(); return }
        workspaceRoot = selected.storagePath
      } else {
        // The spawning native host supplied this root. Peers cannot change it or
        // persist the main profile's selection, and keep their own Electron profile.
        workspaceRoots.current = { kind: 'peer', rootPath: path.basename(workspaceRoot) === '.futureox-workspace' ? path.dirname(workspaceRoot) : workspaceRoot, storagePath: workspaceRoot }
      }
      const { recoveryDir, catalogDb, workspaceDb } = workspaceRoots.config(workspaceRoots.current)
      workspaceCacheScope = createHash('sha256').update(workspaceDb).digest('hex')
      await mkdir(recoveryDir, { recursive: true, mode: 0o700 })
      let pluginStorageDb
      try { pluginStorageDb = path.join(await realpath(app.getPath('userData')), 'plugin-storage-v1.sqlite3') }
      catch { console.warn('Local plugin storage profile is unavailable') }
      backend = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, pluginStorageDb, sqliteCodec })
      const backendCheck = backend.request('health').then(health => {
        if (health.protocolVersion !== 1 || health.documentCapacity?.memoryBytes !== DOCUMENT_MEMORY_BYTES || health.documentTransferVersion !== 1)
          throw new Error('Backend protocol mismatch')
      }).then(() => null, error => error)
      hostReady = true
      const constrainWindow = () => constrainEditorWindow(window)
      screen.on('display-removed', constrainWindow)
      screen.on('display-metrics-changed', constrainWindow)
      nativeTheme?.on?.('updated', () => {
        if (window && !window.isDestroyed()) window.setBackgroundColor?.(windowBackgroundColor(nativeTheme))
      })
      refreshWindowsJumpList()
      await createWindow()
      if (!quitRequested) void loadDeclaredPlugins().catch(() => console.warn('Local plugin scan skipped'))
      if (process.platform === 'linux' && !quitRequested && !smoke && !renderCheck) {
        void ensureLinuxFdMimeRegistered().catch(() => {})
      }
      reportPendingOverflow()
      const startupError = await backendCheck
      if (startupError)
        await dialog.showMessageBox(window, {
          type: 'error',
          title: desktopText[interfaceLocale].backendUnavailableTitle,
          message:
            desktopText[interfaceLocale].backendUnavailableMessage,
          detail: desktopText[interfaceLocale].backendUnavailableDetail,
        })
      if (smoke) await runSmoke()
    })
    .catch(async (error) => {
      console.error('Desktop startup failed:', error.message)
      pluginCatalogWatcher?.close()
      await backend?.stop()
      await sqliteCodec.close()
      app.exit(1)
    })
}

async function shutdown() {
  if (!shutdownPromise)
    shutdownPromise = (async () => {
      pluginCatalogWatcher?.close()
      petHost?.dispose()
      await automationBridge.close()
      await windowStateWrites
      await windowCleanup
      await closeNativeRender()
      await closeNativePreparation()
      let leaseTimer
      if(backend)try{await Promise.race([backend.request('workspace.leave',{id:localSessionId}),new Promise((_,reject)=>{leaseTimer=setTimeout(()=>reject(new Error('Local lease cleanup timed out')),3000)})])}catch(error){console.warn('Local presence lease will expire:',error.message)}finally{clearTimeout(leaseTimer)}
      if (backend && !(await backend.stop()))
        console.error('Backend termination did not complete within the timeout')
      // Detached peer windows and their own sidecars are not reaped by a
      // direct-child kill. Walk each peer tree on Windows before quitting.
      if (process.platform === 'win32')
        await Promise.all([...localChildren]
          .filter(child => child.exitCode === null && child.signalCode === null && Number.isInteger(child.pid))
          .map(child => killProcessTree(child.pid)))
      await sqliteCodec.close()
      await directoryGrants.clear()
      grants.clear()
      recoveryGrants.clear()
      recoveredSources.clear()
      shutdownComplete = true
      app.quit()
    })()
  return shutdownPromise
}

async function runSmoke() {
  // Owned local smoke mode; no remote debugger, renderer IPC testing hooks or sandbox override.
  const report = await window.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 30000;
    const ready = () => !!document.querySelector('.app-shell[data-desktop-ready="true"]');
    const home = () => !!document.querySelector('.local-home');
    const homeAlerts = () => [...document.querySelectorAll('.local-home [role="alert"], .local-home-error')]
      .map(el => el.textContent?.trim() || '').filter(Boolean);
    const surface = () => document.querySelector('.kernel-presentation[data-presentation-ready="true"][data-presentation-backend="cpu"] canvas.kernel-surface[data-renderer="cpu"]');
    let requestedNewDesign = false;
    while ((!ready() || home() || !surface()) && Date.now() < deadline) {
      if (homeAlerts().length) break;
      if (ready() && home() && !requestedNewDesign) {
        const button = document.querySelector('button[data-testid="home-new-design"]:enabled');
        if (button) {
          requestedNewDesign = true;
          button.click();
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const frame = surface();
    return { url: location.href, bridge: window.coreDesktop?.version,
      node: typeof window.require, process: typeof window.process,
      ready: ready(), home: home(), homeAlerts: homeAlerts(), requestedNewDesign, presentationReady: !!frame,
      text: document.body.innerText.slice(0, 1000), canvas: document.querySelectorAll('canvas').length,
      renderBackend: frame?.dataset.renderer, renderMs: Number(frame?.dataset.renderMs) };
  })()`)
  const preferences = window.webContents.getLastWebPreferences()
  const health = await backend.request('health')
  report.protocolFailures = smokeProtocolFailures
  report.preferences = {
    sandbox: preferences.sandbox,
    contextIsolation: preferences.contextIsolation,
    nodeIntegration: preferences.nodeIntegration,
    webSecurity: preferences.webSecurity,
  }
  report.backendProtocol = health.protocolVersion
  if (
    report.bridge !== 1 ||
    report.node !== 'undefined' ||
    report.process !== 'undefined' ||
    smokeProtocolFailures !== 0 ||
    report.homeAlerts.length !== 0 ||
    !report.ready ||
    report.home ||
    !report.requestedNewDesign ||
    !report.presentationReady ||
    report.canvas < 1 ||
    report.renderBackend !== 'cpu' ||
    !Number.isFinite(report.renderMs) ||
    !preferences.sandbox ||
    !preferences.contextIsolation ||
    preferences.nodeIntegration ||
    !preferences.webSecurity ||
    health.protocolVersion !== 1
  ) {
    console.error(`DESKTOP_SMOKE_FAILED ${JSON.stringify(report)}`)
    throw new Error('Desktop smoke editor readiness or isolation failed')
  }
  const screenshot = path.join(app.getPath('userData'), 'desktop-smoke.png')
  await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
  report.screenshot = screenshot
  console.log(`DESKTOP_SMOKE ${JSON.stringify(report)}`)
  quitRequested = true
  permitClose = true
  window.close()
}
