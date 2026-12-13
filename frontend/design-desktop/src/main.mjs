import { desktopText, localizeNativeMenu } from './native-locale.mjs'
import { buildFigmaSecondaryMenus, buildSketchMenus, buildSketchSelectSubmenu, buildTrailingMenus, buildViewMenu, editorMenuCommands, indexEditorMenuItems } from './application-menu.mjs'
import { configureIsolatedSession } from './isolated-session.mjs'
import { appUserModelId, desktopProductName } from './app-identity.mjs'
import { ensureLinuxFdMimeRegistered, pendingNativeFileMenuLabel } from './linux-mime.mjs'
import { jumpListCommandFromArgv, windowBackgroundColor, windowsJumpListTasks } from './windows-shell.mjs'
import { createDesignAiHost } from './design-ai.mjs'
import { createDesignAgentHost, resolveDesignAgentBinary } from './design-agent-host.mjs'
import { createExternalMcpHost } from './external-mcp-host.mjs'
import { createDesignSkillsHost } from './skills-host.mjs'
import { createDesignMemoryHost } from './memory-host.mjs'
import { createDesignKnowledgeHost } from './knowledge-host.mjs'
import { createCloudCollaboration, setCloudPresentationLocale } from './cloud-collaboration.mjs'
import { createRenderDiagnostics, sanitizeRecord, sanitizeBatch, PREFIX } from './render-terminal-diagnostics.mjs'
import { createPetHost } from './pet/host.mjs'
import { diagnosticFileAdapter } from './diagnostic-file.mjs'
import { crossPlatformAccelerator, forwardNativeEditorShortcut, nativeSettingsAccelerator } from './keyboard-shortcuts.mjs'
import { registerAutomationBridge } from './automation-bridge.mjs'
import { desktopMcpClientConfig, startDesktopFigmaMcp } from './figma-mcp-host.mjs'
import { SketchSessionHost } from './sketch-session.mjs'
import { closeSourceBitmapSampler, serveSourceBitmap } from './source-bitmap.mjs'
import { createElectronMemoryCleaner } from './memory-cleanup.mjs'
import { LargeDocumentHost } from './large-document.mjs'
import { publishedDocumentJson } from './document-json.mjs'
import { assertIndependentExport } from './independent-export.mjs'
import { launchFilesFromArgv, resolveAcceptanceProfile, selectDesktopProfile } from './release-launch.mjs'
import {
  cleanupLocalWindowProfile,
  createLocalWindowProfile,
  resolvePrimaryUserDataProfile,
  seedLocalWindowProfile,
  sweepOrphanedLocalWindowProfiles,
} from './local-window-profile.mjs'
import { DEEP_LINK_SCHEME, deepLinksFromArgv, parseDeepLinkUrl } from './deep-link.mjs'
import { parsePeerLifecycleMessage, requestPeerChildrenQuit, sendPeerLifecycleMessage } from './local-peer-lifecycle.mjs'
import { readDesignClipboard, writeDesignClipboard } from './clipboard.mjs'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess } from 'electron'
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
  FD_EXPORT_BYTE_LIMIT,
  exportDialogName,
  normalizeExportChoice,
  publishAssetExportFolder,
  publishPdfSet,
  publishProductExport,
  validatePdfSet,
  readAssetExportFolder,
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
import { createPowerHost } from './power-policy.mjs'
import { createMemoryGovernor, selectMemoryGovernorPolicy } from './memory-policy.mjs'
import { rendererJsFlags, selectRendererMaxOldSpaceMb } from './renderer-memory-policy.mjs'
import {
  applyWindowsShaderCacheFeatures,
  gpuPreferenceSwitches,
  selectGpuColdStartFallbackMs,
  selectGpuColdStartPrograms,
  selectGpuColdStartReference,
  selectGpuPreference,
  selectNativeRenderTimeoutMs,
} from './gpu-preference.mjs'
import { displayCapabilityArguments, displayFrequencyArgument, selectDisplayDither, selectDisplayFrequencyHz, selectHdrDisplay } from './display-policy.mjs'
import { selectTileFrameBudgetMs } from './tile-frame-budget.mjs'
import { createPluginCatalogWatcher, createPluginDirectoryHost, scanDeclaredPlugins } from './plugin-package.mjs'
import { createPluginStorageHost } from './plugin-storage-host.mjs'
import { compilePluginTypeScript } from './plugin-source.mjs'
import sketchPrototypeMenu from './sketch-prototype-menu.json' with { type: 'json' }
import { createPrototypeWindow } from './prototype-window.mjs'
import { createPluginUiHost } from './plugin-ui.mjs'
import { createLocalCursorChat, validCursorChatText } from './local-cursor-chat.mjs'

let interfaceLocale = 'zh-CN'
let interfaceMode = 'figma'
let editHistory = { canUndo: false, canRedo: false, undoLabel: undefined, redoLabel: undefined }
let sketchSmartLayoutPause = null
let sketchLibrarySwap = 'none'
let sketchLibraryEdit = 'none'
let sketchView = { commandBar:'Mod+K', selection:true, highlight:true, guides:true, comments:true, resolved:false, prototyping:false, renameFormat:false,
  grid:false, rulers:false, layout:false, minimap:false }
let sketchFrameOrder='ltr'
let figmaReview = { comments: true, annotations: true }
let figmaKeyboardLayout = 'us-qwerty'
let figmaPropertyLabels = false
let rebuildApplicationMenu = () => {}
let editorMenuState
let editorMenuItems = []
let installedSketchPathAction = 'none'

function sketchPathActionForMenu(focused) {
  return focused && rendererReady && editorMenuState?.mode === 'sketch' ? editorMenuState.sketchPathAction : 'none'
}

function refreshEditorMenu(focused = window?.isFocused?.() === true) {
  if (process.platform !== 'darwin') return
  if (interfaceMode === 'sketch' && installedSketchPathAction !== sketchPathActionForMenu(focused) &&
      window && !window.isDestroyed()) {
    rebuildApplicationMenu(focused)
    return
  }
  const enabled = focused && rendererReady && editorMenuState?.mode === interfaceMode
    ? editorMenuState.enabled : undefined
  for (const { item, command } of editorMenuItems) {
    const available = enabled?.[command] === true
    if (item.enabled !== available) item.enabled = available
  }
}

function clearEditorMenuState() {
  editorMenuState = undefined
  refreshEditorMenu(false)
}
// Assigned by createWindow; the display-metrics listener in whenReady calls it
// so a same-display refresh-rate change also re-reports the window's budget.
let pushEditorDisplayFrequency = () => {}

const renderDiagnosticsEnabled = !app.isPackaged && ['1','detail'].includes(process.env.CORE_RENDER_DIAGNOSTICS)
const terminalDiagnostics=createRenderDiagnostics({enabled:renderDiagnosticsEnabled,source:'host',session:Math.floor(Math.random()*1e12),sink:record=>console.log(PREFIX+JSON.stringify(record))})
const smoke = process.argv.includes('--desktop-smoke')
const cpuOnly = process.argv.includes('--core-cpu-only') || smoke
if (smoke && process.platform === 'darwin') app.setActivationPolicy('accessory')
const gpuBudgetSetting = process.env.CORE_GPU_WORKING_BUDGET_MIB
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
  documentMemoryBytes: DOCUMENT_MEMORY_BYTES,
  configured: process.env.CORE_DESKTOP_MEMORY_BUDGET_MIB,
})
const guiTest = process.argv.includes('--desktop-gui-test')
// Manual/native UI validation uses its own catalog/recovery without running
// the scripted GUI test menu or touching a developer's regular profile.
const isolatedProfile = process.argv.includes('--desktop-isolated-profile')
const renderCheck = renderCheckConfig(process.argv, app.isPackaged)
const gpuPreference = selectGpuPreference(process.env.CORE_GPU_PREFERENCE)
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
  profileRoot: app.getPath('userData'), dialog, getWindow: () => window, locale: () => interfaceLocale,
  canSwitch: () => peerWindowId === undefined && localChildren.size === 0 && pendingPeerLaunches === 0,
  probe: async ({ recoveryDir, catalogDb, workspaceDb }, signal) => {
    const candidate = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, sqliteCodec, startupTimeoutMs: signal ? 150_000 : 0 })
    // This process belongs exclusively to the probe. Never interrupt the
    // running editor backend or automatically retry an in-flight mutation.
    const cancel = () => candidate.fail(Object.assign(new Error('Workspace check cancelled'), { code: 'WORKSPACE_PROBE_CANCELLED' }))
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const health = await candidate.request('health')
      if (health.protocolVersion !== 1 || health.documentCapacity?.memoryBytes !== DOCUMENT_MEMORY_BYTES || health.documentTransferVersion !== 1) throw new Error('Backend protocol mismatch')
      // Health alone succeeds when either SQLite store failed to open.
      await candidate.request('workspace.list', {})
      await candidate.request('catalog.list', {})
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (!(await candidate.stop())) throw Object.assign(new Error('Candidate backend did not stop'), { code: 'WORKSPACE_ROOT_BUSY' })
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
let detachMemoryWindow = () => {}
const memoryCleaner = createElectronMemoryCleaner({
  getWindow: () => window,
  getSession: () => { try { return session?.fromPartition?.('persist:forma-desktop') } catch { return undefined } },
  closeSourceBitmapSampler,
  trimLargeDocuments: () => largeDocuments.clearRememberedScenes(),
  disposeLargeDocuments: () => largeDocuments.dispose(),
  disposeSketchSessions: () => sketchSessions.dispose(),
  notifyRenderer: () => sendCommand('reclaim-memory'),
  powerMonitor,
})
let dirty = true
let permitClose = false
let closePending = false
let closeFinalizing = false
let closeAcknowledgedState = null
let closeRequestId
let closeTimer
let parentQuitRequestId = null
let childrenQuitPending = false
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
const pendingDeepLinks = []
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
const openDesignFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'svg', 'svgz', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'svg', 'svgz', 'pdf', 'json'] },
]
let sketchInspectionEpoch = 0

function grant(filePath, hash, directoryHandle, pendingPath, sourcePath = filePath) {
  const handle = randomUUID()
  // Bound retained grants; old renderer capabilities are not accepted forever.
  // The bound must exceed a realistic workspace of open disk documents: open
  // tabs keep their save capability for the whole session. The entries hold
  // only a path/hash, so a wide bound is cheap; the active handle is never
  // evicted.
  if (grants.size >= 256) {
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
async function sourceTarget(handle) {
  const target = validHandle(handle) && grants.get(handle)
  if (!target?.accepted) throw Object.assign(new Error('No accepted source file'), { code: 'SOURCE_UNAVAILABLE' })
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
function noteRecent(filePath) {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try { app.addRecentDocument(filePath) } catch (error) { console.warn('Could not update recent documents:', error.message) }
  }
}
function enqueueNativeFile(filePath) {
  let format
  try { format = formatForNativePath(filePath) } catch { return false }
  if (format !== 'fd' && !IMPORT_DESIGN_EXTENSIONS.has(`.${format}`)) return false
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
  if (pendingDeepLinks.some(item => item.documentId === link.documentId && item.nodeId === link.nodeId)) return true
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
app.on('open-url', (event, rawUrl) => { event.preventDefault(); enqueueDeepLink(rawUrl) })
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
    return Promise.resolve(resultError({ code: 'BUSY' }))
  }
  let state = operationLanes.get(lane)
  if (!state) { state = { tail: Promise.resolve(), depth: 0 }; operationLanes.set(lane, state) }
  if (state.depth >= LANE_QUEUE_LIMIT) return Promise.resolve(resultError({ code: 'BUSY' }))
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
    return resultError(error)
  }
}
function register(name, action, exclusiveOperation = true) {
  ipcMain.handle(`design-desktop:${name}`, async (event, value) => {
    assertSender(event, window)
    if (exclusiveOperation === false) {
      try { return await action(value) } catch (error) { return resultError(error) }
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
const cloud = createCloudCollaboration({
  root: () => app.getPath('userData'),
  safeStorage,
  documentLimit: DOCUMENT_BYTE_LIMIT,
  findLocalMutation: async (id, mutationId) =>
    (await backend.request('workspace.mutationRevision', { id, mutationId })).revision,
})
registerMethods('cloud', cloud, [
  ['status', 'status', true], 'configure', 'request', 'cancel',
  ['read-cursor', 'readCursor'], ['write-cursor', 'writeCursor'],
])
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
registerMethods('external-mcp', externalMcp, [
  ['list', 'list', true], 'upsert', ['import-json', 'importJson'], 'remove',
  ['set-trust', 'setTrust'], 'connect', 'disconnect', 'call',
])
const designSkills = createDesignSkillsHost({
  skillsDir: () => path.join(app.getPath('userData'), 'design-skills'),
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
register('set-interface-locale', async value => {
  if (value !== 'en' && value !== 'zh-CN') throw new TypeError('Unsupported interface locale')
  interfaceLocale = value
  setCloudPresentationLocale(value)
  try { await writeFile(path.join(sharedProfileRoot, 'interface-locale.txt'), value, 'utf8') } catch { /* The in-memory locale still applies to this session. */ }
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
  if (hostReady) rebuildApplicationMenu()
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
  const optionalBooleans = ['prototyping', 'renameFormat', 'grid', 'rulers', 'layout', 'minimap']
  if (!value || typeof value.commandBar !== 'string' ||
      !/^Mod[+](?:Ctrl[+])?(?:Alt[+])?(?:Shift[+])?[A-Z]$/.test(value.commandBar) ||
      !requiredBooleans.every(key => typeof value[key] === 'boolean') ||
      !optionalBooleans.every(key => value[key] === undefined || typeof value[key] === 'boolean'))
    throw new TypeError('Unsupported Sketch view options')
  const librarySwap = value.librarySwap ?? 'none'
  if (!['none','all','selection'].includes(librarySwap)) throw new TypeError('Unsupported library scope')
  const libraryEdit = value.libraryEdit ?? 'none'
  if (!['none','available','unavailable'].includes(libraryEdit)) throw new TypeError('Unsupported library state')
  const frameOrder = value.frameOrder === undefined ? 'ltr' : value.frameOrder
  if (!['ltr','rtl'].includes(frameOrder)) throw new TypeError('Unsupported Sketch frame order')
  const prototyping = value.prototyping ?? sketchView.prototyping
  const nextView = {
    renameFormat: value.renameFormat ?? false,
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
  }
  if (sketchFrameOrder !== frameOrder || sketchLibraryEdit !== libraryEdit || sketchLibrarySwap !== librarySwap || Object.keys(sketchView).some(key => nextView[key] !== sketchView[key])) {
    sketchFrameOrder = frameOrder
    sketchLibrarySwap = librarySwap
    sketchLibraryEdit = libraryEdit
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
  if (value !== 'us-qwerty' && value !== 'de-qwertz') throw new TypeError('Unsupported Figma keyboard layout')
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
// Host-owned AC/battery state for render budgets. Only powerMonitor (trusted
// main process) feeds it; the switch and the state never come from renderers.
// Electron exposes powerMonitor only after `ready`, so the host is created on
// the first renderer handshake instead of at module evaluation.
let powerHost
function getPowerHost() {
  powerHost ??= createPowerHost({
    powerMonitor,
    policy: process.env.CORE_POWER_POLICY,
    send: value => { if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:power-state', value) },
  })
  return powerHost
}
register('power-state', () => getPowerHost().snapshot(), false)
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
    const profile = sharedProfileRoot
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
register('plugins-ui-resize', async value => {
  const { width, height } = record(value, ['width', 'height'])
  if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error('Plugin UI size must be finite')
  pluginUi?.resize(width, height)
  return { status: 'ok' }
}, false)
register('plugins-ui-visible', async value => {
  const { visible } = record(value, ['visible'])
  if (typeof visible !== 'boolean') throw new Error('Plugin UI visibility must be boolean')
  pluginUi?.setVisible(visible)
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
  refreshEditorMenu()
  for (const command of pendingCommands.splice(0)) sendCommand(command)
  flushPluginLaunch()
  flushPendingDeepLinks()
  // The renderer pulls the power snapshot through 'power-state' on start and
  // receives later transitions as pushes; no initial push changes send order.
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
  get gpuWorkingBudgetMiB() { return gpuWorkingBudgetMiB },
  pipelineCacheDir: path.join(app.getPath('userData'), 'gpu-pipeline-cache'),
  assertSender: (event) => assertSender(event, window),
})
const closeNativePreparation = registerNativePreparation(ipcMain, {
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  assertSender: event => assertSender(event, window),
  resolveSourceSnapshot: (token, senderId) => largeDocuments.resolveCanvasSnapshot(token, senderId),
  sourceBitmaps: senderId=>largeDocuments.bitmapGrant(senderId,workspaceRoots.config(workspaceRoots.current).recoveryDir),
  utilityProcess,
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
const localCursorChat = createLocalCursorChat({
  sessionId: localSessionId, peerDocumentId: initialWorkspaceId, parent: process,
  deliver: message => {
    if (interfaceMode === 'figma' && window && !window.isDestroyed() && rendererReady)
      window.webContents.send('design-desktop:cursor-chat', message)
  },
})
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
      return
    }
    localCursorChat.receiveFromParent(value)
  })
}
let chatViewRequest = 0
register('live-observe',async value=>{
  const request=record(value,['documentId','pageId','view','cursor','selection','viewHash'])
  if(request.viewHash!==undefined&&(typeof request.viewHash!=='string'||request.viewHash.length>128))throw new Error('Invalid local view version')
  const viewRequest = ++chatViewRequest
  const result=await backend.request('workspace.observe',{
    control:{messageType:'subscribe',view_name:'workspace',view_hash:typeof request.viewHash==='string'?request.viewHash:''},
    presence:{id:localSessionId,name:`本机窗口 ${localSessionId.slice(0,4)}`,documentId:request.documentId,pageId:request.pageId,view:request.view,cursor:request.cursor??null,selection:request.selection},
  })
  if (viewRequest === chatViewRequest) localCursorChat.setView(request.documentId, request.pageId)
  return {status:'ok',...result}
},false)
register('live-cursor-chat', value => {
  const request = record(value, ['text', 'documentId', 'pageId'])
  if (!validCursorChatText(request.text)) throw new TypeError('Invalid cursor chat text')
  if (closePending || quitRequested || interfaceMode !== 'figma' && request.text) return { status: 'cancelled' }
  // These IDs only reject stale renderers. The relay scopes the recipients
  // using the document grant recorded when each local window was opened.
  return localCursorChat.post(request.text, request) ? { status: 'ok' } : { status: 'cancelled' }
}, false)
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
    try { await session.fromPartition('persist:forma-desktop')?.flushStorageData?.() } catch { /* Best-effort preference flush before seeding peer profile. */ }
    const id=randomUUID(),child=spawn(process.execPath,[...(app.isPackaged?[]:[app.getAppPath()]),`--local-peer=${id}`],{
      detached:true,stdio:['ignore','ignore','ignore','ipc'],env:windowsDocumentChildEnvironment({...process.env,FORMA_LOCAL_WORKSPACE_ROOT:workspaceRoot,FORMA_LOCAL_PRIMARY_PROFILE:sharedProfileRoot,FORMA_LOCAL_DOCUMENT_ID:request.id}),
    })
    // Track before waiting for spawn; a simultaneous native close cannot overlook it.
    localChildren.add(child)
    localCursorChat.attach(child, id, request.id)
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
  workspaceRevision(r.expectedRevision, true); mutationIdentity(r.mutationId)
  return workspacePublic(await requestDocumentWrite('workspace.commit', r, {
    expectedRevision: r.expectedRevision, mutationId: r.mutationId,
  }))
}, 'workspace')
register('workspace-commit-delta', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'delta'])
  workspaceIdentity(r.id); workspaceRevision(r.expectedRevision); mutationIdentity(r.mutationId)
  assertDocumentSerialization(r.delta, 256 * 1024)
  return workspacePublic(await backend.request('workspace.commitDelta', r))
}, 'workspace')
register('workspace-trash', async (value) => {
  const r = record(value, ['id', 'expectedRevision', 'mutationId', 'deleted'])
  workspaceIdentity(r.id); mutationIdentity(r.mutationId); workspaceRevision(r.expectedRevision)
  if (r.deleted !== undefined && typeof r.deleted !== 'boolean') throw new Error('Invalid trash state')
  return workspacePublic(await backend.request('workspace.trash', r))
}, 'workspace')
register('workspace-revisions', async (value) => {
  const r = record(value, ['id', 'beforeRevision'])
  workspaceIdentity(r.id)
  if (r.beforeRevision !== undefined) workspaceRevision(r.beforeRevision)
  return { status: 'ok', ...await backend.request('workspace.revisions', r) }
}, false)
register('workspace-restore', async (value) => {
  const r = record(value, ['id', 'revision', 'expectedRevision', 'mutationId'])
  workspaceIdentity(r.id); mutationIdentity(r.mutationId); workspaceRevision(r.revision); workspaceRevision(r.expectedRevision)
  return workspacePublic(await backend.request('workspace.restore', r))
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
register('fonts-list', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  // Each backend chunk is bounded so it can never hit the sidecar deadline; the
  // host loop below keeps the bridge contract of returning a complete listing.
  // Only a completed listing is shared across document/window changes. Reads
  // still validate the actual font hash; expiration or stale reads rescan.
  if (!fontListing || Date.now() - fontListedAt > 5 * 60_000) {
    fontListedAt = Date.now()
    const pending = (async () => {
      let result = await backend.request('fonts.list')
      for (let pages = 0; result.complete === false && pages < 64; pages++) {
        result = await backend.request('fonts.list')
      }
      return result
    })().then(result => {
      // A capped partial listing must not be pinned to the TTL cache.
      if (result.complete === false && fontListing === pending) fontListing = undefined
      return result
    }).catch(error => {
      if (fontListing === pending) fontListing = undefined
      throw error
    })
    fontListing = pending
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
  let result = await backend.request('fonts.list', { fresh: true })
  for (let pages = 0; result.complete === false && pages < 64; pages++) {
    result = await backend.request('fonts.list')
  }
  if (result.complete !== false) {
    fontListing = Promise.resolve(result)
    fontListedAt = Date.now()
  }
  return { status: 'ok', ...result }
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

registerMethods('large-document', largeDocuments, [
  'status', 'open', 'read', 'children',
  ['canvas-layout', 'canvasLayout'], ['canvas-snapshot', 'canvasSnapshot'],
  ['canvas-preview', 'canvasPreview'], ['opening-view', 'openingView'],
  'apply', 'project', 'scene', ['scene-commit', 'sceneCommit'], ['commit-canvas', 'commitCanvas'],
  'export', 'close', 'cancel', 'progress',
])
register('large-document-open-file', value => {
  const selected = record(value, ['path'])
  if (typeof selected.path !== 'string' || selected.path.length > 32768 || !path.isAbsolute(selected.path)) throw Error('Invalid selected file')
  return largeDocuments.open(undefined, selected.path)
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
  return readNativeImport(selected)
})
async function readNativeImport(selected) {
  const extension = path.extname(selected).toLowerCase()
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
}
register('open-picked-fd', (value) => readPortableDesign(record(value, ['path']).path))
register('open-pending', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selected = pendingFiles[0]
  if (!selected) return cancelled()
  // Import formats are served by open-pending-import so bytes reach the
  // renderer importer instead of the .fd backend.
  if (formatForNativePath(selected) !== 'fd') return cancelled()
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
register('open-pending-import', async (value) => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const selected = pendingFiles[0]
  if (!selected || formatForNativePath(selected) === 'fd') return cancelled()
  const result = await readNativeImport(selected)
  if (result?.status === 'ok' && pendingFiles[0] === selected) {
    pendingFiles.shift()
    if (hostReady && pendingFiles.length === 0) rebuildApplicationMenu()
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
  return { status: 'ok' }
})
register('save', async (value) => {
  const params = record(value, ['handle', 'documentJson', 'documentDeflate', 'saveAs'])
  if (params.saveAs !== undefined && typeof params.saveAs !== 'boolean')
    throw new Error('Invalid save mode')
  if (params.handle !== undefined && !validHandle(params.handle))
    throw new Error('Invalid file handle')
  const eagerDocument = admitDocumentBytes(params)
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
  grants.get(handle).accepted = true
  activeHandle = handle
  noteRecent(saved.path)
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
  const eagerDocument = admitDocumentBytes(params)
  const saved = eagerDocument !== undefined
    ? await backend.request('save', { ...location, expectedHash: target.hash, document: eagerDocument })
    : await requestDocumentWrite('save', params, { ...location, expectedHash: target.hash })
  target.hash = saved.hash
  noteRecent(saved.path)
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
  const fresh = grant(target.path, opened.hash, target.directoryHandle, undefined, target.sourcePath)
  return { status: 'ok', handle: fresh, displayName: path.basename(target.path), documentJson }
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
registerProductExport('export-product-file', async (value, text) => {
  const params = record(value, ['kind', 'filename', 'bytes'])
  const kind = params.kind
  const limit = kind === 'fd' ? Math.min(FD_EXPORT_BYTE_LIMIT, DOCUMENT_BYTE_LIMIT) : undefined
  const suggested = exportDialogName(kind, params.filename)
  const expected = path.extname(suggested).toLowerCase()
  try {
    const admitted = validateProductExport(kind, params.bytes, limit)
    const selection = await dialog.showSaveDialog(window, {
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
    await publishProductExport(choice, admitted)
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
    const selection = await dialog.showOpenDialog(window, {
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
    const selection = await dialog.showOpenDialog(window, {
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
      displayName: `${String(restored.name).slice(0, 160)} (Recovered)`,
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
  if (process.platform === 'win32') {
    const display = screen.getDisplayMatching?.(placement.bounds) ?? screen.getPrimaryDisplay()
    gpuWorkingBudgetMiB = selectGpuWorkingBudgetMiB(gpuBudgetSetting, {
      ...gpuBudgetHost, viewport: placement.bounds, scaleFactor: display.scaleFactor,
    })
  }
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
      isAppResource,
      resourcePath,
      getWindow: () => window,
      getLocale: () => interfaceLocale,
      desktopText,
      dialog,
      renderCheck,
      serveRenderCheck,
      serveSourceBitmap,
      bitmapOwner: owner => largeDocuments.bitmapOwner(owner),
      recoveryDir: () => workspaceRoots.config(workspaceRoots.current).recoveryDir,
      onProtocolFailure: () => { if (smoke) smokeProtocolFailures++ },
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
        ...displayFrequencyArgument(screen.getPrimaryDisplay()),
        ...(tileFrameBudgetMs === undefined ? [] : [`--core-tile-frame-budget-ms=${tileFrameBudgetMs}`]),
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
  ownedWindow.on('focus', () => { if (window === ownedWindow) refreshEditorMenu(true) })
  ownedWindow.on('blur', () => { if (window === ownedWindow) refreshEditorMenu(false) })
  // Moving across displays must not clamp the in-progress drag back to its origin.
  ownedWindow.on('move', () => constrainEditorWindow(ownedWindow, { fitBounds: false }))
  for (const event of ['unmaximize', 'leave-full-screen'])
    ownedWindow.on(event, () => constrainEditorWindow(ownedWindow))
  // Refresh-rate-aware tile budgets re-derive when the window's display
  // changes: report the owning display's Hz on layout changes and once after
  // each load (correcting a launch on a non-primary display). Only preload-
  // validated integers reach the renderer; nothing is sent while unchanged.
  let sentDisplayFrequency
  const pushDisplayFrequency = () => {
    if (ownedWindow.isDestroyed()) return
    const hz = selectDisplayFrequencyHz(screen.getDisplayMatching(ownedWindow.getBounds()))
    if (hz === sentDisplayFrequency) return
    sentDisplayFrequency = hz
    ownedWindow.webContents.send('design-desktop:display-frequency', hz)
  }
  for (const event of ['move', 'resize', 'maximize', 'enter-full-screen', 'leave-full-screen'])
    ownedWindow.on(event, pushDisplayFrequency)
  ownedWindow.webContents.on('did-finish-load', () => {
    // Each renderer starts from its launch arguments, even on the same display.
    sentDisplayFrequency = null
    pushDisplayFrequency()
  })
  pushEditorDisplayFrequency = pushDisplayFrequency
  petHost?.attachEditor(ownedWindow)
  detachMemoryWindow()
  detachMemoryWindow = memoryCleaner.attachWindow(ownedWindow)
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'])
    window.on(event, () => { clearTimeout(windowStateTimer); windowStateTimer = setTimeout(() => void saveWindowState(ownedWindow), 200) })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Bounded, aggregate-only pressure sampling. Only the editor renderer's own
  // working set counts; it hears about a level, never pids or byte detail.
  const memoryGovernor = createMemoryGovernor({
    policy: desktopMemoryPolicy,
    metrics: () => app.getAppMetrics?.(),
    processId: () => ownedWindow.webContents.getOSProcessId?.(),
    notify: ({ level }) => {
      if (!ownedWindow.isDestroyed()) ownedWindow.webContents.send('design-desktop:memory-pressure', { level })
    },
  })
  memoryGovernor.start()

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
      clearEditorMenuState()
      prototypeWindow.close()
      void automationBridge.close()
    }
  })
  let oomRecoveryPrompted = false
  window.webContents.on('render-process-gone', (_event, details) => {
    clearEditorMenuState()
    prototypeWindow.close()
    void automationBridge.close()
    pluginStorage.clear()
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
        warn: () => console.warn('Could not flush the session-end window state'),
      })
    })
  }
  window.on('closed', () => {
    memoryGovernor.stop()
    prototypeWindow.close()
    designAi.dispose()
    designAgent.dispose()
    externalMcp.dispose()
    if (pluginUi) pluginUi.close()
    if (pluginDirectories) pluginDirectories.clear()
    pluginStorage.clear()
    clearTimeout(closeTimer)
    closeTimer = undefined
    closeAcknowledgedState = null
    clearTimeout(windowStateTimer)
    window = undefined
    rendererReady = false
    clearEditorMenuState()
    pendingCommands.length = 0
    pendingPluginLaunch = null
    activeHandle = undefined
    grants.clear(); recoveryGrants.clear(); recoveredSources.clear()
    recoveryId = randomUUID()
    detachMemoryWindow()
    detachMemoryWindow = () => {}
    windowCleanup = Promise.all([
      directoryGrants.clear(),
      closeNativeRender(),
      closeNativePreparation(),
      automationBridge.close(),
      memoryCleaner.onWindowClosed(),
    ])
    if (process.platform !== 'darwin' || quitRequested) void shutdown()
  })
  rebuildApplicationMenu = (focused = window?.isFocused?.() === true) => {
    const sketchMenu = interfaceMode === 'sketch' && process.platform === 'darwin'
    const figmaMenu = interfaceMode === 'figma'
    const sketchPathAction = sketchMenu ? sketchPathActionForMenu(focused) : 'none'
    const viewMenu = buildViewMenu({
      platform: process.platform,
      guiTest,
      captureGuiScreenshot: async () => {
        const screenshot = path.join(app.getPath('userData'), 'desktop-gui-test.png')
        try {
          await writeFile(screenshot, (await window.webContents.capturePage()).toPNG())
          console.log(`DESKTOP_GUI_SCREENSHOT ${screenshot}`)
        } catch (error) {
          console.error('Desktop GUI screenshot failed:', error)
        }
      },
      figmaMenu,
      sketchMenu,
      sketchView,
      figmaPropertyLabels,
      figmaReview,
      sendCommand,
    })
    const menu = Menu.buildFromTemplate(localizeNativeMenu([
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
              { id: 'sketch-convert-groups-to-frames', label: 'Convert Groups to Frames…', click: () => sendCommand('convert-groups-to-frames') },
            ] : []),
            { label: 'Open…', accelerator: sketchMenu ? 'Shift+Command+O' : 'CmdOrCtrl+O', click: () => { void openFromFileMenu().catch(reportWindowError) } },
            ...(pendingFiles.length > 0 ? [{ label: pendingNativeFileMenuLabel(process.platform), click: () => sendCommand('openPending') }] : []),
            ...(process.platform === 'darwin' ? [{ role: 'recentDocuments', submenu: [
              { label: 'Clear Recent', role: 'clearRecentDocuments' },
            ] }] : []),
            { type: 'separator' },
            { label: 'Edits are saved automatically', enabled: false },
            { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('save') },
            { label: 'Duplicate document', accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Shift+S' : undefined,
              click: () => sendCommand('duplicate-document') },
            { label: 'Revert to Saved', click: () => sendCommand('revert') },
            { label: 'Export design copy (.fd)…', accelerator: interfaceMode === 'sketch' ? 'CmdOrCtrl+Alt+Shift+S' : 'CmdOrCtrl+Shift+S', click: () => sendCommand('saveAs') },
            { label: 'Export…', accelerator: 'CmdOrCtrl+Shift+E', registerAccelerator: false, click: () => sendCommand('export-all-assets') },
            { label: 'Export Frames to PDF…', click: () => sendCommand('export-frames-pdf') },
            { label: 'Export PNG @2x', click: () => sendCommand('export-png') },
            ...(interfaceMode === 'sketch' ? [
              { label: 'Command Bar', registerAccelerator: false,
                accelerator: sketchView.commandBar.replace('Mod+', 'CmdOrCtrl+'), click: () => sendCommand('command-search') },
              ...(sketchMenu ? [
                { label: 'Show or Hide Agents', accelerator: 'Control+J', registerAccelerator: false, click: () => sendCommand('sketch-toggle-agents') },
                { label: 'Start or Resume Session', accelerator: 'Command+J', registerAccelerator: false, click: () => sendCommand('sketch-start-agent-session') },
              ] : []),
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
          { id: 'editor-undo', label: editHistory.undoLabel
              ? `${interfaceLocale === 'en' ? 'Undo' : '撤销'} ${editHistory.undoLabel}` : 'Undo',
            enabled: editHistory.canUndo, accelerator: 'CmdOrCtrl+Z', click: () => sendCommand('undo') },
          { id: 'editor-redo', label: editHistory.redoLabel
              ? `${interfaceLocale === 'en' ? 'Redo' : '重做'} ${editHistory.redoLabel}` : 'Redo',
            enabled: editHistory.canRedo, accelerator: 'CmdOrCtrl+Shift+Z', click: () => sendCommand('redo') },
          { type: 'separator' },
          { id: 'editor-cut', label: 'Cut', accelerator: 'CmdOrCtrl+X', click: () => sendCommand('cut') },
          { id: 'editor-copy', label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => sendCommand('copy') },
          { id: 'editor-copy-as-png', label: 'Copy as PNG', accelerator: interfaceMode === 'figma' ? 'CmdOrCtrl+Shift+C' : undefined,
            registerAccelerator: false, click: () => sendCommand('copy-as-png') },
          { id: 'editor-copy-properties', label: sketchMenu ? 'Copy Style' : 'Copy Properties', accelerator: 'CmdOrCtrl+Alt+C', click: () => sendCommand('copy-properties') },
          { label: sketchMenu ? 'Paste Style' : 'Paste Properties', accelerator: 'CmdOrCtrl+Alt+V', click: () => sendCommand('paste-properties') },
          ...(sketchMenu ? [
            { id: 'sketch-copy-css', label: 'Copy CSS Attributes', click: () => sendCommand('sketch-copy-css') },
          ] : []),
          { id: 'editor-copy-as-svg', label: 'Copy as SVG', click: () => sendCommand('copy-as-svg') },
          ...(figmaMenu ? [
            { id: 'copy-as-css', label: 'Copy as CSS', click: () => sendCommand('copy-as-css') },
          ] : []),
          { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => sendCommand('paste') },
          ...(!sketchMenu ? [
            { label: 'Paste to Replace', accelerator: 'CmdOrCtrl+Shift+R', click: () => sendCommand('paste-to-replace') },
          ] : []),
          { label: 'Paste Over Selection', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendCommand('paste-over-selection') },
          { label: 'Paste in Place', click: () => sendCommand('paste-in-place') },
          { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: () => sendCommand('duplicate') },
          ...(!sketchMenu ? [
            { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
          ] : []),
          ...(sketchMenu ? [
            { id: 'sketch-find-color', label: 'Find and Replace Color…', click: () => sendCommand('sketch-find-color') },
            { id: 'sketch-replace-selected-library', label: 'Replace Library for Selected Items…',
              enabled: sketchLibrarySwap === 'selection', click: () => sendCommand('sketch-replace-selected-library') },
            { id: 'sketch-replace-library', label: 'Replace Library…',
              enabled: sketchLibrarySwap !== 'none', click: () => sendCommand('sketch-replace-library') },
            { label: 'Duplicate Behind', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendCommand('duplicate-behind') },
            // Display ⌫ in the macOS Edit menu without hijacking Backspace from focused inputs or canvas handlers.
            { id: 'editor-delete', label: 'Delete', accelerator: 'Backspace', registerAccelerator: false, click: () => sendCommand('delete') },
          ] : []),
          { type: 'separator' },
          ...(!sketchMenu ? [
            { label: 'Select Matching', accelerator: figmaMenu ? 'CmdOrCtrl+Alt+A' : undefined,
              registerAccelerator: process.platform !== 'darwin', click: () => sendCommand('select-matching') },
            { label: 'Select Inverse', accelerator: 'CmdOrCtrl+Shift+A',
              registerAccelerator: process.platform !== 'darwin', click: () => sendCommand('select-inverse') },
            { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
            { label: 'Select All with', submenu: [
              { id: 'select-same-properties', label: 'Same Properties', click: () => sendCommand('select-properties') },
              { id: 'select-same-fill', label: 'Same Fill', click: () => sendCommand('select-fill') },
              { id: 'select-same-stroke', label: 'Same Stroke', click: () => sendCommand('select-stroke') },
              { id: 'select-same-effect', label: 'Same Effect', click: () => sendCommand('select-effect') },
              { id: 'select-same-text', label: 'Same Text Properties', click: () => sendCommand('select-text') },
              { id: 'select-same-font', label: 'Same Font', click: () => sendCommand('select-font') },
              { id: 'select-same-instance', label: 'Same Instance', click: () => sendCommand('select-instance') },
            ] },
            { label: 'Select Children', accelerator: 'Enter', registerAccelerator: false, click: () => sendCommand('select-children') },
            { label: 'Select Parent', accelerator: 'Shift+Enter', registerAccelerator: false, click: () => sendCommand('select-parent') },
          ] : buildSketchSelectSubmenu(sendCommand, sketchView.renameFormat)),
        ] },
        ...(figmaMenu ? [viewMenu] : []),
        ...(sketchMenu ? buildSketchMenus({
          interfaceLocale,
          sketchPrototypeMenu,
          sketchLibraryEdit,
          sketchFrameOrder,
          sketchSmartLayoutPause,
          sketchPathAction,
          sendCommand,
        }) : figmaMenu ? [{
          label: 'Object',
          submenu: [
            { label: 'Frame Selection', accelerator: 'CmdOrCtrl+Alt+G', registerAccelerator: false, click: () => sendCommand('frame-selection') },
            { id: 'editor-group', label: 'Group', accelerator: 'CmdOrCtrl+G', click: () => sendCommand('group') },
            { id: 'editor-ungroup', label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendCommand('ungroup') },
            { type: 'separator' },
            { label: 'Create Component', accelerator: 'CmdOrCtrl+Alt+K', registerAccelerator: false, click: () => sendCommand('create-component') },
            { id: 'editor-detach-instance', label: 'Detach Instance', accelerator: 'CmdOrCtrl+Alt+B', registerAccelerator: false, click: () => sendCommand('detach-instance') },
            { label: 'Use as Mask', accelerator: crossPlatformAccelerator('Control+Command+M', 'CmdOrCtrl+Alt+M', process.platform), registerAccelerator: false, click: () => sendCommand('mask-selection') },
            { type: 'separator' },
            { label: 'Show/Hide Selection', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, click: () => sendCommand('toggle-visibility') },
            { label: 'Lock/Unlock Selection', accelerator: 'CmdOrCtrl+Shift+L', registerAccelerator: false, click: () => sendCommand('toggle-lock') },
            { type: 'separator' },
            { label: 'Flip Horizontal', accelerator: 'Shift+H', registerAccelerator: false, click: () => sendCommand('flip-horizontal') },
            { label: 'Flip Vertical', accelerator: 'Shift+V', registerAccelerator: false, click: () => sendCommand('flip-vertical') },
            { label: 'Outline Stroke', accelerator: crossPlatformAccelerator('Alt+Command+O', 'CmdOrCtrl+Shift+O', process.platform), registerAccelerator: false, click: () => sendCommand('outline-stroke') },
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
        }, ...buildFigmaSecondaryMenus(sendCommand, process.platform)] : [{
          label: 'Object',
          submenu: [
            { label: 'Group', accelerator: 'CmdOrCtrl+G', click: () => sendCommand('group') },
            { label: 'Ungroup', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendCommand('ungroup') },
          ],
        }]),
        ...buildTrailingMenus({
          platform: process.platform,
          figmaMenu,
          sketchMenu,
          viewMenu,
          localPlugins,
          launchDeclaredPlugin,
          automationMenu: automationBridge.menu,
          sendCommand,
        }),
      ], interfaceLocale))
    if (process.platform === 'darwin') {
      installedSketchPathAction = sketchPathAction
      editorMenuItems = indexEditorMenuItems(menu)
      refreshEditorMenu(focused)
    }
    return Menu.setApplicationMenu(menu)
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
      try {
        const savedLocale = (await readFile(path.join(sharedProfileRoot, 'interface-locale.txt'), 'utf8')).trim()
        if (savedLocale === 'en' || savedLocale === 'zh-CN') {
          interfaceLocale = savedLocale
          setCloudPresentationLocale(savedLocale)
        }
      } catch { /* A missing preference file keeps the default locale. */ }
      if (peerWindowId === undefined) {
        if (!smoke && !guiTest && !renderCheck && typeof app.setAsDefaultProtocolClient === 'function') {
          try { app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME) } catch { /* OS registration is best-effort in unpackaged dev runs. */ }
        }
        const selected = await workspaceRoots.startup({ isolated: !!desktopProfile || !!renderCheck })
        if (!selected) { shutdownComplete = true; app.quit(); return }
        workspaceRoot = selected.storagePath
        sweepOrphanedLocalWindowProfiles(workspaceRoot)
      } else {
        // The spawning native host supplied this root. Peers cannot change it or
        // persist the main profile's selection, and keep their own Electron profile.
        workspaceRoots.current = { kind: 'peer', rootPath: path.basename(workspaceRoot) === '.futureox-workspace' ? path.dirname(workspaceRoot) : workspaceRoot, storagePath: workspaceRoot }
      }
      const { recoveryDir, catalogDb, workspaceDb } = workspaceRoots.config(workspaceRoots.current)
      workspaceCacheScope = createHash('sha256').update(workspaceDb).digest('hex')
      await mkdir(recoveryDir, { recursive: true, mode: 0o700 })
      let pluginStorageDb
      try { pluginStorageDb = path.join(await realpath(sharedProfileRoot), 'plugin-storage-v1.sqlite3') }
      catch {
        try { pluginStorageDb = path.join(await realpath(app.getPath('userData')), 'plugin-storage-v1.sqlite3') }
        catch { console.warn('Local plugin storage profile is unavailable') }
      }
      backend = new Sidecar(executable, recoveryDir, { catalogDb, workspaceDb, pluginStorageDb, sqliteCodec, startupTimeoutMs: 150_000 })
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
      screen.on('display-metrics-changed', () => pushEditorDisplayFrequency())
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
      if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
      app.exit(1)
    })
}

async function shutdown() {
  if (!shutdownPromise)
    shutdownPromise = (async () => {
      pluginCatalogWatcher?.close()
      petHost?.dispose()
      powerHost?.dispose()
      await automationBridge.close()
      await windowStateWrites
      await windowCleanup
      await closeNativeRender()
      await closeNativePreparation()
      await memoryCleaner.dispose()
      let leaseTimer
      if(backend)try{await Promise.race([backend.request('workspace.leave',{id:localSessionId}),new Promise((_,reject)=>{leaseTimer=setTimeout(()=>reject(new Error('Local lease cleanup timed out')),3000)})])}catch(error){console.warn('Local presence lease will expire:',error.message)}finally{clearTimeout(leaseTimer)}
      if (backend && !(await backend.stop()))
        console.error('Backend termination did not complete within the timeout')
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
