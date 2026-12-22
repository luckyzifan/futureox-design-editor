import { registerWorkspaceReads } from './workspace-reads.mjs'
import { desktopText, detectSystemLocale, readInterfaceLocale, writeInterfaceLocale } from './native-locale.mjs'
import { RecentDocumentsStore, recentMenuItemLabel } from './recent-documents.mjs'
import { applyEditHistoryMenuLabels, buildViewMenu, editorMenuCommands, indexEditorMenuItems } from './application-menu.mjs'
import { buildApplicationMenuTemplate, linuxCommandMenu } from './app-menu-template.mjs'
import { createDesktopPluginHost } from './ipc-plugin-handlers.mjs'
import { runDesktopSmoke } from './smoke-runner.mjs'
import { configureIsolatedSession } from './isolated-session.mjs'
import { appUserModelId, desktopProductName } from './app-identity.mjs'
import { ensureLinuxFdMimeRegistered } from './linux-mime.mjs'
import { probeUnixDomainSocket } from './unix-domain-socket.mjs'
import { jumpListCommandFromArgv, windowBackgroundColor, windowsJumpListTasks } from './windows-shell.mjs'
import { createDesignAiHost } from './design-ai.mjs'
import { createDesignAgentHost, resolveDesignAgentBinary } from './design-agent-host.mjs'
import { createExternalMcpHost } from './external-mcp-host.mjs'
import { formatDesktopWindowTitle, sanitizeWindowDocumentTitle } from './window-title.mjs'
import { createDesignSkillsHost } from './skills-host.mjs'
import { createDesignMemoryHost } from './memory-host.mjs'
import { createDesignKnowledgeHost } from './knowledge-host.mjs'
import { createRenderDiagnostics, sanitizeRecord, sanitizeBatch, PREFIX } from './render-terminal-diagnostics.mjs'
import { createPetHost } from './pet/host.mjs'
import { diagnosticFileAdapter } from './diagnostic-file.mjs'
import { HOST_ERROR_LOG_DIRECTORY, configureHostErrorLog, hostErrorLogEnabled } from './host-error-log.mjs'
import { forwardNativeEditorShortcut, isMappedFigmaKeyboardLayout } from './keyboard-shortcuts.mjs'
import { registerAutomationBridge } from './automation-bridge.mjs'
import { desktopMcpClientConfig, startDesktopFigmaMcp } from './figma-mcp-host.mjs'
import { SketchSessionHost } from './sketch-session.mjs'
import { closeSourceBitmapSampler, serveSourceBitmap } from './source-bitmap.mjs'
import { createElectronMemoryCleaner } from './memory-cleanup.mjs'
import { LargeDocumentHost } from './large-document.mjs'
import { publishedDocumentJson } from './document-json.mjs'
import { revealWorkspaceLibrary } from './workspace-reveal.mjs'
import { assertIndependentExport } from './independent-export.mjs'
import { isSupportedLaunchFilePath, launchFilesFromArgv, resolveAcceptanceProfile, selectDesktopProfile } from './release-launch.mjs'
import { cleanupLocalWindowProfile, createLocalWindowProfile, resolvePrimaryUserDataProfile, seedLocalWindowProfile, sweepOrphanedLocalWindowProfiles } from './local-window-profile.mjs'
import { createGpuCrashTracker } from './gpu-crash-policy.mjs'
import { DEEP_LINK_SCHEME, deepLinksFromArgv, parseDeepLinkUrl } from './deep-link.mjs'
import { mergePeerWindows, parsePeerLifecycleMessage, requestPeerChildrenQuit, sanitizePeerMergeDocuments, sendPeerLifecycleMessage } from './local-peer-lifecycle.mjs'
import { readDesignClipboard, writeDesignClipboard } from './clipboard.mjs'
import { createLinuxDialogFacade } from './linux-file-dialog.mjs'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess } from 'electron'
import path from 'node:path'
import { constants as fsConstants, existsSync, mkdtempSync, realpathSync, statSync, watch } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { lstat, readFile, writeFile, mkdir, open, realpath } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import {
  APP_URL,
  CSP,
  assertSender,
  documentFromString,
  isAppResource,
  normalizeSafeExternalUrl,
  record,
  resourcePath,
  resultError,
  validHandle,
} from './security.mjs'
import { Sidecar } from './sidecar.mjs'
import { createWorkspaceSqliteCodec, SQLITE_OFFTHREAD_BYTES } from './workspace-sqlite-worker-host.mjs'
import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES, STARTUP_MEMORY, assertDocumentSerialization, windowsDocumentChildEnvironment, useFileBackedSource } from './document-capacity.mjs'
import {
  FD_EXPORT_BYTE_LIMIT,
  exportDialogName,
  normalizeExportChoice,
  publishAssetExportFolder,
  publishAssetsDirectory,
  publishPdfSet,
  publishProductExport,
  validateAssetDirectoryEntries,
  validatePdfSet,
  readAssetExportFolder,
  validateProductExport,
} from './product-export.mjs'
import {
  buildDragExportIcon,
  commitFolderExport,
  folderExportFailure,
  designCopyDefaultName,
  exportFileByteLimit,
  inspectFolderExportTargets,
  normalizeSingleExportChoice,
  publishSingleExportFile,
  sanitizeDefaultExportName,
  stageDragExportFiles,
  startValidatedExportDrag,
  validateExportBytes,
  validateExportFilters,
  validateFolderExportFiles,
} from './export-save.mjs'
import { registerVideoEncode } from './ffmpeg-encode.mjs'
import { registerNativeRender } from './native-render.mjs'
import { registerNativePreparation } from './preparation.mjs'
import { formatForNativePath, pendingFileFormatForNativePath, sketchInspection } from './kernel-admission.mjs'
import { DirectoryGrants } from './directory-grants.mjs'
import { fitWindowState, readWindowState, writeWindowState, writeWindowStateSync, constrainWindowToDisplays } from './window-state.mjs'
import {
  applyMacDockIcon,
  applyWindowProgress,
  cancelHostPrint,
  macWindowOptions,
  runHostPrint,
  syncRepresentedFilename,
} from './window-integration.mjs'
import { handleQuerySessionEnd } from './session-end.mjs'
import { planLegacyUserDataMigration, runLegacyUserDataMigration } from './legacy-user-data.mjs'
import { renderCheckConfig, renderCheckHandler } from './render-check.mjs'
import { WorkspaceRoots, workspaceRootError } from './workspace-roots.mjs'
import { selectGpuWorkingBudgetMiB, maxGpuWorkingBudgetMiB } from './gpu-working-budget.mjs'; import { hostResourceLimits, sampleHostDiskBudget } from './resource-budget.mjs'
import { createPowerHost } from './power-policy.mjs'
import { startDesktopMemoryGovernor, selectMemoryGovernorPolicy } from './memory-policy.mjs'
import { DesktopTransferBudget } from './transfer-budget.mjs'
import { rendererJsFlags, selectRendererMaxOldSpaceMb } from './renderer-memory-policy.mjs'
import {
  applyWindowsShaderCacheFeatures,
  gpuPreferenceSwitches,
  selectGpuColdStartFallbackMs,
  selectGpuColdStartPrograms,
  selectGpuColdStartReference,
  selectGpuPreference,
  selectLinuxNoHardwareGpuFallback,
  selectNativeRenderTimeoutMs,
} from './gpu-preference.mjs'
import { displayCapabilityArguments, displayFrequencyArgument, displayProbeArguments, selectDisplayDither, selectHdrDisplay, selectWindowDisplay, watchWindowDisplayFrequency } from './display-policy.mjs'
import { probeHostDisplay } from './display-probe.mjs'
import { selectTileFrameBudgetMs } from './tile-frame-budget.mjs'
import sketchPrototypeMenu from './sketch-prototype-menu.json' with { type: 'json' }
import { createPrototypeWindow } from './prototype-window.mjs'
import { createAssistantWindow } from './assistant-window.mjs'
let interfaceLocale = detectSystemLocale(app)
const fileDialog = createLinuxDialogFacade({
  dialog,
  BrowserWindow,
  session,
  ipcMain,
  nativeTheme,
  getLocale: () => interfaceLocale,
  getHomeDir: () => { try { return app.getPath('home') } catch { return homedir() } },
})
let explicitInterfaceLocale = false
let localeStateWrites = Promise.resolve()
let interfaceMode = 'figma'
let editHistory = { canUndo: false, canRedo: false, undoLabel: undefined, redoLabel: undefined }
let sketchSmartLayoutPause = null
let sketchLibrarySwap = 'none'
let sketchLibraryEdit = 'none'
let sketchView = { commandBar:'Mod+K', selection:true, highlight:true, guides:true, comments:true, resolved:false, prototyping:false, renameFormat:false,
  grid:false, rulers:false, layout:false, minimap:false, pixelFitting:false, pixelPreview:false }
let sketchThumbnailChecked = false
let sketchStackState = null
let sketchSharedStyleState = null
let sketchFrameOrder='ltr'
let figmaReview = { comments: true, annotations: true }
let figmaKeyboardLayout = 'us-qwerty'
let figmaPropertyLabels = false
let shortcutRecording = false
let shortcutOverrides = {}
let guidesLocked = false
let rebuildApplicationMenu = () => {}
let editorMenuState
let editorMenuItems = []
let installedSketchPathAction = 'none'

function sketchPathActionForMenu(focused) {
  return (focused || process.platform === 'linux') && rendererReady && editorMenuState?.mode === 'sketch' ? editorMenuState.sketchPathAction : 'none'
}

function refreshEditorMenu(focused = window?.isFocused?.() === true) {
  if (interfaceMode === 'sketch' &&
      installedSketchPathAction !== sketchPathActionForMenu(focused) &&
      window && !window.isDestroyed()) {
    rebuildApplicationMenu(focused)
    return
  }
  const enabled = (focused || process.platform === 'linux') && rendererReady && editorMenuState?.mode === interfaceMode
    ? editorMenuState.enabled : undefined
  for (const { item, command } of editorMenuItems) {
    const available = enabled?.[command] === true
    if (item.enabled !== available) item.enabled = available
  }
}

function clearEditorMenuState() {
  editorMenuState = undefined
  shortcutRecording = false
  shortcutOverrides = {}
  refreshEditorMenu(false)
}
const renderDiagnosticsEnabled = !app.isPackaged && ['1','detail'].includes(process.env.CORE_RENDER_DIAGNOSTICS)
const terminalDiagnostics=createRenderDiagnostics({enabled:renderDiagnosticsEnabled,source:'host',session:Math.floor(Math.random()*1e12),sink:record=>console.log(PREFIX+JSON.stringify(record))})
const gpuPreference = selectGpuPreference(process.env.CORE_GPU_PREFERENCE)
const smoke = process.argv.includes('--desktop-smoke')
const linuxNoHardwareGpu = selectLinuxNoHardwareGpuFallback(process.env.CORE_LINUX_GPU_PRECHECK, {
  platform: process.platform,
  gpuPreference,
})
const cpuOnly = process.argv.includes('--core-cpu-only') || smoke || linuxNoHardwareGpu
if (smoke && process.platform === 'darwin') app.setActivationPolicy('accessory')
const hostDiskBudget = sampleHostDiskBudget(); const gpuBudgetMaxMiB = maxGpuWorkingBudgetMiB(STARTUP_MEMORY); const gpuBudgetSetting = process.env.CORE_GPU_WORKING_BUDGET_MIB
const gpuBudgetHost = { platform: process.platform, arch: process.arch, ...STARTUP_MEMORY }
// Validate explicit configuration before IPC registration. Display geometry
// becomes available only after Electron is ready.
let gpuWorkingBudgetMiB = selectGpuWorkingBudgetMiB(gpuBudgetSetting, gpuBudgetHost)
const rendererMaxOldSpaceMb = selectRendererMaxOldSpaceMb(process.env.CORE_RENDERER_MAX_OLD_SPACE_MB,
  { platform: process.platform, ...STARTUP_MEMORY })
// Host-owned renderer working-set ceiling derived from the same trusted
// document allowance the kernel admits against. Invalid host configuration
// fails closed at startup instead of silently disabling the governor.
const desktopMemoryPolicy = selectMemoryGovernorPolicy({
  ...STARTUP_MEMORY, documentMemoryBytes: DOCUMENT_MEMORY_BYTES,
  configured: process.env.CORE_DESKTOP_MEMORY_BUDGET_MIB,
})
const transferBudget = new DesktopTransferBudget(desktopMemoryPolicy.rendererBudgetBytes)
const guiTest = process.argv.includes('--desktop-gui-test')
// Manual/native UI validation uses its own catalog/recovery without running
// the scripted GUI test menu or touching a developer's regular profile.
const isolatedProfile = process.argv.includes('--desktop-isolated-profile')
const renderCheck = renderCheckConfig(process.argv, app.isPackaged)
const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs(process.env.CORE_GPU_COLD_START_FALLBACK_MS, { platform: process.platform })
// Trusted host pin for the tile scheduler's frame time budget (A/B only).
// Without it the budget derives from the window display's refresh rate that
// the host forwards below; renderer storage is never a budget source.
const tileFrameBudgetMs = selectTileFrameBudgetMs(process.env.CORE_TILE_FRAME_BUDGET_MS)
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
// Host-owned V8 heap ceiling. Unset on non-Windows keeps the previous launch
// byte-identical; invalid values fail closed above.
const rendererFlags = rendererJsFlags(rendererMaxOldSpaceMb)
if (rendererFlags.length) app.commandLine.appendSwitch('js-flags', rendererFlags.join(' '))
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
      // V8 bytecode cache for hashed immutable JS, and streaming responses so
      // the 28 MiB WASM kernel compiles while bytes arrive instead of after a
      // full main-process readFile.
      codeCache: true,
      stream: true,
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
const localSessionId=peerWindowId ?? randomUUID()
const primaryUserData = app.getPath('userData')
let sharedProfileRoot = primaryUserData
let workspaceRoot = primaryUserData
let initialWorkspaceId
let peerProfilePath = null
if(peerWindowId!==undefined){
  if(!/^[0-9a-f-]{36}$/.test(peerWindowId)||!process.env.FORMA_LOCAL_WORKSPACE_ROOT||!path.isAbsolute(process.env.FORMA_LOCAL_WORKSPACE_ROOT))throw new Error('Invalid local window launch')
  const created = createLocalWindowProfile(process.env.FORMA_LOCAL_WORKSPACE_ROOT)
  workspaceRoot = created.root
  peerProfilePath = created.profile
  const primaryCandidate = process.env.FORMA_LOCAL_PRIMARY_PROFILE
    ? resolvePrimaryUserDataProfile(process.env.FORMA_LOCAL_PRIMARY_PROFILE)
    : null
  if (primaryCandidate) {
    sharedProfileRoot = primaryCandidate
    seedLocalWindowProfile(sharedProfileRoot, peerProfilePath)
  } else {
    sharedProfileRoot = peerProfilePath
  }
  app.setPath('userData', peerProfilePath); app.setPath('sessionData', peerProfilePath)
  process.once('exit', () => {
    if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
  })
  initialWorkspaceId=process.env.FORMA_LOCAL_DOCUMENT_ID
  if(!/^[0-9a-f-]{36}$/.test(initialWorkspaceId||'')){
    cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
    peerProfilePath = null
    throw new Error('Invalid local document launch')
  }
}
const localChildren=new Set()
let pendingPeerLaunches = 0
const hostErrors = configureHostErrorLog({ enabled: hostErrorLogEnabled(process.env), directory: path.join(app.getPath('userData'), HOST_ERROR_LOG_DIRECTORY) })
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
  } catch {
    hostErrors('legacy-user-data-migration')
  }
}
if (!desktopProfile && peerWindowId === undefined && typeof app.setPath === 'function') {
  app.setPath('userData', app.getPath('userData'))
}
if (process.platform === 'darwin') app.setName('Futureox Design')
const localePreferencePath = () => path.join(app.getPath('userData'), 'interface-locale-v1.json')
const recentDocuments = new RecentDocumentsStore({
  // macOS uses the native role-based Open Recent menu and app.addRecentDocument;
  // the JSON mirror only feeds the Windows/Linux menus, so skip its startup read
  // and per-open fsync on darwin while preserving the in-memory API.
  filePath: process.platform === 'darwin' ? undefined : path.join(app.getPath('userData'), 'recent-documents-v1.json'),
  platform: process.platform,
  getSystemRecent: () => app.getRecentDocuments?.(),
})
const here = path.dirname(fileURLToPath(import.meta.url))
const assets = app.isPackaged ? app.getAppPath() : path.resolve(here, '../dist')
// Host-owned Windows display capability probe (issue #2237). Electron's
// per-display `Display` reports only color space and depth; HDR state, the SDR
// white point, and the ICC profile in use come from the trusted Rust probe. One
// short, bounded run per host process; macOS/Linux skip it entirely and every
// failure stays "unsupported", so display launch adds at most one 1.5s-bounded
// probe and never blocks window creation on a result it could not get.
const displayProbe = cpuOnly ? undefined : probeHostDisplay({
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  platform: process.platform,
})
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
let backendEpoch = 0
const sqliteCodec = createWorkspaceSqliteCodec()
let pendingWorkspaceRoot
async function checkWorkspaceBackend(candidate, signal) {
  const cancelled = () => Object.assign(new Error('Workspace check cancelled'), { code: 'WORKSPACE_PROBE_CANCELLED' })
  if (signal?.aborted) throw cancelled()
  const cancel = () => candidate.fail(cancelled())
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const health = await candidate.request('health')
    if (health.protocolVersion !== 1 || health.documentCapacity?.memoryBytes !== DOCUMENT_MEMORY_BYTES || health.documentTransferVersion !== 1)
      throw new Error('Backend protocol mismatch')
    await candidate.request('workspace.list', {})
    await candidate.request('catalog.list', {})
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
async function stopCandidate(candidate) {
  if (!(await candidate.stop())) throw Object.assign(new Error('Candidate backend did not stop'), { code: 'WORKSPACE_ROOT_BUSY' })
}
const BACKEND_RESPAWN_WINDOW_MS = 60_000
const BACKEND_RESPAWN_LIMIT = 3
const BACKEND_RESPAWN_BACKOFF_MS = [200, 600, 1500]
let backendRespawnPromise = null
let backendRespawnTimestamps = []
let backendRespawnDisabled = false

async function spawnRawSessionBackend({ recoveryDir, catalogDb, workspaceDb }) {
  let pluginStorageDb
  try { pluginStorageDb = path.join(await realpath(sharedProfileRoot), 'plugin-storage-v1.sqlite3') }
  catch {
    try { pluginStorageDb = path.join(await realpath(app.getPath('userData')), 'plugin-storage-v1.sqlite3') }
    catch { hostErrors('plugin-storage-profile') }
  }
  backendEpoch += 1
  const sidecar = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, pluginStorageDb, sqliteCodec, transferBudget, startupTimeoutMs: 150_000 })
  sidecar.on?.('unavailable', () => { backendEpoch += 1 })
  return sidecar
}

async function createSessionBackend(config) {
  backendRespawnTimestamps = []
  backendRespawnDisabled = false
  let current = await spawnRawSessionBackend(config)
  let stopped = false
  const canRespawn = () => !stopped && !quitRequested && !shutdownPromise && !backendRespawnDisabled
  const ensureLive = async () => {
    if (!current.stopped && !current.closed) return current
    if (!canRespawn()) return current
    if (backendRespawnPromise) return backendRespawnPromise
    const now = Date.now()
    backendRespawnTimestamps = backendRespawnTimestamps.filter(ts => now - ts < BACKEND_RESPAWN_WINDOW_MS)
    if (backendRespawnTimestamps.length >= BACKEND_RESPAWN_LIMIT) {
      backendRespawnDisabled = true
      return current
    }
    const attempt = backendRespawnTimestamps.length
    backendRespawnTimestamps.push(now)
    const delayMs = BACKEND_RESPAWN_BACKOFF_MS[Math.min(attempt, BACKEND_RESPAWN_BACKOFF_MS.length - 1)]
    const previous = current
    backendRespawnPromise = (async () => {
      try {
        await previous.stop?.().catch(() => {})
        if (delayMs > 0 && canRespawn()) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, delayMs)
            timer.unref?.()
          })
        }
        if (!canRespawn()) return current
        const next = await spawnRawSessionBackend(config)
        current = next
        return next
      } finally {
        backendRespawnPromise = null
      }
    })()
    return backendRespawnPromise
  }
  return {
    get stopped() { return stopped || !!current.stopped },
    get closed() { return !!current.closed },
    get child() { return current.child },
    on(event, listener) { return current.on?.(event, listener) },
    fail(error) { return current.fail?.(error) },
    async request(method, params) {
      const target = await ensureLive()
      return target.request(method, params)
    },
    async requestFrame(method, id, frame, wireBytes) {
      const target = await ensureLive()
      return target.requestFrame(method, id, frame, wireBytes)
    },
    async cancelLargeDocument() {
      if (current.stopped || current.closed) return { requested: 0, running: false, cancelled: false }
      return current.cancelLargeDocument()
    },
    async stop() {
      stopped = true
      if (backendRespawnPromise) {
        try { await backendRespawnPromise } catch {}
      }
      return current.stop()
    },
  }
}
const workspaceRoots = new WorkspaceRoots({
  profileRoot: app.getPath('userData'), dialog: fileDialog, getWindow: () => window,
  getLocale: () => interfaceLocale,
  canSwitch: () => peerWindowId === undefined && localChildren.size === 0 && pendingPeerLaunches === 0,
  // A workspace switch probes the candidate while the current session stays open.
  probe: async ({ recoveryDir, catalogDb, workspaceDb }, signal) => {
    const candidate = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, sqliteCodec, transferBudget, startupTimeoutMs: signal ? 150_000 : 0 })
    try {
      await checkWorkspaceBackend(candidate, signal)
    } finally {
      await stopCandidate(candidate)
    }
  },
})
const automationBridge = registerAutomationBridge({
  locale: () => interfaceLocale,
  workspace: {
    getRoot: () => workspaceRoots.current,
    verifyRoot: root => workspaceRoots.verify(root),
    status: () => workspaceRoots.status(),
    select: useDefault => workspaceRootTask(() => stageWorkspaceRoot(useDefault)),
    activate: selectionId => workspaceRootTask(() => activateWorkspaceRoot(selectionId)),
  },
  ipcMain, getWindow: () => window, assertSender, dialog: fileDialog, clipboard,
  getLocale: () => interfaceLocale,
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
const sketchSessions = new SketchSessionHost((method, params) => backend.request(method, params), fileDialog, () => window, () => interfaceLocale, () => backendEpoch, filePath => watchExternalSource('sketch', filePath))
const largeDocuments = new LargeDocumentHost((method, params) => backend.request(method, params), fileDialog, () => window, () => backend.cancelLargeDocument(), () => interfaceLocale, () => backendEpoch, filePath => watchExternalSource('large', filePath), transferBudget)
let detachMemoryWindow = () => {}
const memoryCleaner = createElectronMemoryCleaner({
  getWindow: () => window,
  getSession: () => { try { return session?.fromPartition?.('persist:forma-desktop') } catch { return undefined } },
  closeSourceBitmapSampler,
  trimLargeDocuments: () => largeDocuments.clearRememberedScenes(),
  disposeLargeDocuments: () => largeDocuments.dispose(),
  disposeSketchSessions: () => sketchSessions.dispose(),
  notifyRenderer: () => sendCommand('reclaim-memory'),
  powerMonitor, reportError: hostErrors,
})
let dirty = true
let permitClose = false
let closePending = false
let closeFinalizing = false
let closeAcknowledgedState = null
let closeRequestId
let closeTimer
let parentQuitRequestId = null
let pendingParentMergeId = null
let approvedMergeRequestId = null
let mergeAllPending = false
let childrenQuitPending = false
let recoveryId = randomUUID()
let shutdownPromise
let shutdownComplete = false
let quitRequested = false
function processExitReason(reason) { return ['clean-exit','abnormal-exit','killed','crashed','oom','launch-failed','integrity-failure','memory-eviction'].indexOf(reason)+1 }
const gpuCrashTracker = createGpuCrashTracker()
app.on('child-process-gone', (_event, details) => {
  if (details.type !== 'GPU') return
  const status = gpuCrashTracker.record(details.reason, quitRequested || permitClose)
  terminalDiagnostics.record('gpu-exit', { exitCode: details.exitCode, reasonCode: status.reasonCode, quitRequested, permitClose })
  terminalDiagnostics.flush()
  if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:gpu-process-gone', status)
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
const pendingDeepLinks = []
const pendingCommands = []
let rendererReady = false
let pendingOverflow = false
let fontListing
let fontListedAt = 0
let fontScanEpoch = 0
let fontScanChain = Promise.resolve()
const grants = new Map()
const directoryGrants = new DirectoryGrants()
let activeHandle
const recoveryGrants = new Map()
const recoveredSources = new Map()
const exportRevealTargets = new Map()
function rememberExportReveal(targetPath) {
  const token = randomUUID()
  if (exportRevealTargets.size >= 16) {
    const oldest = exportRevealTargets.keys().next().value
    if (oldest) exportRevealTargets.delete(oldest)
  }
  exportRevealTargets.set(token, targetPath)
  return token
}
const fileFilters = () => [{ name: desktopText[interfaceLocale].designFileFilter, extensions: ['fd'] }]
const IMPORT_DESIGN_EXTENSIONS = new Set(['.json', '.svg', '.svgz', '.fig', '.jam', '.deck', '.sketch', '.pdf'])
const IMPORT_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.heic', '.heif'])
const IMPORT_FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.otc', '.woff', '.woff2'])
const RASTER_IMPORT_BYTE_LIMIT = 8 * 1024 * 1024
const IMPORT_FONT_BYTE_LIMIT = hostResourceLimits().maxDocumentFontBytes
const IMPORT_PICKED_FONT_COUNT_LIMIT = hostResourceLimits().maxDocumentFonts
const IMPORT_PICKED_FONT_TOTAL_BYTES = hostResourceLimits().maxDocumentFontTotalBytes
const SVG_IMPORT_BYTE_LIMIT = hostResourceLimits().maxExportFileBytes
const IMPORT_INPUT_MAX_BYTES = 1024 ** 3
const PERMANENT_PENDING_ERROR_CODES = new Set([
  'NOT_FOUND',
  'INVALID_PATH',
  'INVALID_DOCUMENT',
  'DOCUMENT_TOO_LARGE',
  'IMAGE_TOO_LARGE',
  'UNSUPPORTED_FORMAT',
])
const openFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
  { name: desktopText[interfaceLocale].imageFilesFilter, extensions: [...IMPORT_IMAGE_EXTENSIONS].map(ext => ext.slice(1)) },
  { name: desktopText[interfaceLocale].allFilesFilter, extensions: ['*'] },
]
const openDesignFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'pdf', 'json'] },
]
let sketchInspectionEpoch = 0

function grant(filePath, hash, directoryHandle, pendingPath, sourcePath = filePath, access = {}) {
  const handle = randomUUID()
  // Bound retained grants; old renderer capabilities are not accepted forever.
  // The bound must exceed a realistic workspace of open disk documents: open
  // tabs keep their save capability for the whole session. The entries hold
  // only a path/hash, so a wide bound is cheap; the active handle is never
  // evicted.
  if (grants.size >= 256) {
    const unused =
      [...grants.keys()].find((key) => key !== activeHandle && !grants.get(key)?.accepted) ??
      [...grants.keys()].find((key) => key !== activeHandle)
    if (unused) void releaseGrant(unused)
  }
  grants.set(handle, {
    path: filePath, hash, directoryHandle, pendingPath, sourcePath,
    readOnly: Boolean(access.readOnly),
    readonly: !!access.readonly, immutable: !!access.immutable, externalLock: !!access.externalLock,
  })
  if (!access.readOnly) watchGrant(handle)
  return handle
}
const fileWatches = new Map()
async function releaseFileLock(handle) {
  const held = fileWatches.get(handle)
  if (held) {
    clearInterval(held.interval)
    held.watcher?.close()
    fileWatches.delete(handle)
  }
  const target = grants.get(handle)
  if (target?.path && backend) {
    try { await backend.request('file.release', { path: target.path }) } catch { /* sidecar shutdown still drops the lock */ }
  }
}
async function releaseGrant(handle) {
  await releaseFileLock(handle)
  if (activeHandle === handle) activeHandle = undefined
  grants.delete(handle)
}
function publishFileAccess(handle, access) {
  if (!window || window.isDestroyed()) return
  window.webContents.send('design-desktop:file-access', {
    handle,
    sourceKind: 'portable',
    readonly: !!access.readonly,
    immutable: !!access.immutable,
    externalLock: !!access.externalLock,
    changed: !!access.changed,
  })
}
function watchGrant(handle) {
  const target = grants.get(handle)
  if (!target?.path || fileWatches.has(handle)) return
  const state = { interval: undefined, watcher: undefined }
  const publish = async () => {
    const current = grants.get(handle)
    if (!current || quitRequested || !backend) return
    let polled
    try { polled = await backend.request('file.poll', { path: current.path }) }
    catch { return }
    const changed = !!polled.changed && polled.hash !== current.hash
    const accessChanged = !!polled.readonly !== !!current.readonly || !!polled.externalLock !== !!current.externalLock || !!polled.immutable !== !!current.immutable
    current.readonly = !!polled.readonly
    current.externalLock = !!polled.externalLock
    current.immutable = !!polled.immutable
    if (changed && !current.changeNotified) {
      current.changeNotified = true
      publishFileAccess(handle, { ...polled, changed: true })
    } else if (accessChanged) publishFileAccess(handle, { ...polled, changed: false })
  }
  try {
    state.watcher = watch(target.path, { persistent: false }, () => { void publish() })
    state.watcher.on('error', () => {
      try { state.watcher?.close() } catch {}
      state.watcher = undefined
    })
  } catch { /* polling still notices a replaced inode */ }
  state.interval = setInterval(() => { void publish() }, 2000)
  state.interval.unref?.()
  state.watcher?.unref?.()
  fileWatches.set(handle, state)
}
let sourceWatch
function watchExternalSource(kind, filePath) {
  sourceWatch?.close()
  sourceWatch = undefined
  if (!filePath) return
  let last
  try { last = statSync(filePath).mtimeMs } catch { return }
  const notify = () => {
    let mtime
    try { mtime = statSync(filePath).mtimeMs } catch { return }
    if (mtime === last) return
    last = mtime
    if (window && !window.isDestroyed()) window.webContents.send('design-desktop:file-access', { sourceKind: kind, changed: true })
  }
  let watcher
  try {
    watcher = watch(filePath, { persistent: false }, notify)
    watcher.on('error', () => {
      try { watcher?.close() } catch {}
      watcher = undefined
    })
  } catch {}
  const interval = setInterval(notify, 2000)
  interval.unref?.()
  watcher?.unref?.()
  sourceWatch = { close() { clearInterval(interval); watcher?.close() } }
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
async function sourceTarget(handle) {
  const target = validHandle(handle) && grants.get(handle)
  if (!target?.accepted || target.readOnly) throw Object.assign(new Error('No accepted source file'), { code: 'SOURCE_UNAVAILABLE' })
  const location = { path: target.path }
  if (target.directoryHandle) location.directoryId = (await directoryGrants.lookup(target.directoryHandle)).directoryId
  return { target, location }
}
function admitDocumentBytes({ documentJson, documentDeflate }) {
  if (documentDeflate === undefined) {
    const bytes = typeof documentJson === 'string' ? Buffer.byteLength(documentJson, 'utf8') : Infinity
    if (bytes > DOCUMENT_BYTE_LIMIT)
      throw new Error('Document exceeds the available document working-memory allowance')
    if (bytes < SQLITE_OFFTHREAD_BYTES) return documentFromString(documentJson)
    return undefined
  }
  if (documentJson !== undefined || !(documentDeflate instanceof Uint8Array) ||
      !documentDeflate.byteLength || documentDeflate.byteLength > DOCUMENT_BYTE_LIMIT) {
    throw new Error('Invalid compressed document')
  }
  return undefined
}
function requireFd(filePath) {
  if (formatForNativePath(filePath) !== 'fd') {
    throw new Error('Choose a .fd file')
  }
  return filePath
}
const NATIVE_PENDING_IMPORT_EXTENSIONS = new Set(['.sketch', '.fig'])
function isNativeOpenablePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length > 32 * 1024 || filePath.includes('\0') || !path.isAbsolute(filePath)) return false
  const ext = path.extname(filePath).toLowerCase()
  return ext === '.fd' || NATIVE_PENDING_IMPORT_EXTENSIONS.has(ext)
}
const windowlessOpenFilters = () => [
  { name: desktopText[interfaceLocale].designFileFilter, extensions: ['fd', 'sketch', 'fig'] },
]
function noteRecent(filePath) {
  if (!isSupportedLaunchFilePath(filePath, process.platform)) return
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try { app.addRecentDocument(filePath) } catch { hostErrors('recent-documents-add') }
  }
  recentDocuments.add(filePath)
  if (hostReady && process.platform !== 'darwin') rebuildApplicationMenu()
}
function clearRecentDocuments() {
  try { app.clearRecentDocuments?.() } catch { hostErrors('recent-documents-clear') }
  recentDocuments.clear()
  if (hostReady) rebuildApplicationMenu()
}
function enqueueNativeFile(filePath) {
  let admitted = isSupportedLaunchFilePath(filePath, process.platform)
  if (!admitted) {
    try {
      const format = pendingFileFormatForNativePath(filePath)
      admitted = format === 'fd' || IMPORT_DESIGN_EXTENSIONS.has(`.${format}`)
    } catch {
      admitted = false
    }
  }
  if (!admitted) return false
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
function flushPendingDeepLinks() {
  if (!pendingDeepLinks.length || !window || window.isDestroyed() || !rendererReady || closePending || quitRequested || shutdownComplete) return
  for (const link of pendingDeepLinks.splice(0)) {
    window.webContents.send('design-desktop:deep-link', link)
  }
}
function enqueueDeepLink(rawUrl) {
  const link = typeof rawUrl === 'string' ? parseDeepLinkUrl(rawUrl) : rawUrl
  if (!link) return false
  if (pendingDeepLinks.some(item => item.documentId === link.documentId && item.pageId === link.pageId && item.nodeId === link.nodeId)) return true
  if (pendingDeepLinks.length >= 16) return false
  pendingDeepLinks.push(link)
  if (hostReady && !quitRequested && !shutdownComplete) {
    if (window && !window.isDestroyed() && rendererReady) {
      if (window.isMinimized()) window.restore()
      window.focus()
      flushPendingDeepLinks()
    } else {
      void createWindow().then(() => flushPendingDeepLinks()).catch(reportWindowError)
    }
  }
  return true
}
for (const link of deepLinksFromArgv(process.argv)) enqueueDeepLink(link)
const initialJumpCommand = process.platform === 'win32' ? jumpListCommandFromArgv(process.argv) : undefined
if (initialJumpCommand) pendingCommands.push(initialJumpCommand)
function refreshWindowsJumpList() {
  if (process.platform !== 'win32' || smoke || renderCheck || guiTest) return
  try {
    app.setUserTasks?.(windowsJumpListTasks({ execPath: process.execPath, locale: interfaceLocale }))
  } catch {
    hostErrors('windows-jump-list')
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
app.on('open-url', (event, rawUrl) => { event.preventDefault(); enqueueDeepLink(rawUrl) })
function reportWindowError() { hostErrors('window-open') }
const desktopWindowLayout = () => interfaceMode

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
    .catch(() => { hostErrors('window-state-save') })
  return windowStateWrites
}
// Per-resource asynchronous lanes replace the old single global mutex. Operations
// that share a resource (native file dialogs/grants, workspace writes, background
// recovery snapshots, workspace-root transitions, Sketch sessions) serialize on
// their own lane; unrelated lanes run concurrently, so a background recovery
// snapshot no longer reports false BUSY for an unrelated save or workspace read.
// Each lane is bounded: pathological pile-up fails closed with BUSY.
const operationLanes = new Map()
const LANE_QUEUE_LIMIT = 32
function laneQueue(lane, action) {
  // A root transition shares every workspace resource. A recovery picker owns
  // both its native dialog and the recovery handles it may publish.
  if (operationLanes.has('workspace-root') ||
      (lane === 'workspace-root' && operationLanes.size) ||
      (lane === 'recovery-dialog' && (operationLanes.has('file') || operationLanes.has('recovery'))) ||
      ((lane === 'file' || lane === 'recovery') && operationLanes.has('recovery-dialog'))) {
    return Promise.resolve(resultError({ code: 'BUSY' }, interfaceLocale))
  }
  let state = operationLanes.get(lane)
  if (!state) { state = { tail: Promise.resolve(), depth: 0 }; operationLanes.set(lane, state) }
  if (state.depth >= LANE_QUEUE_LIMIT) return Promise.resolve(resultError({ code: 'BUSY' }, interfaceLocale))
  state.depth++
  const run = state.tail.then(() => action())
  const settled = run.then(() => {}, () => {})
  state.tail = settled
  void settled.then(() => {
    state.depth--
    if (state.depth === 0 && operationLanes.get(lane) === state) operationLanes.delete(lane)
  })
  return run
}
async function exclusive(action, lane = 'file') {
  try {
    return await laneQueue(lane, action)
  } catch (error) {
    return resultError(error, interfaceLocale)
  }
}
function register(name, action, exclusiveOperation = true) {
  ipcMain.handle(`design-desktop:${name}`, async (event, value) => {
    assertSender(event, window)
    if (exclusiveOperation === false) {
      try { return await action(value) } catch (error) { return resultError(error, interfaceLocale) }
    }
    const lane = exclusiveOperation === true ? 'file' : exclusiveOperation
    return exclusive(() => {
      assertSender(event, window)
      return action(value)
    }, lane)
  })
}
function registerMethods(prefix, target, specs, exclusiveOperation = false) {
  for (const spec of specs) {
    const [suffix, method, noArg] = Array.isArray(spec) ? spec : [spec, spec, false]
    register(`${prefix}-${suffix}`, noArg ? () => target[method]() : value => target[method](value), exclusiveOperation)
  }
}
// Renderer may choose presentation only. register retains current-window sender validation.
const designAi = createDesignAiHost()
registerMethods('design-ai', designAi, [['status', 'status', true], 'configure', 'run', 'cancel'])
const designAgentBin = resolveDesignAgentBinary({
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
})
const designAgent = createDesignAgentHost({
  bin: designAgentBin,
  storePath: () => path.join(app.getPath('userData'), 'design-agent-providers.json'),
})
registerMethods('design-agent', designAgent, [
  ['status', 'status', true], 'turn', 'upsert', 'activate', 'remove', 'cancel',
  ['presets', 'presets', true], 'probe', 'models',
  ['config-get', 'getConfig', true], ['config-set', 'setConfig'],
  ['privacy-test', 'testPrivacy'], ['usage', 'usage', true], ['usage-reset', 'resetUsage', true],
])
register('design-agent-stream-abort', value => {
  const params = value === undefined ? {} : record(value, ['streamId'])
  return designAgent.abortStream(typeof params.streamId === 'string' ? params.streamId : '')
}, false)
ipcMain.handle('design-desktop:design-agent-stream', async (event, value) => {
  assertSender(event, window)
  try {
    const params = record(value, [
      'streamId', 'sessionId', 'providerId', 'model', 'system',
      'messages', 'tools', 'temperature', 'maxTokens', 'thinking',
    ])
    const streamId = typeof params.streamId === 'string' && params.streamId.length > 0 && params.streamId.length <= 128
      ? params.streamId
      : randomUUID()
    const sender = event.sender
    return await designAgent.stream({ ...params, streamId }, ev => {
      if (!sender.isDestroyed()) sender.send('design-desktop:design-agent-stream-event', { streamId, event: ev })
    })
  } catch (error) {
    return resultError(error, interfaceLocale)
  }
})
const externalMcp = createExternalMcpHost({
  storePath: () => path.join(app.getPath('userData'), 'mcp.json'),
  allowExplicitLoopback: true,
})
registerMethods('external-mcp', externalMcp, [
  ['list', 'list', true], 'upsert', ['import-json', 'importJson'], 'remove',
  ['set-trust', 'setTrust'], 'connect', 'disconnect', 'call',
])
const designSkills = createDesignSkillsHost({
  skillsDir: () => path.join(app.getPath('userData'), 'design-skills'),
  locale: () => interfaceLocale,
})
registerMethods('design-skills', designSkills, [['list', 'list', true], 'load', 'save', 'remove', 'toggle'])
const designMemory = createDesignMemoryHost({
  storePath: () => path.join(app.getPath('userData'), 'design-memory.json'),
})
registerMethods('design-memory', designMemory, [
  ['list', 'list', true], ['set-enabled', 'setEnabled'], 'add', 'update', 'remove',
  ['clear', 'clear', true], 'search',
])
const designKnowledge = createDesignKnowledgeHost({
  storePath: () => path.join(app.getPath('userData'), 'design-knowledge.json'),
})
registerMethods('design-knowledge', designKnowledge, [['list', 'list', true], 'add', 'update', 'remove', 'search'])
let activeDocumentTitle = ''
function applyInterfaceLocale(locale) {
  interfaceLocale = locale
  if (window && !window.isDestroyed?.()) {
    const base = locale === 'en' ? 'Futureox Design · Design Studio' : 'Futureox Design · 设计工作室'
    window.setTitle?.(typeof activeDocumentTitle === 'string' && activeDocumentTitle ? `${activeDocumentTitle} — ${base}` : base)
  }
  refreshWindowsJumpList()
  rebuildApplicationMenu()
}
register('set-window-title', value => {
  activeDocumentTitle = sanitizeWindowDocumentTitle(value)
  if (window && !window.isDestroyed?.()) window.setTitle?.(formatDesktopWindowTitle(interfaceLocale, activeDocumentTitle))
  return { status: 'ok' }
}, false)
register('set-interface-locale', async value => {
  if (value !== 'en' && value !== 'zh-CN') throw new TypeError('Unsupported interface locale')
  explicitInterfaceLocale = true
  applyInterfaceLocale(value)
  const persist = localeStateWrites
    .then(async () => {
      await writeFile(path.join(sharedProfileRoot, 'interface-locale.txt'), value, 'utf8').catch(() => { hostErrors('interface-locale-save') })
      await writeInterfaceLocale(localePreferencePath(), value).catch(() => { hostErrors('interface-locale-save') })
    })
    .catch(() => { hostErrors('interface-locale-save') }) // The in-memory locale still applies to this session.
  localeStateWrites = persist
  await persist
  return { status: 'ok' }
}, false)
const prototypeWindow = createPrototypeWindow({
  session, BrowserWindow, ipcMain, shell, nativeTheme, getWindow: () => window, isSketch: () => interfaceMode === 'sketch',
  root: rendererRoot, preload: path.join(here, 'prototype-preload.cjs'), mime: MIME,
})
const assistantWindow = createAssistantWindow({
  session, BrowserWindow, ipcMain, getWindow: () => window, root: rendererRoot,
  preload: path.join(here, 'assistant-preload.cjs'), mime: MIME,
})
register('assistant-open', value => assistantWindow.open(value), false)
register('assistant-update', value => assistantWindow.update(value), false)
register('assistant-close', () => assistantWindow.close(), false)
register('prototype-open', prototypeWindow.open, false)
register('prototype-update', prototypeWindow.update, false)
register('prototype-close', value => {
  if (typeof value !== 'string') throw new TypeError('Missing prototype owner')
  return prototypeWindow.close(value)
}, false)
register('open-external-link', async (value) => {
  const r = record(value, ['url'])
  const url = normalizeSafeExternalUrl(r.url)
  if (!url) throw Object.assign(new Error('Unsupported external URL'), { code: 'INVALID_EXTERNAL_URL' })
  await shell.openExternal(url)
  return { status: 'ok', url }
}, false)
register('set-edit-history', value => {
  if (!value || typeof value.canUndo !== 'boolean' || typeof value.canRedo !== 'boolean' ||
      (value.undoLabel !== undefined && (typeof value.undoLabel !== 'string' || value.undoLabel.length > 200)) ||
      (value.redoLabel !== undefined && (typeof value.redoLabel !== 'string' || value.redoLabel.length > 200)))
    throw new TypeError('Unsupported edit history state')
  const next = { canUndo: value.canUndo, canRedo: value.canRedo,
    undoLabel: value.undoLabel || undefined, redoLabel: value.redoLabel || undefined }
  if (next.canUndo === editHistory.canUndo && next.canRedo === editHistory.canRedo &&
      next.undoLabel === editHistory.undoLabel && next.redoLabel === editHistory.redoLabel) return { status: 'ok' }
  editHistory = next
  if (hostReady) {
    if (applyEditHistoryMenuLabels(editorMenuItems, interfaceLocale, editHistory)) refreshEditorMenu()
    else rebuildApplicationMenu()
  }
  return { status: 'ok' }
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
// The custom menu can request display metadata, never a host action by id.
register('linux-menu-model', value => {
  if (value !== undefined || process.platform !== 'linux') throw new Error('Invalid menu request')
  const groups = linuxCommandMenu({
    interfaceMode, interfaceLocale, figmaKeyboardLayout, sketchView, figmaPropertyLabels,
    figmaReview, guidesLocked, editHistory, sketchLibrarySwap, sketchPrototypeMenu,
    sketchLibraryEdit, sketchFrameOrder, sketchSmartLayoutPause,
    sketchPathAction: sketchPathActionForMenu(true), sketchThumbnailChecked, sketchStackState,
    sketchSharedStyleState, enabled: editorMenuState?.mode === interfaceMode ? editorMenuState.enabled : undefined,
  })
  return { status: 'ok', mode: interfaceMode, locale: interfaceLocale, groups }
}, false)
// Recent files, plugin grants and window roles remain in an OS-owned popup.
// Only the native menu itself can dispatch one of these actions.
register('linux-menu-popup', value => {
  if (process.platform !== 'linux' || !Number.isSafeInteger(value) || value < 0 || !window?.isFocused())
    throw new Error('Invalid menu request')
  const submenu = Menu.getApplicationMenu()?.items[value]?.submenu
  if (!submenu) throw new Error('Menu unavailable')
  submenu.popup({ window })
  return { status: 'ok' }
}, false)
register('set-editor-menu-state', value => {
  const state = record(value, ['mode', 'enabled', 'sketchPathAction'])
  const enabled = record(state.enabled, editorMenuCommands)
  const sketchPathAction = state.sketchPathAction ?? 'none'
  if ((state.mode !== 'figma' && state.mode !== 'sketch') ||
      !['none', 'close', 'open'].includes(sketchPathAction) || (state.mode !== 'sketch' && sketchPathAction !== 'none') ||
      !editorMenuCommands.every(command => Object.hasOwn(enabled, command) && typeof enabled[command] === 'boolean'))
    throw new TypeError('Invalid editor menu state')
  editorMenuState = { mode: state.mode, enabled, sketchPathAction }
  refreshEditorMenu()
  return { status: 'ok' }
}, false)
register('set-sketch-view-options', value => {
  const requiredBooleans = ['selection', 'highlight', 'guides', 'comments', 'resolved']
  const optionalBooleans = ['prototyping', 'renameFormat', 'grid', 'rulers', 'layout', 'minimap', 'pixelPreview']
  if (!value || typeof value.commandBar !== 'string' ||
      !/^Mod[+](?:Ctrl[+])?(?:Alt[+])?(?:Shift[+])?[A-Z]$/.test(value.commandBar) ||
      !requiredBooleans.every(key => typeof value[key] === 'boolean') ||
      !optionalBooleans.every(key => value[key] === undefined || typeof value[key] === 'boolean'))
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
  const prototyping = value.prototyping ?? sketchView.prototyping
  const nextPixelFitting = value.pixelFitting === undefined ? sketchView.pixelFitting : value.pixelFitting
  const nextThumbnail = value.thumbnail === undefined ? sketchThumbnailChecked : value.thumbnail
  const nextStack = value.stack === undefined ? sketchStackState : value.stack
  const nextSharedStyle = value.sharedStyle === undefined ? sketchSharedStyleState : value.sharedStyle
  const nextView = {
    renameFormat: value.renameFormat ?? sketchView.renameFormat,
    commandBar: value.commandBar,
    selection: value.selection,
    highlight: value.highlight,
    guides: value.guides,
    comments: value.comments,
    resolved: value.resolved,
    prototyping,
    grid: value.grid ?? sketchView.grid,
    rulers: value.rulers ?? sketchView.rulers,
    layout: value.layout ?? sketchView.layout,
    minimap: value.minimap ?? sketchView.minimap,
    pixelFitting: nextPixelFitting, pixelPreview: value.pixelPreview ?? sketchView.pixelPreview,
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
    if (interfaceMode === 'sketch' || value.pixelPreview !== undefined) rebuildApplicationMenu()
  }
  return { status:'ok' }
}, false)
register('set-pixel-preview', value => {
  if (typeof value !== 'boolean') throw new TypeError('Unsupported pixel preview state')
  if (value !== sketchView.pixelPreview) { sketchView = { ...sketchView, pixelPreview: value }; rebuildApplicationMenu() }
  return { status: 'ok' }
}, false)
register('set-sketch-smart-layout-pause', value => {
  if (value !== null && typeof value !== 'boolean') throw new TypeError('Invalid Smart Layout pause state')
  if (value !== sketchSmartLayoutPause) {
    sketchSmartLayoutPause = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-review-visibility', value => {
  if (!value || Object.keys(value).length !== 2 ||
      typeof value.comments !== 'boolean' || typeof value.annotations !== 'boolean')
    throw new TypeError('Unsupported Figma review visibility')
  if (figmaReview.comments !== value.comments || figmaReview.annotations !== value.annotations) {
    figmaReview = { comments: value.comments, annotations: value.annotations }
    if (interfaceMode === 'figma') rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-keyboard-layout', value => {
  if (!isMappedFigmaKeyboardLayout(value)) throw new TypeError('Unsupported Figma keyboard layout')
  if (value !== figmaKeyboardLayout) {
    figmaKeyboardLayout = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-property-labels', value => {
  if (typeof value !== 'boolean') throw new TypeError('Unsupported Figma property label state')
  if (value !== figmaPropertyLabels) {
    figmaPropertyLabels = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-guides-locked', value => {
  if (typeof value !== 'boolean') throw new TypeError('Invalid guides lock state')
  if (value !== guidesLocked) {
    guidesLocked = value
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-shortcut-recording', value => {
  if (typeof value !== 'boolean') throw new TypeError('Unsupported shortcut recording state')
  shortcutRecording = value
  return { status: 'ok' }
}, false)
register('set-shortcut-overrides', value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Unsupported shortcut overrides')
  const entries = Object.entries(value)
  if (entries.length > 128) throw new RangeError('Too many shortcut overrides')
  const next = {}
  for (const [command, combo] of entries) {
    if (!/^[a-z][a-z0-9-]{1,64}$/.test(command) || typeof combo !== 'string' || combo.length === 0 || combo.length > 64) {
      throw new TypeError('Invalid shortcut override entry')
    }
    next[command] = combo
  }
  shortcutOverrides = next
  return { status: 'ok' }
}, false)
register('set-progress-bar', value => {
  const progress = applyWindowProgress(window, value)
  return { status: 'ok', progress }
}, false)
register('clear-represented-file', value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  syncRepresentedFilename(window, '', process.platform)
  return { status: 'ok' }
}, false)
register('print-document', async value => runHostPrint({
  BrowserWindow,
  dialog: fileDialog,
  parentWindow: window,
  session: session.fromPartition('persist:forma-desktop'),
  text: desktopText[interfaceLocale],
  value,
  writeFile,
}))
register('print-cancel', requestId => cancelHostPrint(requestId), false)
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
// Renderer appearance is presentation-only. The host validates it and owns
// `nativeTheme.themeSource`; no renderer value can select another theme API.
const appearanceState = () => ({
  shouldUseDarkColors: nativeTheme?.shouldUseDarkColors === true,
  themeSource: nativeTheme?.themeSource === 'light' || nativeTheme?.themeSource === 'dark' ? nativeTheme.themeSource : 'system',
})
const broadcastAppearance = () => {
  const payload = appearanceState()
  const targets = typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : (window ? [window] : [])
  for (const target of targets) {
    if (target && !target.isDestroyed()) {
      target.setBackgroundColor?.(windowBackgroundColor(nativeTheme))
      target.webContents?.send?.('design-desktop:appearance-updated', payload)
    }
  }
  return payload
}
register('appearance-get', () => ({ status: 'ok', ...appearanceState() }), false)
register('appearance-set', value => {
  if (value !== 'light' && value !== 'dark' && value !== 'system')
    return resultError({ code: 'INVALID' }, interfaceLocale)
  nativeTheme.themeSource = value
  const payload = broadcastAppearance()
  rebuildApplicationMenu()
  return { status: 'ok', ...payload }
}, false)
// Host-owned AC/battery state for render budgets. Only powerMonitor (trusted
// main process) feeds it; the switch and the state never come from renderers.
// Electron exposes powerMonitor only after `ready`, so the host is created on
// the first renderer handshake instead of at module evaluation.
let powerHost
let latestGpuBudgetDisplay = {}
function refreshGpuWorkingBudget(powerSnapshot = powerHost?.snapshot()) {
  gpuWorkingBudgetMiB = selectGpuWorkingBudgetMiB(gpuBudgetSetting, {
    ...gpuBudgetHost,
    ...latestGpuBudgetDisplay,
    powerSnapshot,
  })
}
function getPowerHost() {
  powerHost ??= createPowerHost({
    powerMonitor,
    policy: process.env.CORE_POWER_POLICY,
    send: value => {
      refreshGpuWorkingBudget(value)
      if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:power-state', value)
    },
  })
  return powerHost
}
register('power-state', () => getPowerHost().snapshot(), false)
const pluginHost = createDesktopPluginHost({
  app,
  BrowserWindow,
  dialog: fileDialog,
  ipcMain,
  session,
  here,
  register,
  sqliteCodec,
  getBackend: () => backend,
  getWindow: () => window,
  getProfileRoot: () => sharedProfileRoot,
  getInterfaceLocale: () => interfaceLocale,
  getInterfaceMode: () => interfaceMode, shell,
  getTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
  isRendererReady: () => rendererReady,
  isClosingOrQuitting: () => closePending || quitRequested || shutdownComplete,
  isQuitRequested: () => quitRequested,
  rebuildApplicationMenu: () => rebuildApplicationMenu(),
  sendCommand,
})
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
    const selected = await fileDialog.showOpenDialog({
      title: desktopText[interfaceLocale].openDesign,
      properties: ['openFile'],
      filters: openDesignFileFilters(),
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
    else hostErrors('command-queue')
    if ((!window || window.isDestroyed()) && hostReady) void createWindow().catch(reportWindowError)
    return
  }
  const target = window
  const deliver = () => {
    if (closePending || quitRequested || shutdownComplete || target.isDestroyed() || target !== window) return
    target.webContents.send('design-desktop:command', command)
  }
  if (command === 'place-image' && typeof target.webContents.executeJavaScript === 'function') {
    // A native menu item selects outside the renderer's user-activation scope.
    // Chromium refuses a file input click() without transient activation
    // ("File chooser dialog can only be shown with a user activation"), so
    // prime the frame for this command before the renderer's place-image flow
    // asks its hidden input to open the picker (#3239).
    try {
      void target.webContents.executeJavaScript('1', true).then(deliver, deliver)
      return
    } catch {}
  }
  deliver()
}
const diagnosticFiles = diagnosticFileAdapter(path.join(app.getPath('userData'), 'diagnostics'))
let diagnosticWritePending = false
register('diagnostics-read', async () => ({ok:true, data:await diagnosticFiles.read()}), false)
register('diagnostics-write', async value => {
  if (diagnosticWritePending) return {ok:false, error:{code:'BUSY'}}
  diagnosticWritePending = true
  try { await diagnosticFiles.write(value); return {ok:true} } finally { diagnosticWritePending = false }
}, false)
let windowRefresh
register('renderer-ready', (locale) => {
  if (locale !== undefined && locale !== 'en' && locale !== 'zh-CN') throw new TypeError('Unsupported interface locale')
  rendererReady = true
  // Match the visible editor even on a new profile with no saved preference.
  if (locale !== undefined && interfaceLocale !== locale) applyInterfaceLocale(locale)
  else refreshEditorMenu()
  const flushed = pendingCommands.splice(0)
  for (const command of flushed) sendCommand(command)
  windowRefresh?.publish()
  if (pendingFiles.length > 0 && !flushed.includes('openPending')) {
    let headFormat
    try { headFormat = pendingFileFormatForNativePath(pendingFiles[0]) } catch { headFormat = undefined }
    if (headFormat && headFormat !== 'fd') sendCommand('openPending')
  }
  pluginHost.flushPluginLaunch()
  flushPendingDeepLinks()
  // The renderer pulls the power snapshot through 'power-state' on start and
  // receives later transitions as pushes; no initial push changes send order.
  return pendingFiles.length ? { status: 'ok', hasPendingOpen: true } : { status: 'ok' }
}, false)

// Native design-render (Metal/wgpu) serve-mode bridge: opt-in renderer path
// for real GPU frames and the E6 four-bucket memory ledger. The renderer's
// default WASM worker path is unaffected.
const closeNativeRender = registerNativeRender(ipcMain, {
  transferBudget,
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  cpuOnly,
  timeoutMs: nativeRenderTimeoutMs,
  gpuPreference,
  get gpuWorkingBudgetMiB() { return gpuWorkingBudgetMiB },
  pipelineCacheDir: path.join(app.getPath('userData'), 'gpu-pipeline-cache'),
  assertSender: (event) => assertSender(event, window),
})
const closeNativePreparation = registerNativePreparation(ipcMain, {
  transferBudget,
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  assertSender: event => assertSender(event, window),
  resolveSourceSnapshot: (token, senderId) => largeDocuments.resolveCanvasSnapshot(token, senderId),
  sourceBitmaps: senderId=>largeDocuments.bitmapGrant(senderId,workspaceRoots.config(workspaceRoots.current).recoveryDir),
  utilityProcess,
  isPackaged: app.isPackaged,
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
// These identities mirror the Rust trust boundary exactly: document ids are
// UUIDs, mutation ids are short ASCII tokens, and font ids are 64 hex chars.
// A wider IPC contract only defers the rejection to an opaque backend error.
const WORKSPACE_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const MUTATION_ID = /^[A-Za-z0-9_-]{1,128}$/
const FONT_ID = /^[0-9a-fA-F]{64}$/
function workspaceIdentity(value) {
  if (typeof value !== 'string' || !WORKSPACE_ID.test(value)) throw new Error('Invalid workspace identity')
  return value
}
function mutationIdentity(value) {
  if (typeof value !== 'string' || !MUTATION_ID.test(value)) throw new Error('Invalid mutation identity')
  return value
}
function fontIdentity(value) {
  if (typeof value !== 'string' || !FONT_ID.test(value)) throw new Error('Invalid font identity')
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
  try { return await action(value) } catch (error) { return workspaceRootError(error, interfaceLocale) }
}
register('workspace-root-status', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return workspaceRoots.status()
}), false)
function workspaceRootTask(action) {
  if (closePending || quitRequested || pendingWorkspaceRoot || operationLanes.size)
    throw Object.assign(new Error('Workspace root is busy'), { code: 'BUSY' })
  return laneQueue('workspace-root', action)
}
function stageWorkspaceRoot(useDefault = false) {
  if (closePending || quitRequested || pendingWorkspaceRoot) throw Object.assign(new Error('Closing'), { code: 'BUSY' })
  return workspaceRoots.stage(useDefault)
}
register('workspace-root-select', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return stageWorkspaceRoot()
}), 'workspace-root')
register('workspace-root-default', rootAction(value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return stageWorkspaceRoot(true)
}), 'workspace-root')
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
}), 'workspace-root')
register('live-initial',()=>({status:'ok',documentId:initialWorkspaceId||null,sessionId:localSessionId}),false)
if (peerWindowId !== undefined && process.connected) {
  process.on('message', value => {
    const lifecycle = parsePeerLifecycleMessage(value)
    if (lifecycle?.type === 'quit-request') {
      if (shutdownComplete) return
      parentQuitRequestId = lifecycle.requestId
      quitRequested = true
      if (window && !window.isDestroyed()) window.close()
      else if (windowOpening) void windowOpening.then(() => (window && !window.isDestroyed() ? window.close() : shutdown()), () => shutdown())
      else void shutdown()
    } else if (lifecycle?.type === 'merge-request') {
      if (pendingParentMergeId !== null || approvedMergeRequestId !== null || closePending || closeFinalizing ||
          pendingWorkspaceRoot || quitRequested || shutdownComplete || !rendererReady || !window || window.isDestroyed()) {
        sendPeerLifecycleMessage(process, 'merge-response', lifecycle.requestId, { ok: false })
        return
      }
      pendingParentMergeId = lifecycle.requestId
      window.webContents.send('design-desktop:merge-request', { requestId: lifecycle.requestId })
    } else if (lifecycle?.type === 'merge-abort') {
      if (pendingParentMergeId === lifecycle.requestId) pendingParentMergeId = null
      if (approvedMergeRequestId === lifecycle.requestId) approvedMergeRequestId = null
    } else if (lifecycle?.type === 'merge-commit') {
      if (approvedMergeRequestId !== lifecycle.requestId || !window || window.isDestroyed()) return
      approvedMergeRequestId = null
      const committingWindow = window
      void (async () => {
        if (!(await sketchSessions.beforeWindowClose())) return
        if (!(await commitWorkspaceSwitch())) return
        if (window !== committingWindow || committingWindow.isDestroyed()) return
        permitClose = true
        committingWindow.close()
      })().catch(() => hostErrors('peer-merge-commit'))
    }
  })
}
register('merge-response', value => {
  if (peerWindowId === undefined) return { accepted: false }
  const answer = record(value, ['requestId', 'ok', 'documents'])
  if (typeof answer.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(answer.requestId) ||
      typeof answer.ok !== 'boolean') throw new TypeError('Invalid merge response')
  if (pendingParentMergeId === null || answer.requestId !== pendingParentMergeId) return { accepted: false }
  if (!answer.ok) {
    pendingParentMergeId = null
    sendPeerLifecycleMessage(process, 'merge-response', answer.requestId, { ok: false })
    return { accepted: true }
  }
  const documents = sanitizePeerMergeDocuments(answer.documents)
  if (!documents) throw new TypeError('Invalid merge documents')
  pendingParentMergeId = null
  approvedMergeRequestId = answer.requestId
  sendPeerLifecycleMessage(process, 'merge-response', answer.requestId, { ok: true, documents })
  return { accepted: true }
}, false)
register('live-claim-write',async value=>{
  const request=record(value,['documentId']);workspaceIdentity(request.documentId)
  const result=await backend.request('workspace.claimWrite',{id:localSessionId,documentId:request.documentId})
  return {status:'ok',...result}
},false)
register('file-reload',async value=>{
  const params=record(value,['handle'])
  const target=await lookup(params.handle,true)
  if(target.readOnly)throw Object.assign(new Error('No accepted source file'),{code:'SOURCE_UNAVAILABLE'})
  const opened=await backend.request('open',{path:target.path,...(target.directoryHandle?{directoryId:(await directoryGrants.lookup(target.directoryHandle)).directoryId}:{})})
  Object.assign(target,{hash:opened.hash,readonly:!!opened.readonly,immutable:!!opened.immutable,externalLock:!!opened.externalLock,changeNotified:false})
  if (target.accepted) {
    activeHandle = params.handle
    syncRepresentedFilename(window, target.path, process.platform)
  }
  return {status:'ok',handle:params.handle,displayName:path.basename(opened.path),documentJson:publishedDocumentJson(opened),...portableAccess(opened)}
})
register('file-release',async value=>{
  const params=record(value,['handle','forget'])
  if (params.forget !== undefined && typeof params.forget !== 'boolean') throw new Error('Invalid release option')
  const target=await lookup(params.handle,true)
  if (params.forget) {
    await releaseGrant(params.handle)
    return {status:'ok'}
  }
  const held=fileWatches.get(params.handle)
  if(held){clearTimeout(held.timer);clearInterval(held.interval);held.watcher?.close();fileWatches.delete(params.handle)}
  await backend.request('file.release',{path:target.path})
  target.readonly=false
  target.externalLock=false
  return {status:'ok'}
},false)
register('live-observe',async value=>{
  const request=record(value,['documentId','pageId','view','cursor','selection','viewHash'])
  if(request.viewHash!==undefined&&(typeof request.viewHash!=='string'||request.viewHash.length>128))throw new Error('Invalid local view version')
  const result=await backend.request('workspace.observe',{
    control:{messageType:'subscribe',view_name:'workspace',view_hash:typeof request.viewHash==='string'?request.viewHash:''},
    presence:{id:localSessionId,name:desktopText[interfaceLocale].localWindowName(localSessionId.slice(0,4)),documentId:request.documentId,pageId:request.pageId,view:request.view,cursor:request.cursor??null,selection:request.selection},
  })
  return {status:'ok',...result}
},false)
register('live-new-window',async value=>{
  const request=record(value,['id']);workspaceIdentity(request.id)
  // All peer processes are direct children of the main host, so its close gate
  // accounts for every launch it owns. A peer cannot create hidden descendants.
  if (peerWindowId !== undefined || closePending || closeFinalizing || pendingWorkspaceRoot || quitRequested)
    throw Object.assign(new Error('Window launch unavailable during workspace transition'), { code: 'BUSY' })
  if(localChildren.size>=8)throw Object.assign(new Error(desktopText[interfaceLocale].tooManyLocalWindows),{code:'LOCAL_WINDOW_LIMIT'})
  pendingPeerLaunches++
  try {
    await backend.request('workspace.open',{id:request.id})
    if (closePending || closeFinalizing || pendingWorkspaceRoot || quitRequested) throw Object.assign(new Error('Closing'), { code: 'BUSY' })
    try { await session.fromPartition('persist:forma-desktop')?.flushStorageData?.() } catch { /* Best-effort preference flush before seeding peer profile. */ }
    const id=randomUUID(),child=spawn(process.execPath,[...(app.isPackaged?[]:[app.getAppPath()]),`--local-peer=${id}`],{
      detached:true,stdio:['ignore','ignore','ignore','ipc'],env:windowsDocumentChildEnvironment({...process.env,FORMA_LOCAL_WORKSPACE_ROOT:workspaceRoot,FORMA_LOCAL_PRIMARY_PROFILE:sharedProfileRoot,FORMA_LOCAL_DOCUMENT_ID:request.id}),
    })
    // Track before waiting for spawn; a simultaneous native close cannot overlook it.
    localChildren.add(child)
    child.once('exit', () => {
      localChildren.delete(child)
      sweepOrphanedLocalWindowProfiles(workspaceRoot)
    })
    child.once('error', () => {
      localChildren.delete(child)
      sweepOrphanedLocalWindowProfiles(workspaceRoot)
    })
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
    child.unref()
    return {status:'ok',windowId:id}
  } finally { pendingPeerLaunches-- }
})
register('merge-all-windows', async value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const text = desktopText[interfaceLocale]
  if (peerWindowId !== undefined) return { status: 'error', code: 'MERGE_UNAVAILABLE', message: text.mergeUnavailable }
  if (closePending || closeFinalizing || pendingWorkspaceRoot || quitRequested || shutdownComplete ||
      pendingPeerLaunches > 0 || mergeAllPending) {
    return { status: 'error', code: 'BUSY', message: text.mergeBusy }
  }
  mergeAllPending = true
  try {
    const children = [...localChildren].filter(child =>
      child.exitCode === null && child.signalCode === null && child.connected && typeof child.send === 'function')
    if (!children.length) return { status: 'ok', documents: [] }
    const merged = await mergePeerWindows(children, { timeoutMs: 30_000 })
    if (!merged.ok) {
      if (merged.cancelled) return { status: 'cancelled' }
      return { status: 'error', code: merged.timedOut ? 'MERGE_TIMEOUT' : 'MERGE_FAILED',
        message: merged.timedOut ? text.mergeTimeout : text.mergeFailed }
    }
    return { status: 'ok', documents: merged.documents }
  } finally { mergeAllPending = false }
}, false)
register('workspace-reveal-library', async (value) => {
  const params = value === undefined ? {} : record(value, ['id'])
  if (params.id !== undefined) workspaceIdentity(params.id)
  const root = workspaceRoots.current
  if (!root?.storagePath) return { status: 'error', code: 'WORKSPACE_REVEAL_UNAVAILABLE', message: desktopText[interfaceLocale].workspaceRevealUnavailable }
  return revealWorkspaceLibrary(shell, workspaceRoots.config(root).workspaceDb)
}, false)
register('workspace-list', async (value) => {
  const r = value === undefined ? {} : record(value, ['includeDeleted', 'limit', 'beforeUpdatedAt', 'beforeId', 'deletedOnly'])
  if (r.includeDeleted !== undefined && typeof r.includeDeleted !== 'boolean') throw new Error('Invalid workspace filter')
  if ((r.limit !== undefined && (!Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > 10000)) || (r.deletedOnly !== undefined && typeof r.deletedOnly !== 'boolean')) throw new Error('Invalid workspace list filter')
  if ((r.beforeUpdatedAt === undefined) !== (r.beforeId === undefined) || (r.beforeUpdatedAt !== undefined && (!Number.isSafeInteger(r.beforeUpdatedAt) || r.beforeUpdatedAt < 0))) throw new Error('Invalid workspace list cursor'); if (r.beforeId !== undefined) workspaceIdentity(r.beforeId); return { status: 'ok', ...await backend.request('workspace.list', r) }
}, false)
registerWorkspaceReads(register, (method, params) => backend.request(method, params), workspaceIdentity, workspaceRevision, workspacePublic)
// Large document writes share the same off-thread validation and framing.
async function requestDocumentWrite(method, { documentJson, documentDeflate }, params) {
  let bytes
  if (documentDeflate === undefined) {
    bytes = typeof documentJson === 'string' ? Buffer.byteLength(documentJson, 'utf8') : Infinity
    if (bytes > DOCUMENT_BYTE_LIMIT)
      throw new Error('Document exceeds the available document working-memory allowance')
    if (bytes < SQLITE_OFFTHREAD_BYTES)
      return backend.request(method, { ...params, document: documentFromString(documentJson) })
  } else if (documentJson !== undefined || !(documentDeflate instanceof Uint8Array) ||
      !documentDeflate.byteLength || documentDeflate.byteLength > DOCUMENT_BYTE_LIMIT) {
    throw new Error('Invalid compressed document')
  }
  const input = documentDeflate === undefined ? { documentJson } : { documentDeflate }
  return transferBudget.encodeWrite(sqliteCodec, backend, randomUUID(), method, params, input, bytes)
}
register('workspace-commit', async (value) => {
  const r = record(value, ['documentJson', 'documentDeflate', 'expectedRevision', 'mutationId'])
  workspaceRevision(r.expectedRevision, true); mutationIdentity(r.mutationId)
  return workspacePublic(await requestDocumentWrite('workspace.commit', r, {
    expectedRevision: r.expectedRevision, mutationId: r.mutationId, sessionId: localSessionId,
  }))
}, 'workspace')
register('workspace-commit-delta', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'delta'])
  workspaceIdentity(r.id); workspaceRevision(r.expectedRevision); mutationIdentity(r.mutationId)
  assertDocumentSerialization(r.delta, 256 * 1024)
  return workspacePublic(await backend.request('workspace.commitDelta', { ...r, sessionId: localSessionId }))
}, 'workspace')
register('workspace-trash', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'deleted'])
  workspaceIdentity(r.id); mutationIdentity(r.mutationId); workspaceRevision(r.expectedRevision)
  if (r.deleted !== undefined && typeof r.deleted !== 'boolean') throw new Error('Invalid trash state')
  return workspacePublic(await backend.request('workspace.trash', { ...r, sessionId: localSessionId }))
}, 'workspace')
register('workspace-purge', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId'])
  workspaceIdentity(r.id); mutationIdentity(r.mutationId); workspaceRevision(r.expectedRevision)
  return workspacePublic(await backend.request('workspace.purge', { ...r, sessionId: localSessionId }))
}, 'workspace')
register('workspace-empty-trash', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return { status: 'ok', ...await backend.request('workspace.emptyTrash', { sessionId: localSessionId }) }
}, 'workspace')
register('workspace-revisions', async (value) => {
  const r = record(value, ['id', 'beforeRevision', 'milestonesOnly']); workspaceIdentity(r.id)
  if (r.beforeRevision !== undefined) workspaceRevision(r.beforeRevision)
  if (r.milestonesOnly !== undefined && typeof r.milestonesOnly !== 'boolean') throw new Error('Invalid revision milestone filter')
  return { status: 'ok', ...await backend.request('workspace.revisions', r) }
}, false)
register('workspace-restore', async (value) => {
  const r = record(value, ['id', 'revision', 'expectedRevision', 'mutationId'])
  workspaceIdentity(r.id); mutationIdentity(r.mutationId); workspaceRevision(r.revision); workspaceRevision(r.expectedRevision)
  return workspacePublic(await backend.request('workspace.restore', { ...r, sessionId: localSessionId }))
}, 'workspace')
register('workspace-label-revision', async (value) => {
  const r = record(value, ['id', 'revision', 'title', 'note'])
  workspaceIdentity(r.id); workspaceRevision(r.revision)
  if (typeof r.title !== 'string' || r.title.length > 200) throw new Error('Invalid milestone title')
  if (r.note !== undefined && (typeof r.note !== 'string' || r.note.length > 2000)) throw new Error('Invalid milestone note')
  return { status: 'ok', ...await backend.request('workspace.labelRevision', { ...r, sessionId: localSessionId }) }
}, 'workspace')
register('workspace-create-milestone', async (value) => {
  const r = record(value, ['documentJson', 'expectedRevision', 'mutationId', 'title', 'note'])
  if (typeof r.documentJson !== 'string') throw new Error('Invalid milestone document')
  workspaceRevision(r.expectedRevision, true); mutationIdentity(r.mutationId)
  if (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 200) throw new Error('Invalid milestone title')
  if (r.note !== undefined && (typeof r.note !== 'string' || r.note.length > 2000)) throw new Error('Invalid milestone note')
  return workspacePublic(await backend.request('workspace.createMilestone', { ...r, sessionId: localSessionId }))
}, 'workspace')
register('workspace-duplicate-revision', async (value) => {
  const r = record(value, ['sourceId', 'revision', 'newId', 'newName', 'mutationId'])
  workspaceIdentity(r.sourceId); workspaceRevision(r.revision); workspaceIdentity(r.newId); mutationIdentity(r.mutationId)
  if (typeof r.newName !== 'string' || !r.newName.trim() || r.newName.length > 200) throw new Error('Invalid duplicate name')
  return workspacePublic(await backend.request('workspace.duplicateRevision', r))
}, 'workspace')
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
function runFontScan(fresh) {
  const epoch = ++fontScanEpoch
  fontListedAt = Date.now()
  const run = async () => {
    let result = fresh
      ? await backend.request('fonts.list', { fresh: true })
      : await backend.request('fonts.list')
    for (let pages = 0; result.complete === false && pages < 64 && epoch === fontScanEpoch; pages++) {
      const nextParams = typeof result.scanId === 'string' && result.scanId ? { scanId: result.scanId } : undefined
      result = nextParams
        ? await backend.request('fonts.list', nextParams)
        : await backend.request('fonts.list')
    }
    return result
  }
  // Serialize font scans so `fonts-list` and `fonts-refresh` never race on the
  // backend's single ScanSession or collide on Sidecar admission.
  // Coalesce superseded callers after releasing their queue entry. The latest
  // listing may itself be waiting for this entry to finish.
  const chained = fontScanChain.then(() => epoch === fontScanEpoch ? run() : null)
  fontScanChain = chained.then(() => undefined, () => undefined)
  const pending = chained.then((result) => {
    if (epoch !== fontScanEpoch && fontListing && fontListing !== pending) {
      return fontListing
    }
    if (result === null) throw Object.assign(new Error('Font scan was superseded'), { code: 'FONT_SCAN_STALE' })
    // A capped partial listing must not be pinned to the TTL cache.
    if (result.complete === false && fontListing === pending) {
      fontListing = undefined
      fontListedAt = 0
    } else if (fontListing === pending) {
      fontListedAt = Date.now()
    }
    return result
  }).catch((error) => {
    if (fontListing === pending) {
      fontListing = undefined
      fontListedAt = 0
    }
    throw error
  })
  fontListing = pending
  return pending
}
register('fonts-list', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  // Each backend chunk is bounded so it can never hit the sidecar deadline; the
  // host loop keeps the bridge contract of returning a complete listing.
  // Only a completed listing is shared across document/window changes. Reads
  // still validate the actual font hash; expiration or stale reads rescan.
  if (!fontListing || Date.now() - fontListedAt > 5 * 60_000) {
    runFontScan(false)
  }
  return { status: 'ok', ...await fontListing }
}, false)
// The picker's refresh action is an explicit host command: it bypasses the
// five minute listing TTL and restarts the backend scan from the first root.
// Changed files are still re-hashed because the backend validates metadata.
register('fonts-refresh', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  fontListing = undefined
  fontListedAt = 0
  return { status: 'ok', ...await runFontScan(true) }
}, false)
register('fonts-read', async (value) => {
  const r = record(value, ['id']); fontIdentity(r.id)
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
  return {status:'ok',...await readDesignClipboard(clipboard,hostResourceLimits().maxClipboardPacketBytes)}
}, false)
register('clipboard-write', async (value) => {
  const r=record(value,['forma','text','svg','image'])
  await writeDesignClipboard(clipboard,ClipboardItem,nativeImage,r,hostResourceLimits().maxClipboardPacketBytes)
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
  const selection = await fileDialog.showOpenDialog(window, {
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
  return { status: 'ok', handle: grant(opened.path, opened.hash, selected.entry.handle, undefined, opened.path, opened),
    displayName: path.basename(opened.path), documentJson: publishedDocumentJson(opened),
    readonly: !!opened.readonly, immutable: !!opened.immutable, externalLock: !!opened.externalLock }
})

async function assertNoAncestorSymlinks(targetDir) {
  let current = path.resolve(targetDir)
  for (let depth = 0; depth < 128; depth++) {
    const parent = path.dirname(current)
    if (parent === current) break
    const allowMacOsRootSymlink = process.platform === 'darwin' && (current === '/var' || current === '/tmp')
    if (!allowMacOsRootSymlink) {
      const info = await lstat(current)
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw Object.assign(new Error('Selected path traverses a symbolic link'), { code: 'INVALID_PATH' })
      }
    }
    current = parent
  }
}
function hasHiddenPathSegment(targetPath) {
  const parsed = path.parse(targetPath)
  const rest = targetPath.slice(parsed.root.length)
  return rest.split(/[\\/]+/).some(segment => segment.startsWith('.'))
}
function isInsideDirectory(candidate, dir) {
  if (!dir) return false
  const rel = path.relative(dir, candidate)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}
async function admitPickedFilePath(rawPath, allowedExtensions, { allowAncestorSymlinks = false } = {}) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 32768 || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
    throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
  }
  const ext = path.extname(rawPath).toLowerCase()
  if (!allowedExtensions.has(ext)) {
    throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
  }
  const leafInfo = await lstat(rawPath, { bigint: true }).catch(error => {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
    throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
  })
  if (leafInfo.isSymbolicLink() || !leafInfo.isFile()) {
    throw Object.assign(new Error('Symbolic links and non-regular files are not supported'), { code: 'INVALID_PATH' })
  }
  if (!allowAncestorSymlinks) {
    await assertNoAncestorSymlinks(path.dirname(rawPath))
  }
  const resolvedParent = await realpath(path.dirname(rawPath)).catch(error => {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
    throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
  })
  const parentInfo = await lstat(resolvedParent).catch(() => null)
  if (!parentInfo || parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) {
    throw Object.assign(new Error('Invalid selected file'), { code: 'INVALID_PATH' })
  }
  const resolved = path.join(resolvedParent, path.basename(rawPath))
  const recheck = await lstat(resolved, { bigint: true })
  if (recheck.isSymbolicLink() || !recheck.isFile() || recheck.dev !== leafInfo.dev || recheck.ino !== leafInfo.ino) {
    throw Object.assign(new Error('Selected file changed during admission'), { code: 'INVALID_PATH' })
  }
  if (hasHiddenPathSegment(rawPath) || hasHiddenPathSegment(resolved)) {
    throw Object.assign(new Error('Hidden files and directories cannot be opened directly'), { code: 'INVALID_PATH' })
  }
  const privateRoots = new Set()
  for (const candidate of [app.getPath('userData'), sharedProfileRoot, workspaceRoot, workspaceRoots.current?.storagePath]) {
    if (typeof candidate === 'string' && candidate) {
      privateRoots.add(await realpath(candidate).catch(() => path.resolve(candidate)))
    }
  }
  for (const dir of privateRoots) {
    if (isInsideDirectory(resolved, dir)) {
      throw Object.assign(new Error('Application profile files cannot be opened directly'), { code: 'INVALID_PATH' })
    }
  }
  return resolved
}

registerMethods('large-document', largeDocuments, [
  'status', 'open', 'read', 'children',
  ['canvas-layout', 'canvasLayout'], ['canvas-snapshot', 'canvasSnapshot'],
  ['canvas-preview', 'canvasPreview'], ['opening-view', 'openingView'],
  'apply', 'project', 'scene', ['scene-commit', 'sceneCommit'], ['commit-canvas', 'commitCanvas'],
  'export', 'close', 'cancel', 'progress',
])
register('large-document-open-file', async value => {
  const selected = record(value, ['path'])
  const verified = await admitPickedFilePath(selected.path, new Set(['.json', '.sketch']))
  return largeDocuments.open(undefined, verified)
}, false)
register('large-document-undo', value => largeDocuments.history('undo', value), false)
register('large-document-redo', value => largeDocuments.history('redo', value), false)
registerMethods('sketch-session', sketchSessions, [
  'open', 'rename', ['resize-legacy-container', 'resizeLegacyContainer'],
  ['set-text-override', 'setTextOverride'], ['save-as', 'saveAs'],
  ['set-leaf-frame', 'setLeafFrame'], 'status', 'undo', 'redo', 'close',
], 'file')
registerMethods('sketch-session', sketchSessions, [
  ['text-targets', 'textTargets'], ['text-value', 'textValue'],
  ['leaf-frame', 'leafFrame'], 'preview',
], false)

// A separate, read-only native admission lane. It never grants a futureox-desgin save handle.
register('sketch-inspect', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  if (sketchInspectionEpoch >= Number.MAX_SAFE_INTEGER) throw new Error('Sketch inspection epoch exhausted')
  const epoch = ++sketchInspectionEpoch, requester = window
  const selection = await fileDialog.showOpenDialog(requester, {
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

function portableAccess(opened) {
  return {
    readonly: !!opened.readonly,
    immutable: !!opened.immutable,
    externalLock: !!opened.externalLock,
  }
}
async function readPortableDesign(selected, { readOnly = false } = {}) {
  const opened = await backend.request('open', { path: requireFd(selected) })
  if (readOnly) {
    try { await backend.request('file.release', { path: opened.path }) } catch {}
  }
  return {
    status: 'ok',
    handle: grant(opened.path, opened.hash, undefined, undefined, opened.path, { ...opened, readOnly }),
    displayName: path.basename(opened.path),
    documentJson: publishedDocumentJson(opened),
    ...portableAccess(opened),
  }
}

register('open', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selection = await fileDialog.showOpenDialog(window, {
    title: desktopText[interfaceLocale].openDesign,
    properties: ['openFile'],
    filters: fileFilters(),
  })
  if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
  return readPortableDesign(selection.filePaths[0])
})
register('open-file-dialog', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selection = await fileDialog.showOpenDialog(window, {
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
  const opened = await readNativeImport(selected, { allowAncestorSymlinks: true })
  if (opened?.status === 'ok' && (opened.kind === 'import' || opened.kind === 'large')) {
    noteRecent(opened.resolvedPath ?? selected)
  }
  if (opened && typeof opened === 'object' && 'resolvedPath' in opened) {
    const { resolvedPath: _resolvedPath, ...publicResult } = opened
    return publicResult
  }
  return opened
})
async function readNativeImport(selected, { allowAncestorSymlinks = false, imageBytesRemaining = IMPORT_INPUT_MAX_BYTES } = {}) {
  const extension = path.extname(typeof selected === 'string' ? selected : '').toLowerCase()
  const isImage = IMPORT_IMAGE_EXTENSIONS.has(extension)
  const allowedExtensions = isImage ? IMPORT_IMAGE_EXTENSIONS : IMPORT_DESIGN_EXTENSIONS
  const verified = await admitPickedFilePath(selected, allowedExtensions, { allowAncestorSymlinks })
  const info = await lstat(verified, { bigint: true })
  if (info.isSymbolicLink() || !info.isFile()) {
    throw Object.assign(new Error('Selected path is not a regular file'), { code: 'INVALID_PATH' })
  }
  const fileSize = Number(info.size)
  if (useFileBackedSource(extension, fileSize)) {
    const opened = await largeDocuments.open(undefined, verified)
    if (opened?.status === 'ok') return { status: 'ok', kind: 'large', displayName: path.basename(verified), large: opened, resolvedPath: verified }
    return opened
  }
  const limit = isImage
    ? RASTER_IMPORT_BYTE_LIMIT
    : extension === '.svg' || extension === '.svgz'
      ? SVG_IMPORT_BYTE_LIMIT
      : extension === '.fig' || extension === '.jam' || extension === '.deck' || extension === '.pdf'
        ? Math.min(IMPORT_INPUT_MAX_BYTES, DOCUMENT_MEMORY_BYTES)
        : DOCUMENT_BYTE_LIMIT
  if (fileSize > limit) {
    if (isImage) {
      throw Object.assign(new Error('Selected image exceeds the 8 MB import limit'), { code: 'IMAGE_TOO_LARGE' })
    }
    throw Object.assign(new Error('Selected file exceeds the current working-memory allowance'), { code: 'DOCUMENT_TOO_LARGE' })
  }
  if (isImage && fileSize > imageBytesRemaining) {
    throw Object.assign(new Error('Selected images exceed the total import limit'), { code: 'IMPORT_INPUT_LIMIT' })
  }
  const openFlags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
  const file = await open(verified, openFlags).catch(error => {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected file not found'), { code: 'NOT_FOUND' })
    if (error?.code === 'EACCES' || error?.code === 'EPERM') throw Object.assign(new Error('Selected file is not readable'), { code: 'EACCES' })
    throw error
  })
  const changed = () => Object.assign(new Error('Selected file changed while opening'), { code: 'FILE_CHANGED' })
  const trackProgress = fileSize >= 1024 * 1024
  if (trackProgress) applyWindowProgress(window, 0.05)
  try {
    const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
      current.size === info.size && current.mtimeNs === info.mtimeNs
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    const bytes = new Uint8Array(fileSize)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
      if (!bytesRead) throw changed()
      offset += bytesRead
      if (trackProgress && bytes.byteLength > 0) {
        applyWindowProgress(window, Math.min(1, offset / bytes.byteLength))
      }
    }
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    return {
      status: 'ok',
      kind: isImage ? 'image' : 'import',
      displayName: path.basename(verified),
      bytes,
      resolvedPath: verified,
    }
  } finally {
    if (trackProgress) applyWindowProgress(window, -1)
    await file.close()
  }
}
async function readPickedFontFile(selected) {
  const verified = await admitPickedFilePath(selected, IMPORT_FONT_EXTENSIONS, { allowAncestorSymlinks: true })
  const info = await lstat(verified, { bigint: true })
  if (info.isSymbolicLink() || !info.isFile()) {
    throw Object.assign(new Error('Selected font path is not a regular file'), { code: 'INVALID_PATH' })
  }
  const fileSize = Number(info.size)
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    throw Object.assign(new Error('Invalid font file size'), { code: 'INVALID_PATH' })
  }
  if (fileSize > IMPORT_FONT_BYTE_LIMIT) {
    throw Object.assign(new Error(`Selected font exceeds the ${Math.round(IMPORT_FONT_BYTE_LIMIT / 1024 / 1024)} MB import limit`), { code: 'FONT_TOO_LARGE' })
  }
  const openFlags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
  const file = await open(verified, openFlags).catch(error => {
    if (error?.code === 'ENOENT') throw Object.assign(new Error('Selected font file not found'), { code: 'NOT_FOUND' })
    if (error?.code === 'EACCES' || error?.code === 'EPERM') throw Object.assign(new Error('Selected font file is not readable'), { code: 'EACCES' })
    throw error
  })
  const changed = () => Object.assign(new Error('Selected font file changed while opening'), { code: 'FILE_CHANGED' })
  try {
    const sameFile = current => current.isFile() && current.dev === info.dev && current.ino === info.ino &&
      current.size === info.size && current.mtimeNs === info.mtimeNs
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    const bytes = new Uint8Array(fileSize)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset)
      if (!bytesRead) throw changed()
      offset += bytesRead
    }
    if (!sameFile(await file.stat({ bigint: true }))) throw changed()
    return { displayName: path.basename(verified), bytes }
  } finally {
    await file.close()
  }
}
// Host-owned picker for renderer import surfaces (Sketch Insert > Image… #3412,
// Text inspector Import TTF/OTF #3430). The Linux app-owned file dialog replaces
// Chromium's hidden file input; every platform gets localized title/button and
// import filters. Only bounded bytes and display names cross back to the renderer.
register('pick-import-files', async (value) => {
  const params = record(value, ['kind'])
  const kind = params.kind
  if (kind !== 'images' && kind !== 'fonts') throw new Error('Unsupported import picker')
  const images = kind === 'images'
  const text = desktopText[interfaceLocale]
  const selection = await fileDialog.showOpenDialog(window, {
    title: images ? text.insertImagesTitle : text.importFontsTitle,
    buttonLabel: images ? text.insertImagesAction : text.importFontsAction,
    properties: ['openFile', 'multiSelections'],
    filters: [{
      name: images ? text.imageFilesFilter : text.fontFilesFilter,
      extensions: images
        ? [...IMPORT_IMAGE_EXTENSIONS].map(ext => ext.slice(1))
        : [...IMPORT_FONT_EXTENSIONS].map(ext => ext.slice(1)),
    }],
  })
  if (selection.canceled || !selection.filePaths.length) return cancelled()
  if (!images && selection.filePaths.length > IMPORT_PICKED_FONT_COUNT_LIMIT) {
    throw Object.assign(new Error('Too many files selected'), { code: 'IMPORT_COUNT_LIMIT' })
  }
  const files = []
  // Apply the same aggregate byte budget as the existing renderer import.
  // Only fonts have a document resource count limit.
  let imageBytesRemaining = IMPORT_INPUT_MAX_BYTES
  let totalFontBytes = 0
  for (const selected of selection.filePaths) {
    if (!images) {
      const read = await readPickedFontFile(selected)
      totalFontBytes += read.bytes.byteLength
      if (totalFontBytes > IMPORT_PICKED_FONT_TOTAL_BYTES) {
        throw Object.assign(new Error('Selected font files exceed the total import limit'), { code: 'FONT_TOO_LARGE' })
      }
      files.push({ displayName: read.displayName, bytes: read.bytes })
      continue
    }
    if (typeof selected !== 'string' || selected.length === 0 || selected.length > 32 * 1024 ||
        selected.includes('\0') || !path.isAbsolute(selected)) {
      throw Object.assign(new Error('Invalid native image path'), { code: 'INVALID_PATH' })
    }
    if (!IMPORT_IMAGE_EXTENSIONS.has(path.extname(selected).toLowerCase())) {
      throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
    }
    const opened = await readNativeImport(selected, { allowAncestorSymlinks: true, imageBytesRemaining })
    if (opened?.status !== 'ok' || opened.kind !== 'image') {
      throw Object.assign(new Error('Selected image could not be read'), { code: 'INVALID_PATH' })
    }
    imageBytesRemaining -= opened.bytes.byteLength
    files.push({ displayName: opened.displayName, bytes: opened.bytes })
  }
  return { status: 'ok', files }
})
register('open-picked-fd', async (value) => {
  const verified = await admitPickedFilePath(record(value, ['path']).path, new Set(['.fd']))
  return readPortableDesign(verified, { readOnly: true })
})
register('open-pending', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selected = pendingFiles[0]
  if (!selected) return cancelled()
  // Import formats are served by open-pending-import so bytes reach the
  // renderer importer instead of the .fd backend.
  let format
  try { format = pendingFileFormatForNativePath(selected) }
  catch {
    if (pendingFiles[0] === selected) {
      pendingFiles.shift()
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
  }
  if (format !== 'fd') return cancelled()
  let opened
  try { opened = await backend.request('open', { path: selected }) }
  catch (error) {
    // A permanently invalid Finder item is reported once and cannot block later
    // valid items. Transient backend/IO failure retains it for explicit retry.
    if (PERMANENT_PENDING_ERROR_CODES.has(error?.code) && pendingFiles[0] === selected) {
      pendingFiles.shift()
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    throw error
  }
  return { status: 'ok', handle: grant(opened.path, opened.hash, undefined, selected, opened.path, opened),
    displayName: path.basename(opened.path), documentJson: publishedDocumentJson(opened), pendingCount: pendingFiles.length - 1,
    ...portableAccess(opened) }
})
register('open-pending-import', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selected = pendingFiles[0]
  if (!selected) return cancelled()
  let format
  try { format = pendingFileFormatForNativePath(selected) }
  catch {
    if (pendingFiles[0] === selected) {
      pendingFiles.shift()
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    throw Object.assign(new Error('Unsupported native file format'), { code: 'UNSUPPORTED_FORMAT' })
  }
  if (format === 'fd') return cancelled()
  let result
  try {
    result = await readNativeImport(selected, { allowAncestorSymlinks: true })
  } catch (error) {
    if (PERMANENT_PENDING_ERROR_CODES.has(error?.code) && pendingFiles[0] === selected) {
      pendingFiles.shift()
      if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    }
    throw error
  }
  if (result?.status === 'ok' && pendingFiles[0] === selected) {
    pendingFiles.shift()
    if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
    noteRecent(result.resolvedPath ?? selected)
    const { resolvedPath: _resolvedPath, ...publicResult } = result
    return { ...publicResult, pendingCount: pendingFiles.length }
  } else if (result?.status === 'error' && PERMANENT_PENDING_ERROR_CODES.has(result.code) && pendingFiles[0] === selected) {
    pendingFiles.shift()
    if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
  }
  if (result && typeof result === 'object' && 'resolvedPath' in result) {
    const { resolvedPath: _resolvedPath, ...publicResult } = result
    return publicResult
  }
  return result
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
  target.accepted = true
  noteRecent(target.path)
  syncRepresentedFilename(window, target.path, process.platform)
  return { status: 'ok' }
})
register('save', async (value) => {
  const params = record(value, ['handle', 'documentJson', 'documentDeflate', 'saveAs', 'documentName'])
  if (params.saveAs !== undefined && typeof params.saveAs !== 'boolean')
    throw new Error('Invalid save mode')
  if (params.handle !== undefined && !validHandle(params.handle))
    throw new Error('Invalid file handle')
  if (params.documentName !== undefined && (typeof params.documentName !== 'string' || params.documentName.length > 400))
    throw new Error('Invalid document name')
  const eagerDocument = admitDocumentBytes(params)
  let target = params.handle ? await lookup(params.handle, params.saveAs === true) : null
  const sourcePath = target?.sourcePath
  let handle = params.handle
  if (!params.saveAs && target && (target.readonly || target.externalLock)) {
    const error = new Error(target.externalLock
      ? '另一个窗口正在编辑此文件，请另存为副本。'
      : '此文件为只读或已锁定，请另存为副本。')
    error.code = target.externalLock ? 'FILE_LOCKED' : 'READ_ONLY'
    throw error
  }
  if (params.saveAs || !target || target.readOnly) {
    const selection = await fileDialog.showSaveDialog(window, {
      title: desktopText[interfaceLocale].saveDesign,
      defaultPath: designCopyDefaultName({ targetPath: target?.path, documentName: params.documentName }),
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
  if (!handle) await assertIndependentExport(target.path, sourcePath)
  const saveParams = {
    path: target.path,
    expectedHash: target.hash,
    ...(target.directoryHandle ? { directoryId: (await directoryGrants.lookup(target.directoryHandle)).directoryId } : {}),
  }
  const saved = eagerDocument !== undefined
    ? await backend.request('save', { ...saveParams, document: eagerDocument })
    : await requestDocumentWrite('save', params, saveParams)
  if (handle) {
    const previous = grants.get(handle)
    grants.set(handle, { ...previous, ...target, path: saved.path, hash: saved.hash, accepted: true, changeNotified: false })
  } else {
    if (params.handle) await releaseFileLock(params.handle)
    handle = grant(saved.path, saved.hash, undefined, undefined, sourcePath ?? null)
    grants.get(handle).accepted = true
  }
  activeHandle = handle
  noteRecent(saved.path)
  syncRepresentedFilename(window, saved.path, process.platform)
  return {
    status: 'ok',
    handle,
    displayName: path.basename(saved.path),
    ...(saved.warning ? { warning: saved.warning } : {}),
  }
})
// Explicit Save writes the current document back to the disk file it was
// opened from. The sidecar still owns byte admission and atomic replacement;
// the expected hash makes an external change a conflict instead of an
// overwrite, and a failed write is reported rather than counted as saved.
register('source-save', async (value) => {
  const params = record(value, ['handle', 'documentJson', 'documentDeflate'])
  const { target, location } = await sourceTarget(params.handle)
  if (target.readonly || target.externalLock) {
    const error = new Error(target.externalLock
      ? '另一个窗口正在编辑此文件，请另存为副本。'
      : '此文件为只读或已锁定，请另存为副本。')
    error.code = target.externalLock ? 'FILE_LOCKED' : 'READ_ONLY'
    throw error
  }
  const eagerDocument = admitDocumentBytes(params)
  const saved = eagerDocument !== undefined
    ? await backend.request('save', { ...location, expectedHash: target.hash, document: eagerDocument })
    : await requestDocumentWrite('save', params, { ...location, expectedHash: target.hash })
  target.hash = saved.hash
  target.changeNotified = false
  activeHandle = params.handle
  noteRecent(saved.path)
  syncRepresentedFilename(window, saved.path, process.platform)
  return {
    status: 'ok',
    displayName: path.basename(target.path),
    hash: saved.hash,
    ...(saved.warning ? { warning: saved.warning } : {}),
  }
})
// Revert to Saved reloads the bound disk file through the same admission path
// as opening. The canvas only replaces itself after this read succeeds.
register('source-open', async (value) => {
  const { handle } = record(value, ['handle'])
  const { target, location } = await sourceTarget(handle)
  const opened = await backend.request('open', location)
  const documentJson = publishedDocumentJson(opened)
  // A failed or cancelled adoption must keep the previous save's conflict baseline.
  const fresh = grant(target.path, opened.hash, target.directoryHandle, undefined, target.sourcePath, {
    readonly: opened.readonly,
    immutable: opened.immutable,
    externalLock: opened.externalLock,
  })
  return { status: 'ok', handle: fresh, displayName: path.basename(target.path), documentJson, ...portableAccess(opened) }
})
register('source-reveal', async (value) => {
  const { handle } = record(value, ['handle'])
  const { target } = await sourceTarget(handle)
  try { shell.showItemInFolder(target.path) }
  catch { throw Object.assign(new Error('Could not reveal the source file'), { code: 'SOURCE_REVEAL_FAILED' }) }
  return { status: 'ok' }
}, false)
// Panel exports use a destination selected by the native dialog.
// Run outside the document exclusive lock so an open export save dialog never
// blocks background recovery writes or workspace saves with BUSY.
let productExportActive = false
function registerProductExport(name, action) {
  register(name, async value => {
    const text = desktopText[interfaceLocale]
    if (productExportActive) return { status: 'error', code: 'BUSY', message: text.productExportBusy }
    productExportActive = true
    try { return await action(value, text) }
    finally { productExportActive = false }
  }, false)
}
registerProductExport('export-assets-directory', async (value, text) => {
  const params = record(value, ['entries'])
  let validated
  try { validated = validateAssetDirectoryEntries(params.entries) }
  catch (error) {
    if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
    }
    throw error
  }
  const selection = await fileDialog.showOpenDialog(window, {
    title: text.chooseExportFolder,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
  try {
    const published = await publishAssetsDirectory(selection.filePaths[0], validated)
    return { status: 'ok', count: published.count, displayName: published.displayName }
  } catch (error) {
    if (error?.code === 'PRODUCT_EXPORT_REJECTED') {
      return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
    }
    throw error
  }
})
registerProductExport('export-product-file', async (value, text) => {
  const params = record(value, ['kind', 'filename', 'bytes'])
  const kind = params.kind
  const limit = kind === 'fd' ? Math.min(FD_EXPORT_BYTE_LIMIT, DOCUMENT_BYTE_LIMIT) : undefined
  const suggested = exportDialogName(kind, params.filename)
  const expected = path.extname(suggested).toLowerCase()
  try {
    const admitted = validateProductExport(kind, params.bytes, limit)
    const selection = await fileDialog.showSaveDialog(window, {
      title: text.exportDesign,
      defaultPath: suggested,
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
    applyWindowProgress(window, 0.25)
    try { await publishProductExport(choice, admitted) }
    finally { applyWindowProgress(window, -1) }
    return { status: 'ok', displayName: choice.basename }
  } catch (error) {
    if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
    const message = error.reason === 'exists'
      ? text.exportAppendedExists(expected)
      : text.productExportRejected(kind)
    return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message }
  }
})
registerProductExport('export-pdf-set', async (value, text) => {
  const params = record(value, ['filename', 'files'])
  try {
    const files = validatePdfSet(params.files)
    const selection = await fileDialog.showOpenDialog(window, {
      title: text.choosePdfExportFolder,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
    const displayName = await publishPdfSet(selection.filePaths[0], params.filename, files)
    return { status: 'ok', displayName }
  } catch (error) {
    if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
    return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('pdf') }
  }
})
registerProductExport('export-asset-folder', async (value, text) => {
  const params = record(value, ['filename', 'bytes'])
  try {
    const files = readAssetExportFolder(params.bytes)
    const selection = await fileDialog.showOpenDialog(window, {
      title: text.chooseAssetExportFolder,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (selection.canceled || selection.filePaths.length !== 1) return cancelled()
    const displayName = await publishAssetExportFolder(selection.filePaths[0], params.filename, files)
    return { status: 'ok', displayName }
  } catch (error) {
    if (error?.code !== 'PRODUCT_EXPORT_REJECTED') throw error
    return { status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: text.productExportRejected('assets-zip') }
  }
})
// Single-file native Save dialog for raster/vector/archive exports.
// Validates filename, extension allowlist, size bounds, and writes atomically.
register('save-export-file', async value => {
  const params = record(value, ['defaultName', 'bytes', 'filters'])
  const text = desktopText[interfaceLocale]
  let safeName
  let safeBytes
  let safeFilters
  let byteLimit = undefined
  try {
    safeName = sanitizeDefaultExportName(params.defaultName)
    byteLimit = exportFileByteLimit(safeName.ext, DOCUMENT_BYTE_LIMIT)
    safeBytes = validateExportBytes(params.bytes, byteLimit)
    safeFilters = validateExportFilters(params.filters, safeName.ext, text.exportFileFilter)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      const message = error.reason === 'size' && Number.isSafeInteger(byteLimit)
        ? text.exportTooLargeForLimit(Math.max(1, Math.round(byteLimit / (1024 * 1024))))
        : text.exportSaveRejected
      return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message }
    }
    throw error
  }
  const selection = await fileDialog.showSaveDialog(window, {
    title: text.exportDesign,
    defaultPath: safeName.name,
    filters: safeFilters.filters,
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  })
  if (selection.canceled || !selection.filePath) {
    return { status: 'cancelled', saved: false, cancelled: true }
  }
  let choice
  try {
    choice = normalizeSingleExportChoice(selection.filePath, safeFilters.allowedExtensions, safeName.ext)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      const actual = typeof error?.actual === 'string' ? error.actual : ''
      return {
        status: 'error',
        code: 'EXPORT_SAVE_REJECTED',
        message: error.reason === 'extension'
          ? text.productExportExtension(actual, `.${safeName.ext}`)
          : text.exportSaveRejected,
      }
    }
    throw error
  }
  let writtenPath
  try {
    writtenPath = await publishSingleExportFile(choice, safeBytes)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      const message = error.reason === 'exists'
        ? text.exportAppendedExists(`.${safeName.ext}`)
        : text.exportSaveRejected
      return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message }
    }
    throw error
  }
  const revealToken = rememberExportReveal(writtenPath)
  return { status: 'ok', saved: true, displayName: choice.basename, revealToken }
})
// Controlled Finder / external-app drag-out export via Electron webContents.startDrag.
// Renderer provides validated filenames + bytes; host stages them in a private temp
// directory and never reveals native filesystem paths back to the renderer.
register('export-drag-start', async value => {
  const params = record(value, ['files', 'iconPng'])
  const text = desktopText[interfaceLocale]
  let staged
  let icon
  try {
    icon = buildDragExportIcon(params.iconPng, nativeImage)
    staged = await stageDragExportFiles(app.getPath('temp'), params.files)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
    }
    throw error
  }
  const started = startValidatedExportDrag(window.webContents, staged, icon)
  return { status: 'ok', fileCount: started.fileCount, names: started.names }
}, false)
// Multi-asset native Folder export. Strict filename sanitization, bounded
// file count/total bytes, symlink refusal, overwrite confirmation, atomic writes.
register('save-export-folder', async value => {
  const params = record(value, ['files', 'title'])
  const text = desktopText[interfaceLocale]
  let validated
  try {
    validated = validateFolderExportFiles(params.files)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
    }
    throw error
  }
  const customTitle = typeof params.title === 'string'
    ? params.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)
    : ''
  const selection = await fileDialog.showOpenDialog(window, {
    title: customTitle || text.exportFolderTitle,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (selection.canceled || selection.filePaths.length !== 1) {
    return { status: 'cancelled', saved: false, cancelled: true }
  }
  let inspection
  try {
    inspection = await inspectFolderExportTargets(selection.filePaths[0], validated)
  } catch (error) {
    if (error?.code === 'EXPORT_SAVE_REJECTED') {
      return { status: 'error', code: 'EXPORT_SAVE_REJECTED', message: text.exportSaveRejected }
    }
    throw error
  }
  if (inspection.existingNames.length > 0) {
    const preview = inspection.existingNames.slice(0, 5).join(', ') +
      (inspection.existingNames.length > 5 ? ` (+${inspection.existingNames.length - 5})` : '')
    const answer = await dialog.showMessageBox(window, {
      type: 'warning',
      title: text.exportFolderReplaceTitle,
      message: text.exportFolderReplaceMessage(inspection.existingNames.length),
      detail: text.exportFolderReplaceDetail(preview),
      buttons: [text.cancel, text.replace],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (answer.response !== 1) {
      return { status: 'cancelled', saved: false, cancelled: true }
    }
  }
  let written
  try {
    written = await commitFolderExport(inspection)
  } catch (error) {
    return folderExportFailure(error, text)
  }
  const revealToken = rememberExportReveal(written.targets[0] || written.directory)
  return {
    status: 'ok',
    saved: true,
    count: written.writtenNames.length,
    directoryName: written.directoryName,
    files: written.writtenNames,
    revealToken,
  }
})
register('reveal-export', value => {
  const params = record(value, ['token'])
  const text = desktopText[interfaceLocale]
  if (!validHandle(params.token) || !exportRevealTargets.has(params.token)) {
    return { status: 'error', code: 'UNKNOWN_EXPORT_TOKEN', message: text.unknownExportToken }
  }
  shell.showItemInFolder(exportRevealTargets.get(params.token))
  return { status: 'ok' }
}, false)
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
}, 'recovery')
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
}, 'recovery')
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
      displayName: desktopText[interfaceLocale].recoveredDisplayName(String(restored.name).slice(0, 160)),
      documentJson: publishedDocumentJson(restored),
    }
  }
  return cancelled()
}, 'recovery-dialog')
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
  syncRepresentedFilename(window, '', process.platform)
  return { status: 'ok' }
}, 'recovery')
register(
  'reclaim-memory',
  async () => memoryCleaner.reclaim('manual'),
  false,
)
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
  'close-acknowledge',
  (value) => {
    const notice = record(value, ['requestId', 'state'])
    if (typeof notice.requestId !== 'string' || !['awaiting-user', 'saving'].includes(notice.state)) {
      throw new Error('Invalid close acknowledgement')
    }
    if (!closePending || closeFinalizing || notice.requestId !== closeRequestId) {
      return { accepted: false }
    }
    clearTimeout(closeTimer)
    closeTimer = undefined
    closeAcknowledgedState = notice.state
    return { accepted: true }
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
    closeTimer = undefined
    closeFinalizing = true
    try {
      if (answer.allow && await sketchSessions.beforeWindowClose()) {
        if (!(await commitWorkspaceSwitch())) return { accepted: false }
        permitClose = true
        window.close()
      } else {
        pendingWorkspaceRoot = undefined
        quitRequested = false
        if (parentQuitRequestId) {
          sendPeerLifecycleMessage(process, 'quit-cancelled', parentQuitRequestId)
          parentQuitRequestId = null
        }
        // A rejected Sketch/native approval must also thaw the renderer close fence.
        return { accepted: !answer.allow }
      }
      return { accepted: true }
    } finally { closePending = false; closeFinalizing = false; closeAcknowledgedState = null }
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
    await dialog.showMessageBox(window, { type: 'error', title: desktopText[interfaceLocale].workspaceNotChanged, message: workspaceRootError(error, interfaceLocale).message, buttons: [desktopText[interfaceLocale].keepWorkspace], noLink: true })
    return false
  }
}

async function closeFallback(expectedRequestId = closeRequestId) {
  if (!closePending || closeFinalizing || closeAcknowledgedState || closeRequestId !== expectedRequestId || !window || window.isDestroyed()) return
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
    } else {
      pendingWorkspaceRoot = undefined
      quitRequested = false
      if (parentQuitRequestId) {
        sendPeerLifecycleMessage(process, 'quit-cancelled', parentQuitRequestId)
        parentQuitRequestId = null
      }
    }
  } finally { closePending = false; closeFinalizing = false; closeAcknowledgedState = null }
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
  catch { hostErrors('window-state-restore') }
  if (desktopWindowLayout() && saved?.layout) {
    interfaceMode = saved.layout
    windowLayoutWidths = saved.layoutWidths
  }
  restoreLayoutWidth = false
  const layout = desktopWindowLayout()
  const placement = fitWindowState(saved, screen.getAllDisplays(), screen.getPrimaryDisplay(), {
    layout, preferredWidth: windowLayoutWidths[layout],
  })
  const windowDisplay = selectWindowDisplay(screen, placement.bounds, screen.getPrimaryDisplay())
  if (process.platform === 'win32' || process.platform === 'linux') {
    const display = screen.getDisplayMatching?.(placement.bounds) ?? screen.getPrimaryDisplay()
    latestGpuBudgetDisplay = { viewport: placement.bounds, scaleFactor: display.scaleFactor }
  }
  refreshGpuWorkingBudget(getPowerHost().snapshot())
  permitClose = !!renderCheck; closePending = false; closeRequestId = undefined; dirty = !renderCheck; rendererReady = false
  const isolated = session.fromPartition('persist:forma-desktop')
  if (!sessionConfigured) {
    await configureIsolatedSession({
      isolated,
      appUrl: APP_URL,
      csp: CSP,
      mimeTypes: MIME,
      rendererRoot,
      sharedFontsRoot: app.isPackaged ? process.resourcesPath : assets,
      offlineFontPackRoot: () => path.join(app.getPath('userData'), 'offline-font-pack'),
      isAppResource,
      resourcePath,
      getWindow: () => window,
      getLocale: () => interfaceLocale,
      desktopText,
      dialog: fileDialog,
      renderCheck,
      serveRenderCheck,
      serveSourceBitmap,
      bitmapOwner: owner => largeDocuments.bitmapOwner(owner),
      recoveryDir: () => workspaceRoots.config(workspaceRoots.current).recoveryDir,
      maxArchiveDownloadBytes: exportFileByteLimit('fig', DOCUMENT_BYTE_LIMIT),
      onProtocolFailure: () => { if (smoke) smokeProtocolFailures++ },
    })
    sessionConfigured = true
  }
  const brandIcon = path.resolve(here, '../assets/branding', process.platform === 'win32' ? 'futureox-desgin.ico' : process.platform === 'darwin' ? 'futureox-desgin-macos.png' : 'futureox-desgin.png')
  applyMacDockIcon(brandIcon, { app, nativeImage, isPackaged: app.isPackaged })
  window = new BrowserWindow({
    icon: brandIcon,
    ...placement.bounds,
    minWidth: placement.minWidth,
    minHeight: placement.minHeight,
    title: applicationName,
    show: false,
    backgroundColor: windowBackgroundColor(nativeTheme),
    // The editor draws its own top bar; hide the OS native menu bar on Windows
    // and Linux (#2962) instead of rendering a permanent second menu row above
    // the app-owned Figma/Sketch chrome. Windows keeps the native menu reachable
    // with Alt (#2023). Linux disables auto-hide so Alt cannot reveal the native
    // menu; the renderer draws its own app-owned top menu bar instead (#3399).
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
    // tabbingIdentifier enables native macOS window tab grouping.
    ...macWindowOptions(process.platform),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      additionalArguments: [
        ...(explicitInterfaceLocale ? [`--core-interface-locale=${interfaceLocale}`] : []),
        `--core-document-memory-bytes=${DOCUMENT_MEMORY_BYTES}`, ...(hostDiskBudget === undefined ? [] : [`--core-host-disk-available-bytes=${hostDiskBudget.availableBytes}`, `--core-host-disk-total-bytes=${hostDiskBudget.totalBytes}`]),
        `--core-cpu-tile-workers=${desktopMemoryPolicy.cpuTileWorkers}`,
        ...(cpuOnly ? ['--core-cpu-only'] : []),
        ...(gpuPreference === undefined || cpuOnly ? [] : [`--core-gpu-adapter-preference=${gpuPreference}`]),
        ...(hdrDisplay ? ['--desktop-hdr-display'] : []),
        ...(displayDither ? ['--desktop-display-dither'] : []),
        ...displayCapabilityArguments(windowDisplay),
        ...displayFrequencyArgument(windowDisplay),
        ...(tileFrameBudgetMs === undefined ? [] : [`--core-tile-frame-budget-ms=${tileFrameBudgetMs}`]),
        ...displayProbeArguments(displayProbe),
        ...(gpuWorkingBudgetMiB === undefined ? [] : [`--core-gpu-working-budget-mib=${gpuWorkingBudgetMiB}`]), ...(gpuBudgetMaxMiB > 4096 ? [`--core-gpu-budget-max-mib=${gpuBudgetMaxMiB}`] : []),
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
      // Cache renderer bytecode from the first app-owned load instead of
      // waiting for Blink's script-hotness heuristic.
      v8CacheOptions: 'bypassHeatCheck',
      webviewTag: false,
      navigateOnDragDrop: false,
      // Isolated validation must not inherit occlusion-based timer throttling
      // when the operator reads the report in another app. Product policy stays unchanged.
      backgroundThrottling: !renderCheck && !smoke && !inactiveAcceptance,
      spellcheck: false,
    },
  })
  const ownedWindow = window
  ownedWindow.on('focus', () => { if (window === ownedWindow) refreshEditorMenu(true) })
  ownedWindow.on('blur', () => { if (window === ownedWindow) refreshEditorMenu(false) })
  // Moving across displays must not clamp the in-progress drag back to its origin.
  ownedWindow.on('move', () => constrainEditorWindow(ownedWindow, { fitBounds: false }))
  for (const event of ['unmaximize', 'leave-full-screen'])
    ownedWindow.on(event, () => constrainEditorWindow(ownedWindow))
  const refresh = windowRefresh = watchWindowDisplayFrequency(ownedWindow, screen, powerMonitor, windowDisplay)
  petHost?.attachEditor(ownedWindow)
  detachMemoryWindow()
  detachMemoryWindow = memoryCleaner.attachWindow(ownedWindow)
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'])
    window.on(event, () => { clearTimeout(windowStateTimer); windowStateTimer = setTimeout(() => void saveWindowState(ownedWindow), 200) })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const memoryGovernor = startDesktopMemoryGovernor(app, ownedWindow, desktopMemoryPolicy, transferBudget, largeDocuments)

  // Only forward explicitly opted-in, allowlist-sanitized render diagnostic records.
  window.webContents.on('console-message', (_event, _level, message) => {
    if (!renderDiagnosticsEnabled || typeof message !== 'string' || !message.startsWith(PREFIX) || message.length >= 262144) return
    try {
      const value = JSON.parse(message.slice(PREFIX.length))
      if (value.batch) {
        const batch = sanitizeBatch(value.batch)
        if (batch.length) console.log(PREFIX + JSON.stringify({ batch }))
      } else {
        const record = sanitizeRecord(value)
        if (record) console.log(PREFIX + JSON.stringify(record))
      }
    } catch {}
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    terminalDiagnostics.record('renderer-exit',{exitCode:details.exitCode,reasonCode:processExitReason(details.reason),quitRequested,permitClose})
    terminalDiagnostics.flush()
  })
  window.webContents.on('before-input-event', (event, input) => {
    forwardNativeEditorShortcut(event, input, {
      platform: process.platform, interfaceMode, figmaKeyboardLayout, recordingShortcut: shortcutRecording, shortcutOverrides, sendCommand,
      setIgnoreMenuShortcuts: (ignore) => ownedWindow.webContents.setIgnoreMenuShortcuts(ignore),
    })
  })
  window.webContents.on('context-menu', (_event, params) => {
    if (!params?.isEditable || ownedWindow.isDestroyed()) return
    const en = interfaceLocale === 'en'
    const editFlags = params.editFlags ?? {}
    const template = []
    if (typeof params.misspelledWord === 'string' && params.misspelledWord.length > 0) {
      const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions.slice(0, 6) : []
      for (const suggestion of suggestions) {
        if (typeof suggestion !== 'string' || !suggestion.length) continue
        template.push({
          label: suggestion,
          click: () => {
            if (!ownedWindow.isDestroyed()) ownedWindow.webContents.replaceMisspelling?.(suggestion)
          },
        })
      }
      template.push({
        label: en ? 'Add to Dictionary' : '添加到词典',
        click: () => {
          if (!ownedWindow.isDestroyed()) ownedWindow.webContents.session?.addWordToSpellCheckerDictionary?.(params.misspelledWord)
        },
      })
      template.push({ type: 'separator' })
    }
    template.push(
      { role: 'undo', label: en ? 'Undo' : '撤销', enabled: editFlags.canUndo ?? true },
      { role: 'redo', label: en ? 'Redo' : '重做', enabled: editFlags.canRedo ?? true },
      { type: 'separator' },
      { role: 'cut', label: en ? 'Cut' : '剪切', enabled: editFlags.canCut ?? true },
      { role: 'copy', label: en ? 'Copy' : '复制', enabled: editFlags.canCopy ?? true },
      { role: 'paste', label: en ? 'Paste' : '粘贴', enabled: editFlags.canPaste ?? true },
      { role: 'delete', label: en ? 'Delete' : '删除', enabled: editFlags.canDelete ?? true },
      { type: 'separator' },
      { role: 'selectAll', label: en ? 'Select All' : '全选', enabled: editFlags.canSelectAll ?? true },
    )
    Menu.buildFromTemplate(template).popup({ window: ownedWindow })
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      clearEditorMenuState()
      applyWindowProgress(ownedWindow, -1)
      prototypeWindow.close()
      assistantWindow.close()
      void automationBridge.close()
    }
  })
  let oomRecoveryPrompted = false
  window.webContents.on('render-process-gone', (_event, details) => {
    clearEditorMenuState()
    applyWindowProgress(ownedWindow, -1)
    prototypeWindow.close()
    assistantWindow.close()
    void automationBridge.close()
    pluginHost.clearStorage()
    dirty = true
    if (closePending && !closeFinalizing) {
      closeAcknowledgedState = null
      clearTimeout(closeTimer)
      closeTimer = undefined
      void closeFallback(closeRequestId)
      return
    }
    if (!details || details.reason !== 'oom' || oomRecoveryPrompted || quitRequested || permitClose ||
        smoke || inactiveAcceptance || renderCheck) return
    oomRecoveryPrompted = true
    const text = desktopText[interfaceLocale]
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: [text.reload, text.closeWindow], defaultId: 0, cancelId: 1, noLink: true,
      message: text.rendererOutOfMemoryMessage, detail: text.rendererOutOfMemoryDetail,
      title: text.rendererOutOfMemoryTitle,
    })
    if (choice === 0) window.webContents.reload()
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
    closeAcknowledgedState = null
    const requestId = randomUUID()
    closeRequestId = requestId
    tabCloseRequestId = intent === 'tab' ? requestId : undefined
    ownedWindow.webContents.send('design-desktop:close-request',
      intent === 'tab' ? { requestId, intent } : { requestId })
    closeTimer = setTimeout(() => void closeFallback(requestId), 20_000)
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
        warn: () => hostErrors('session-end-state'),
      })
    })
  }
  window.on('closed', () => {
    refresh.detach()
    if (windowRefresh === refresh) windowRefresh = undefined
    memoryGovernor.stop()
    prototypeWindow.close()
    assistantWindow.close()
    designAi.dispose()
    designAgent.dispose()
    externalMcp.dispose()
    pluginHost.onWindowClosed()
    petHost?.detachEditor(ownedWindow)
    clearTimeout(closeTimer)
    closeTimer = undefined
    closeAcknowledgedState = null
    pendingParentMergeId = null
    approvedMergeRequestId = null
    clearTimeout(windowStateTimer)
    window = undefined
    rendererReady = false
    clearEditorMenuState()
    pendingCommands.length = 0
    activeHandle = undefined
    const openGrantHandles = [...grants.keys()]
    recoveryGrants.clear(); recoveredSources.clear()
    recoveryId = randomUUID()
    detachMemoryWindow()
    detachMemoryWindow = () => {}
    const releaseWindowWorkspaceLease = async () => {
      if (!backend || backend.stopped) return
      let leaseTimer
      try {
        await Promise.race([
          backend.request('workspace.leave', { id: localSessionId }),
          new Promise((_, reject) => {
            leaseTimer = setTimeout(() => reject(new Error('Window lease cleanup timed out')), 1500)
            leaseTimer.unref?.()
          }),
        ])
      } catch {
        /* sidecar shutdown or lease TTL still cleans up */
      } finally {
        clearTimeout(leaseTimer)
      }
    }
    windowCleanup = Promise.all([
      Promise.all(openGrantHandles.map(handle => releaseGrant(handle))),
      releaseWindowWorkspaceLease(),
      directoryGrants.clear(),
      closeNativeRender(),
      closeNativePreparation(),
      automationBridge.close(),
      memoryCleaner.onWindowClosed(),
    ])
    if (process.platform !== 'darwin' || quitRequested) void shutdown()
  })
  rebuildApplicationMenu = (focused = window?.isFocused?.() === true) => {
    const sketchMenu = interfaceMode === 'sketch'
    const figmaMenu = interfaceMode === 'figma'
    const recentItems = process.platform === 'darwin' ? [] : recentDocuments.list()
    const sketchPathAction = sketchMenu ? sketchPathActionForMenu(focused) : 'none'
    const viewMenu = buildViewMenu({
      platform: process.platform,
      guiTest,
      captureGuiScreenshot: async () => {
        const screenshot = path.join(app.getPath('userData'), 'desktop-gui-test.png')
        try {
          await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
          console.log(`DESKTOP_GUI_SCREENSHOT ${screenshot}`)
        } catch {
          hostErrors('gui-screenshot')
        }
      },
      figmaMenu,
      sketchMenu,
      sketchView,
      figmaPropertyLabels,
      figmaReview,
      guidesLocked,
      appearance: appearanceState().themeSource,
      sendCommand,
    })
    const menu = Menu.buildFromTemplate(buildApplicationMenuTemplate({
      platform: process.platform,
      interfaceMode,
      interfaceLocale,
      figmaKeyboardLayout,
      sketchMenu,
      figmaMenu,
      sketchView,
      pendingFiles,
      recentItems,
      recentItemLabel: filePath => recentMenuItemLabel(filePath, recentItems, process.platform),
      onOpenRecent: filePath => { enqueueNativeFile(filePath) },
      onClearRecent: () => { clearRecentDocuments() },
      editHistory,
      sketchLibrarySwap,
      sketchPrototypeMenu,
      sketchLibraryEdit,
      sketchFrameOrder,
      sketchSmartLayoutPause,
      sketchPathAction,
      sketchThumbnailChecked,
      sketchStackState,
      sketchSharedStyleState,
      viewMenu,
      localPlugins: pluginHost.getLocalPlugins(),
      launchDeclaredPlugin: pluginHost.launchDeclaredPlugin,
      automationMenu: automationBridge.menu,
      sendCommand,
      openFromFileMenu,
      reportWindowError,
      onCloseTab: (focusedWindow) => {
        if (focusedWindow === ownedWindow && rendererReady && !permitClose) requestRendererClose('tab')
        else focusedWindow?.close()
      },
      onCloseWindow: (focusedWindow) => {
        if (focusedWindow === ownedWindow && rendererReady && !permitClose) requestRendererClose()
        else focusedWindow?.close()
      },
    }))
    installedSketchPathAction = sketchPathAction
    editorMenuItems = indexEditorMenuItems(menu)
    refreshEditorMenu(focused)
    const applied = Menu.setApplicationMenu(menu)
    if (process.platform === 'linux' && window && !window.isDestroyed()) {
      // Keep the application menu for its accelerators, but never let the
      // hidden native GTK menu bar return on Alt (#3399).
      window.setAutoHideMenuBar?.(false)
      window.setMenuBarVisibility?.(false)
    }
    return applied
  }
  if (process.platform === 'linux') {
    window.setAutoHideMenuBar?.(false)
    window.setMenuBarVisibility?.(false)
  }
  rebuildApplicationMenu()
  await window.loadURL(renderCheck?.url || APP_URL)
  window.webContents.setZoomFactor(1)
  return window
}

// Chromium's ProcessSingleton aborts on socket(AF_UNIX) EPERM before the window
// opens, so probe AF_UNIX first and run without the lock where the host refuses it.
const singleInstanceTransport = process.platform === 'linux' ? await probeUnixDomainSocket({ platform: process.platform }) : { available: true }
if (!singleInstanceTransport.available) hostErrors('single-instance-lock')
if (singleInstanceTransport.available && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, argv = []) => {
    for (const value of launchFilesFromArgv(argv, process.platform)) enqueueNativeFile(value)
    for (const link of deepLinksFromArgv(argv)) enqueueDeepLink(link)
    const jumpCommand = process.platform === 'win32' ? jumpListCommandFromArgv(argv) : undefined
    if (hostReady) {
      void createWindow().then(() => {
        if (jumpCommand) sendCommand(jumpCommand)
        flushPendingDeepLinks()
      }).catch(reportWindowError)
    } else if (jumpCommand) {
      pendingCommands.push(jumpCommand)
    }
  })
  app.on('activate', () => { if (hostReady && !quitRequested) void createWindow().catch(reportWindowError) })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || quitRequested || peerWindowId !== undefined) void shutdown() })
  app.on('before-quit', (event) => {
    if (shutdownComplete) return
    event.preventDefault()
    if (childrenQuitPending) return
    quitRequested = true
    const closePrimary = () => {
      if (window && !window.isDestroyed()) window.close()
      else if (windowOpening) void windowOpening.then(() => (window && !window.isDestroyed() ? window.close() : shutdown()), () => shutdown())
      else void shutdown()
    }
    if (peerWindowId === undefined && localChildren.size > 0) {
      childrenQuitPending = true
      void requestPeerChildrenQuit(localChildren)
        .then(result => {
          childrenQuitPending = false
          if (result.cancelled) {
            quitRequested = false
            return
          }
          closePrimary()
        })
        .catch(() => {
          childrenQuitPending = false
          quitRequested = false
        })
      return
    }
    closePrimary()
  })
  app
    .whenReady()
    .then(async () => {
      let savedLocale = await readInterfaceLocale(localePreferencePath())
      if (!savedLocale) {
        try {
          const legacyLocale = (await readFile(path.join(sharedProfileRoot, 'interface-locale.txt'), 'utf8')).trim()
          if (legacyLocale === 'en' || legacyLocale === 'zh-CN') savedLocale = legacyLocale
        } catch { /* A missing preference file keeps the detected locale. */ }
      }
      if (savedLocale) {
        interfaceLocale = savedLocale
        explicitInterfaceLocale = true
      } else if (!explicitInterfaceLocale) {
        interfaceLocale = detectSystemLocale(app, interfaceLocale)
      }
      await recentDocuments.load()
      let verifiedBackend
      if (peerWindowId === undefined) {
        if (!smoke && !guiTest && !renderCheck && typeof app.setAsDefaultProtocolClient === 'function') {
          try { app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME) } catch { /* OS registration is best-effort in unpackaged dev runs. */ }
        }
        const selected = await workspaceRoots.startup({
          isolated: !!desktopProfile || !!renderCheck,
          openStores: async (config, signal) => {
            const candidate = await createSessionBackend(config)
            try { await checkWorkspaceBackend(candidate, signal) }
            catch (error) { await stopCandidate(candidate); throw error }
            verifiedBackend = candidate
            return async () => { verifiedBackend = undefined; await stopCandidate(candidate) }
          },
        })
        if (!selected) { shutdownComplete = true; app.quit(); return }
        // Own the accepted sidecar before later startup steps can fail.
        backend = verifiedBackend
        workspaceRoot = selected.storagePath
        sweepOrphanedLocalWindowProfiles(workspaceRoot)
      } else {
        // The spawning native host supplied this root. Peers cannot change it or
        // persist the main profile's selection, and keep their own Electron profile.
        await workspaceRoots.attachPeer(workspaceRoot)
        workspaceRoot = workspaceRoots.current.storagePath
      }
      const config = workspaceRoots.config(workspaceRoots.current)
      const { recoveryDir, workspaceDb } = config
      workspaceCacheScope = createHash('sha256').update(workspaceDb).digest('hex')
      await mkdir(recoveryDir, { recursive: true, mode: 0o700 })
      backend ??= await createSessionBackend(config)
      const backendCheck = verifiedBackend ? null : checkWorkspaceBackend(backend).then(() => null, error => error)
      hostReady = true
      const constrainWindow = () => constrainEditorWindow(window)
      screen.on('display-removed', constrainWindow)
      screen.on('display-metrics-changed', constrainWindow)
      nativeTheme?.on?.('updated', () => {
        broadcastAppearance()
      })
      refreshWindowsJumpList()
      await createWindow()
      if (pendingFiles.length) sendCommand('openPending')
      let pluginLoadPromise
      if (!quitRequested) pluginLoadPromise = pluginHost.loadDeclaredPlugins().catch(() => hostErrors('plugin-scan'))
      activePluginLoadPromise = pluginLoadPromise
      if (!quitRequested && !smoke && !renderCheck) {
        void externalMcp.autoConnectSaved().catch(() => hostErrors('external-mcp-autoconnect'))
      }
      if (process.platform === 'linux' && !quitRequested && !smoke && !renderCheck) {
        void ensureLinuxFdMimeRegistered().catch(() => hostErrors('linux-mime-register'))
      }
      reportPendingOverflow()
      const startupError = await backendCheck
      if (startupError)
        await dialog.showMessageBox(window, {
          type: 'error',
          title: desktopText[interfaceLocale].backendUnavailableTitle,
          message:
            desktopText[interfaceLocale].backendUnavailableMessage,
          // A store-open failure carries a canonical workspace/catalog code;
          // surface its bounded user message instead of the generic hint.
          detail: typeof startupError?.code === 'string' && /^(?:WORKSPACE_|CATALOG_)/.test(startupError.code)
            ? resultError(startupError, interfaceLocale).message
            : desktopText[interfaceLocale].backendUnavailableDetail,
        })
      if (smoke) await runSmoke()
    })
    .catch(async () => {
      hostErrors('startup')
      pluginHost.closeWatcher()
      await backend?.stop()
      await sqliteCodec.close()
      if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
      app.exit(1)
    })
}

let activePluginLoadPromise
async function shutdown() {
  if (!shutdownPromise)
    shutdownPromise = (async () => {
      await activePluginLoadPromise
      pluginHost.closeWatcher()
      petHost?.dispose()
      powerHost?.dispose()
      await automationBridge.close()
      await windowStateWrites
      await localeStateWrites
      await recentDocuments.flush()
      await windowCleanup
      await closeNativeRender()
      await closeNativePreparation()
      await memoryCleaner.dispose()
      sourceWatch?.close()
      await Promise.all([...grants.keys()].map(handle => releaseGrant(handle)))
      let leaseTimer
      if(backend)try{await Promise.race([backend.request('workspace.leave',{id:localSessionId}),new Promise((_,reject)=>{leaseTimer=setTimeout(()=>reject(new Error('Local lease cleanup timed out')),3000)})])}catch{hostErrors('workspace-leave')}finally{clearTimeout(leaseTimer)}
      if (backend && !(await backend.stop()))
        hostErrors('shutdown')
      // Detached peer windows own independent save/close flows and clean up their
      // own profiles on exit; never force-kill unsaved child windows here.
      await sqliteCodec.close()
      await directoryGrants.clear()
      grants.clear()
      recoveryGrants.clear()
      recoveredSources.clear()
      if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
      else sweepOrphanedLocalWindowProfiles(workspaceRoot)
      shutdownComplete = true
      app.quit()
    })()
  return shutdownPromise
}

async function runSmoke() {
  return runDesktopSmoke({
    app,
    window,
    backend,
    smokeProtocolFailures,
    onFinish: () => {
      quitRequested = true
      permitClose = true
      window.close()
    },
  })
}
