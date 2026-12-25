import { isNativeOpenablePath } from './native-open-formats.mjs'
import { normalizeSavingPreferences } from './saving-preferences.mjs'
import { layoutProfile } from './menu-shortcut-profiles.mjs'
import { createNativeImportReader } from './native-import-reader.mjs'
import { registerExports } from './register-exports.mjs'
import { registerWorkspaceReads } from './workspace-reads.mjs'
import { desktopText, detectSystemLocale, readInterfaceLocale, writeInterfaceLocale } from './native-locale.mjs'
import { readInterfaceAppearance, writeInterfaceAppearance } from './appearance-preference.mjs'
import { RecentDocumentsStore, recentMenuItemLabel } from './recent-documents.mjs'
import { applyEditHistoryMenuLabels, applyFigmaMenuState, applySketchMenuState, buildViewMenu, editorMenuCommands, indexEditorMenuItems } from './application-menu.mjs'
import { parseEditHistory, parseEditorMenuState, parseFigmaReviewVisibility, parseFigmaViewOptions, parseInterfaceModeUpdate, parseShortcutProfile, parseSketchViewOptions, parseSmartLayoutPause, sameEditHistory } from './interface-menu-state.mjs'
import { applySketchMenuCapabilities } from './sketch-menu-gating.mjs'
import { buildApplicationMenuTemplate, linuxCommandMenu } from './app-menu-template.mjs'
import { createDesktopPluginHost } from './ipc-plugin-handlers.mjs'; import { safeModeRequested } from './safe-mode.mjs'
import { runDesktopSmoke } from './smoke-runner.mjs'
import { APP_MIME_TYPES as MIME, configureIsolatedSession } from './isolated-session.mjs'
import { appUserModelId, desktopProductName } from './app-identity.mjs'
import { ensureLinuxFdMimeRegistered } from './linux-mime.mjs'
import { probeUnixDomainSocket } from './unix-domain-socket.mjs'
import { jumpListCommandFromArgv, windowBackgroundColor, windowsJumpListTasks } from './windows-shell.mjs'
import { createDesignAiHost } from './design-ai.mjs'
import { createImageSegmentationHost } from './image-segmentation.mjs'
import { createDesignAgentHost, resolveDesignAgentBinary } from './design-agent-host.mjs'
import { createExternalMcpHost } from './external-mcp-host.mjs'
import { formatDesktopWindowTitle, sanitizeWindowDocumentTitle } from './window-title.mjs'
import { createDesignSkillsHost } from './skills-host.mjs'; import { createSpeechToTextHost } from './speech-host.mjs'
import { createDesignMemoryHost } from './memory-host.mjs'
import { createDesignKnowledgeHost } from './knowledge-host.mjs'; import { registerContextHosts } from './context-hosts.mjs'
import { createRenderDiagnostics, sanitizeRecord, sanitizeBatch, PREFIX } from './render-terminal-diagnostics.mjs'
import { createPetHost } from './pet/host.mjs'
import { writeDiagnosticExport } from './diagnostic-file.mjs'
import { exportJsonWithConfirmation } from './diagnostic-export.mjs'
import { HOST_ERROR_LOG_DIRECTORY, configureHostErrorLog, hostErrorLogEnabled, readHostErrorLogSnapshot, writeHostErrorLogExport } from './host-error-log.mjs'
import { CLOSE_SAVE_TIMEOUT_MS, armForceExitWatchdog, attachPeerParentDisconnectGuard, attachWindowLifecycleWatchdog, classifyHostErrorCode, configureLocalCrashReporter, createChildProcessGoneHandler, createHostSubprocessDiagnostics, createLifecycleLogger, createSecondaryRendererGoneReporter, installSignalTerminationHandler, runShutdownStages } from './lifecycle-watchdog.mjs'
import { normalizeDiagnosticSeverity } from './diagnostic-store.mjs'
import { createHostDiagnosticLog } from './host-diagnostic-log.mjs'
import { forwardNativeEditorShortcut, isMappedFigmaKeyboardLayout, isNativeShortcutCombo } from './keyboard-shortcuts.mjs'
import { registerAutomationBridge } from './automation-bridge.mjs'
import { desktopMcpClientConfig, startDesktopFigmaMcp } from './figma-mcp-host.mjs'; import { startDesktopSketchMcp } from './sketch-mcp-host.mjs'
import { writeFileAtomic } from './atomic-replace.mjs'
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
import { DEEP_LINK_SCHEME, createDeepLinkQueue, deepLinksFromArgv } from './deep-link.mjs'
import { localWindowLaunchArguments, mergePeerWindows, parsePeerLifecycleMessage, requestPeerChildrenQuit, sanitizeInitialSourceBinding, sanitizePeerMergeDocuments, sendPeerLifecycleMessage } from './local-peer-lifecycle.mjs'; import { attachTransferredSourceDocuments, encodeInitialSourceBinding, rendererSourceTransfer, resolveRendererMergeDocuments, resolveRendererSourceTransfer } from './local-peer-merge.mjs'
import { readDesignClipboard, writeDesignClipboard } from './clipboard.mjs'
import { createScreenColorPicker } from './screen-color-picker.mjs'
import { createLinuxDialogFacade } from './linux-file-dialog.mjs'
import { createAppMessageDialog } from './app-message-dialog.mjs'
import { createHostMessageBox } from './dialog-box.mjs'
import { registerHostFilePicker } from './host-file-picker.mjs'
import { createOpenFileDialogHandler } from './open-file-dialog.mjs'
import { portableSourceKey } from './portable-source-key.mjs'
import { app, BrowserWindow, WebContentsView, crashReporter, dialog, ipcMain, Menu, nativeTheme, protocol, session, clipboard, desktopCapturer, screen, nativeImage, ClipboardItem, powerMonitor, safeStorage, shell, utilityProcess } from 'electron'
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
import { designCopyDefaultName, exportFileByteLimit } from './export-save.mjs'
import { appendMissingExtension } from './save-filename.mjs'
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
import { applyWindowsShaderCacheFeatures, gpuPreferenceSwitches, selectGpuColdStartFallbackMs, selectGpuColdStartHoldMs, selectGpuColdStartPrograms, selectGpuColdStartReference, selectGpuPreference, selectLinuxNoHardwareGpuFallback, selectNativeRenderTimeoutMs } from './gpu-preference.mjs'
import { displayCapabilityArguments, displayFrequencyArgument, displayProbeArguments, selectDisplayDither, selectHdrDisplay, selectImageAtlas, selectImageMips, selectWindowDisplay, watchWindowDisplayFrequency } from './display-policy.mjs'; import { RecoverySlots } from './recovery-slots.mjs'; import { prototypeRenderPolicyArguments } from './prototype-launch-arguments.mjs'
import { probeHostDisplay } from './display-probe.mjs'; import { selectTileFrameBudgetMs } from './tile-frame-budget.mjs'; import { hostRustKernelFlagArguments, selectHostRustKernelFlags } from './render-host-flags.mjs'
import sketchPrototypeMenu from './sketch-prototype-menu.json' with { type: 'json' }; import { createPrototypeWindow } from './prototype-window.mjs'; import { createAssistantWindow } from './assistant-window.mjs'
let interfaceLocale = detectSystemLocale(app), reportSecondaryRendererGone = () => {}
const onSecondaryRendererGone = (kind, details) => reportSecondaryRendererGone(kind, details)
const fileDialog = createLinuxDialogFacade({ dialog, BrowserWindow, WebContentsView, session, ipcMain, nativeTheme, onRendererGone: onSecondaryRendererGone, getLocale: () => interfaceLocale, getHomeDir: () => { try { return app.getPath('home') } catch { return homedir() } } })
const appMessageDialog = createAppMessageDialog({ BrowserWindow, ipcMain, nativeTheme, onRendererGone: onSecondaryRendererGone, getLocale: () => interfaceLocale })
const hostMessageBox = createHostMessageBox({ appDialog: appMessageDialog, dialog })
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
let figmaReview = { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true }
let figmaView = { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false }
let figmaKeyboardLayout = 'us-qwerty'
let figmaPropertyLabels = false
let shortcutProfile = 'figma-like'
let shortcutRecording = false
let shortcutOverrides = {}
let guidesLocked = false
let rebuildApplicationMenu = () => {}
let applicationMenu
let editorMenuState
let editorMenuItems = []
let installedSketchPathAction = 'none'
function sketchPathActionForMenu(focused) {
  return (focused || process.platform === 'linux' || process.platform === 'win32') && rendererReady && editorMenuState?.mode === 'sketch' ? editorMenuState.sketchPathAction : 'none'
}
function refreshEditorMenu(focused = window?.isFocused?.() === true, notify = false, targetMenu = applicationMenu) {
  if (interfaceMode === 'sketch' &&
      installedSketchPathAction !== sketchPathActionForMenu(focused) &&
      window && !window.isDestroyed()) {
    rebuildApplicationMenu(focused)
    return
  }
  const active = (focused || process.platform === 'linux' || process.platform === 'win32') && rendererReady && editorMenuState?.mode === interfaceMode
  const enabled = active ? editorMenuState.enabled : undefined
  for (const { item, command } of editorMenuItems) {
    const available = enabled?.[command] === true
    if (item.enabled !== available) item.enabled = available
  }
  if (interfaceMode === 'sketch' && editorMenuState?.mode === 'sketch' && editorMenuState.sketchCapabilities)
    applySketchMenuCapabilities(targetMenu, editorMenuState.sketchCapabilities, { active, sketchLibraryEdit, sketchRenameFormat: Boolean(sketchView?.renameFormat) })
  if (notify) notifyLinuxMenuUpdated()
}
function clearEditorMenuState() {
  editorMenuState = undefined
  shortcutRecording = false
  shortcutOverrides = {}
  refreshEditorMenu(false)
}
function notifyLinuxMenuUpdated() {
  if ((process.platform !== 'linux' && process.platform !== 'win32') || !rendererReady || !window || window.isDestroyed?.()) return
  window.webContents?.send?.('design-desktop:menu-updated', { mode: interfaceMode, locale: interfaceLocale })
}
function refreshSketchViewMenu() {
  const matched = applySketchMenuState(applicationMenu, {
    sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
    sketchLibrarySwap, sketchLibraryEdit, sketchFrameOrder, interfaceLocale,
    sketchCapabilities: editorMenuState?.mode === 'sketch' ? editorMenuState.sketchCapabilities : undefined,
  })
  if (matched) notifyLinuxMenuUpdated()
  return matched
}
function refreshFigmaViewMenu() {
  const matched = applyFigmaMenuState(applicationMenu, { figmaView, figmaReview })
  if (matched) notifyLinuxMenuUpdated()
  return matched
}
const sketchViewMenuState = () => ({
  sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
  sketchFrameOrder, sketchLibrarySwap, sketchLibraryEdit,
})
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
// The trusted host can override display-derived frame timing for A/B tests.
const tileFrameBudgetMs = selectTileFrameBudgetMs(process.env.CORE_TILE_FRAME_BUDGET_MS)
const gpuColdStartReference = selectGpuColdStartReference(process.env.CORE_GPU_COLD_START_REFERENCE, { platform: process.platform, cpuOnly })
const gpuColdStartHoldMs = selectGpuColdStartHoldMs(process.env.CORE_GPU_COLD_START_HOLD_MS, { platform: process.platform, reference: gpuColdStartReference })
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
// Host-owned image sampling/packing launch policy, default off.
const imageMips = !cpuOnly && selectImageMips({ flag: process.argv.includes('--desktop-image-mips'), env: process.env.CORE_IMAGE_MIPS })
const imageAtlas = !cpuOnly && selectImageAtlas({ flag: process.argv.includes('--desktop-image-atlas'), env: process.env.CORE_IMAGE_ATLAS })
// Host-owned Rust kernel opt-in flags, forwarded read-only so Settings > Labs
// reports the same trusted environment the native sidecars inherit.
const hostRustKernelFlags = selectHostRustKernelFlags(process.env)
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
let initialWorkspaceId; let initialSourceBinding = null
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
  const initialSourceRaw=process.env.FORMA_LOCAL_SOURCE_BINDING; initialSourceBinding=initialSourceRaw?sanitizeInitialSourceBinding(initialSourceRaw):null; if(initialSourceRaw&&!initialSourceBinding)throw new Error('Invalid local source launch')
  if(!/^[0-9a-f-]{36}$/.test(initialWorkspaceId||'')){
    cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
    peerProfilePath = null
    throw new Error('Invalid local document launch')
  }
}
const localChildren=new Set()
let pendingPeerLaunches = 0
let window
let rendererReady = false
const diagnosticsProfileRoot = peerProfilePath && sharedProfileRoot === peerProfilePath ? primaryUserData : sharedProfileRoot
const hostDiagnosticEnabled = hostErrorLogEnabled(process.env)
const hostDiagnostic = createHostDiagnosticLog({
  enabled: hostDiagnosticEnabled, directory: path.join(diagnosticsProfileRoot, 'diagnostics'), dedupeWindowMs: 30_000,
  canPush: () => Boolean(window && !window.isDestroyed?.() && rendererReady),
  push: row => { window.webContents?.send?.('design-desktop:diagnostics-record', row) },
})
const hostErrors = configureHostErrorLog({
  enabled: hostDiagnosticEnabled, directory: path.join(diagnosticsProfileRoot, HOST_ERROR_LOG_DIRECTORY),
  onRecord: row => hostDiagnostic.record({ time: row.time, severity: normalizeDiagnosticSeverity(row.severity), component: 'desktop', code: 'HOST_ERROR', operation: row.operation }),
})
const lifecycleLog = createLifecycleLogger()
configureLocalCrashReporter({ crashReporter, app, env: process.env, crashesDirectory: path.join(diagnosticsProfileRoot, 'crash-dumps'), log: lifecycleLog })
const isShuttingDownHost = () => ({ quitRequested, permitClose: !!shutdownPromise || permitClose })
reportSecondaryRendererGone = createSecondaryRendererGoneReporter({ lifecycleLog, hostDiagnostic, isShuttingDown: isShuttingDownHost })
const subprocessDiag = createHostSubprocessDiagnostics({ lifecycleLog, hostDiagnostic, isShuttingDown: isShuttingDownHost })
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
    // Never print the legacy profile path (it contains the local home directory).
    // Success metadata stays behind the explicit host diagnostics switch.
    if (migrated && hostErrorLogEnabled(process.env)) console.log(`[design-desktop] Legacy user data migrated (${migrated.copied.length} files)`)
  } catch {
    hostErrors('legacy-user-data-migration')
  }
}
if (!desktopProfile && peerWindowId === undefined && typeof app.setPath === 'function') {
  app.setPath('userData', app.getPath('userData'))
}
if (process.platform === 'darwin') app.setName('Futureox Design')
// Linux draws its own app menu bar. Keep Electron on the window menu model so
// the global-menu registrar cannot register display-only accelerators that
// ignore `registerAccelerator: false` and fire a second Delete command (#5199).
if (process.platform === 'linux') process.env.ELECTRON_FORCE_WINDOW_MENU_BAR = '1'
const localePreferencePath = () => path.join(sharedProfileRoot, 'interface-locale-v1.json')
const appearancePreferencePath = () => path.join(sharedProfileRoot, 'interface-appearance-v1.json')
let appearanceStateWrites = Promise.resolve()
const savingPreferencesPath = () => path.join(sharedProfileRoot, 'saving-preferences-v1.json')
const safeMode = safeModeRequested({ argv: process.argv, env: process.env, platform: process.platform })
let savingPreferences = { autoSave: true, autosaveIntervalMs: 3000, recoveryLimit: 16 }
const recentDocuments = new RecentDocumentsStore({
  // macOS uses the native role-based Open Recent menu and app.addRecentDocument;
  // the JSON mirror only feeds the Windows/Linux menus, so skip its startup read
  // and per-open fsync on darwin while preserving the in-memory API.
  filePath: process.platform === 'darwin' ? undefined : path.join(sharedProfileRoot, 'recent-documents-v1.json'),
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
let smokeProtocolFailures = 0
let backend
let backendEpoch = 0
const sqliteCodec = createWorkspaceSqliteCodec({ onWorkerFailure: subprocessDiag.onSqliteWorkerFailure })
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
let pendingStartupCandidate
let pendingStartupWorkspaceDb
async function releasePendingStartupCandidate() {
  const candidate = pendingStartupCandidate
  pendingStartupCandidate = undefined
  pendingStartupWorkspaceDb = undefined
  if (candidate) await candidate.stop().catch(() => {})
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
  sidecar.on?.('unavailable', (error) => { backendEpoch += 1; subprocessDiag.onSidecarUnavailable(error) })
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
      lifecycleLog('sidecar-respawn-exhausted', { count: backendRespawnTimestamps.length })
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
        await next.request('recovery.configure', { limit: savingPreferences.recoveryLimit }).catch(() => { hostErrors('saving-preferences-apply') })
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
  profileRoot: app.getPath('userData'), dialog: fileDialog, messageBox: hostMessageBox, getWindow: () => window,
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
  codeConnect: { storePath: () => path.join(app.getPath('userData'), 'code-connect-v1.json') },
  workspace: {
    getRoot: () => workspaceRoots.current,
    verifyRoot: root => workspaceRoots.verify(root),
    status: () => workspaceRoots.status(),
    select: useDefault => workspaceRootTask(() => stageWorkspaceRoot(useDefault)),
    activate: selectionId => workspaceRootTask(() => activateWorkspaceRoot(selectionId)),
  },
  ipcMain, getWindow: () => window, assertSender, dialog: fileDialog, messageBox: hostMessageBox, clipboard,
  getLocale: () => interfaceLocale,
  openPermissions: () => sendCommand('automation-settings'),
  figmaMcp: config => startDesktopFigmaMcp(config, app.isPackaged ? process.resourcesPath : undefined), sketchMcp: config => startDesktopSketchMcp(config, app.isPackaged ? process.resourcesPath : undefined),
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
let admitPicked = async () => { throw Object.assign(new Error('Native file admission unavailable'), { code: 'INVALID_PATH' }) }
const admitPickedForHost = (file, extensions) => admitPicked(file, extensions)
const sketchSessions = new SketchSessionHost((method, params) => backend.request(method, params), fileDialog, () => window, () => interfaceLocale, () => backendEpoch, filePath => watchExternalSource('sketch', filePath), hostMessageBox, admitPickedForHost)
const largeDocuments = new LargeDocumentHost((method, params) => backend.request(method, params), fileDialog, () => window, () => backend.cancelLargeDocument(), () => interfaceLocale, () => backendEpoch, filePath => watchExternalSource('large', filePath), transferBudget, admitPickedForHost)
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
let peerQuitReadyRequestId = null
let pendingParentMergeId = null
let approvedMergeRequestId = null; let mergeCommitRequestId = null; let peerInitialSourceHandle = null
let mergeAllPending = false
let childrenQuitPending = false
const recoverySlots = new RecoverySlots()
let shutdownPromise
let shutdownComplete = false
let quitRequested = false
function processExitReason(reason) { return ['clean-exit','abnormal-exit','killed','crashed','oom','launch-failed','integrity-failure','memory-eviction'].indexOf(reason)+1 }
const gpuCrashTracker = createGpuCrashTracker()
app.on('child-process-gone', createChildProcessGoneHandler({
  lifecycleLog,
  gpuCrashTracker,
  terminalDiagnostics,
  hostDiagnostic,
  isShuttingDown: () => ({ quitRequested, permitClose }),
  sendGpuGone: status => { if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:gpu-process-gone', status) },
}))
process.on('uncaughtExceptionMonitor', (error) => { lifecycleLog('uncaught-exception', { code: classifyHostErrorCode(error) }); hostDiagnostic.recordFatalSync({ component: 'runtime', code: 'UNCAUGHT_ERROR', severity: 'error' }) })
process.on('unhandledRejection', (reason) => { lifecycleLog('unhandled-rejection', { code: classifyHostErrorCode(reason) }); hostDiagnostic.record({ component: 'runtime', code: 'UNHANDLED_REJECTION', severity: 'error' }, { direct: true }) })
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
let requestWindowCloseForRenderer = intent => { if (window && !window.isDestroyed()) window.close() }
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
const fileFilters = () => [{ name: desktopText[interfaceLocale].designFileFilter, extensions: ['fd'] }]
const IMPORT_DESIGN_EXTENSIONS = new Set(['.json', '.svg', '.svgz', '.ai', '.fig', '.jam', '.deck', '.sketch', '.pdf'])
const IMPORT_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.heic', '.heif', '.avif', '.psd'])
const IMPORT_FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.otc', '.woff', '.woff2'])
const RASTER_IMPORT_BYTE_LIMIT = 8 * 1024 * 1024
const IMPORT_FONT_BYTE_LIMIT = hostResourceLimits().maxDocumentFontBytes
const IMPORT_PICKED_FONT_COUNT_LIMIT = hostResourceLimits().maxDocumentFonts
const IMPORT_PICKED_FONT_TOTAL_BYTES = hostResourceLimits().maxDocumentFontTotalBytes
const SVG_IMPORT_BYTE_LIMIT = hostResourceLimits().maxExportFileBytes
const IMPORT_INPUT_MAX_BYTES = 1024 ** 3
const PERMANENT_PENDING_ERROR_CODES = new Set([
  'NOT_FOUND', 'INVALID_PATH', 'INVALID_DOCUMENT', 'DOCUMENT_TOO_LARGE', 'IMAGE_TOO_LARGE',
  'UNSUPPORTED_FORMAT', 'EACCES', 'ENOENT', 'TOO_LARGE', 'DOCUMENT_RESOURCE_LIMIT', 'SKETCH_ARCHIVE_TOO_LARGE',
])
const openFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'ai', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'ai', 'pdf', 'json'] },
  { name: desktopText[interfaceLocale].imageFilesFilter, extensions: [...IMPORT_IMAGE_EXTENSIONS].map(ext => ext.slice(1)) },
]
const openDesignFileFilters = () => [
  { name: desktopText[interfaceLocale].allDesignFilesFilter, extensions: ['fd', 'sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'ai', 'pdf', 'json'] },
  ...fileFilters(),
  { name: desktopText[interfaceLocale].importFilesFilter, extensions: ['sketch', 'fig', 'jam', 'deck', 'svg', 'svgz', 'ai', 'pdf', 'json'] },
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
    changed: !!access.changed, missing: !!access.missing,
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
    catch (error) { if (!current.missing && RecoverySlots.missingPollError(error)) { current.missing = true; publishFileAccess(handle, { missing: true, changed: true }) } return }
    const wasMissing = !!current.missing; current.missing = false
    const changed = !!polled.changed && polled.hash !== current.hash
    const accessChanged = wasMissing || !!polled.readonly !== !!current.readonly || !!polled.externalLock !== !!current.externalLock || !!polled.immutable !== !!current.immutable
    current.readonly = !!polled.readonly
    current.externalLock = !!polled.externalLock
    current.immutable = !!polled.immutable
    if (changed && !current.changeNotified) {
      current.changeNotified = true
      publishFileAccess(handle, { ...polled, changed: true, missing: false })
    } else if (accessChanged) publishFileAccess(handle, { ...polled, changed: false, missing: false })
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
  const channel = kind === 'large' ? 'design-desktop:large-source-changed' : 'design-desktop:sketch-source-changed'; let last
  try { last = statSync(filePath).mtimeMs } catch { return }
  const notify = () => {
    let mtime
    try { mtime = statSync(filePath).mtimeMs } catch { return }
    if (mtime === last) return
    last = mtime
    // Deliver directly to the active large/native source workspace instead of
    // the generic file-access channel used by ordinary .fd editors.
    if (window && !window.isDestroyed()) window.webContents.send(channel, { changed: true })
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
const deepLinkQueue = createDeepLinkQueue({
  canSchedule: () => hostReady && !quitRequested && !shutdownComplete,
  isClosing: () => closePending,
  canDeliver: () => Boolean(window && !window.isDestroyed() && rendererReady && !closePending && !quitRequested && !shutdownComplete),
  hasReadyWindow: () => Boolean(window && !window.isDestroyed() && rendererReady),
  focusWindow: () => { if (window.isMinimized()) window.restore(); window.focus() },
  openWindow: () => createWindow(),
  deliver: link => window.webContents.send('design-desktop:deep-link', link),
  reportError: reportWindowError,
})
const flushPendingDeepLinks = () => deepLinkQueue.flush()
const enqueueDeepLink = rawUrl => deepLinkQueue.enqueue(rawUrl)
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
  void hostMessageBox(undefined, { type: 'warning', message: desktopText[interfaceLocale].tooManyPendingFiles })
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
const imageSegmentation = createImageSegmentationHost()
registerMethods('image-segmentation', imageSegmentation, [
  ['status', 'status', true], ['remove-background', 'removeBackground'], 'cancel',
])
const designAgentBin = resolveDesignAgentBinary({
  resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
})
const designAgent = createDesignAgentHost({
  bin: designAgentBin,
  storePath: () => path.join(sharedProfileRoot, 'design-agent-providers.json'),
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
  storePath: () => path.join(sharedProfileRoot, 'mcp.json'),
  allowExplicitLoopback: true,
})
registerMethods('external-mcp', externalMcp, [
  ['list', 'list', true], 'upsert', ['import-json', 'importJson'], 'remove',
  ['set-trust', 'setTrust'], 'connect', 'disconnect', 'call', 'cancel',
])
const designSkills = createDesignSkillsHost({
  skillsDir: () => path.join(sharedProfileRoot, 'design-skills'),
  locale: () => interfaceLocale,
})
registerMethods('design-skills', designSkills, [['list', 'list', true], 'load', 'save', 'remove', 'toggle']); const speechToText = createSpeechToTextHost({ policyPath: () => path.join(app.getPath('userData'), 'design-speech.json') }); registerMethods('design-speech', speechToText, [['status', 'status', true]])
const designMemory = createDesignMemoryHost({
  storePath: () => path.join(sharedProfileRoot, 'design-memory.json'),
})
registerMethods('design-memory', designMemory, [
  ['list', 'list', true], ['set-enabled', 'setEnabled'], 'add', 'update', 'remove',
  ['clear', 'clear', true], 'search',
])
const designKnowledge = createDesignKnowledgeHost({
  storePath: () => path.join(sharedProfileRoot, 'design-knowledge.json'),
})
registerMethods('design-knowledge', designKnowledge, [['list', 'list', true], 'add', 'update', 'remove', 'search']); registerContextHosts({ registerMethods, showOpenDialog: dialog.showOpenDialog.bind(dialog), getWindow: () => window, chooseFolderTitle: () => desktopText[interfaceLocale].chooseFolderTitle, userDataPath: () => app.getPath('userData'), resourcesRoot: () => app.isPackaged ? process.resourcesPath : assets, env: process.env, platform: process.platform })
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
  session, BrowserWindow, ipcMain, shell, nativeTheme, getWindow: () => window, isSketch: () => interfaceMode === 'sketch', onRendererGone: onSecondaryRendererGone,
  root: rendererRoot, preload: path.join(here, 'prototype-preload.cjs'), mime: MIME, renderPolicyArguments: () => prototypeRenderPolicyArguments({ window, screen, cpuOnly, gpuPreference, hdrDisplay, imageMips, imageAtlas, displayDither, hostRustKernelFlags, displayProbe, gpuWorkingBudgetMiB, gpuBudgetMaxMiB, cpuTileWorkers: desktopMemoryPolicy.cpuTileWorkers }),
})
const assistantWindow = createAssistantWindow({
  session, BrowserWindow, ipcMain, getWindow: () => window, root: rendererRoot, nativeTheme, onRendererGone: onSecondaryRendererGone,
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
  const next = parseEditHistory(value)
  if (sameEditHistory(next, editHistory)) return { status: 'ok' }
  editHistory = next
  if (hostReady) {
    if (applyEditHistoryMenuLabels(editorMenuItems, interfaceLocale, editHistory)) refreshEditorMenu(undefined, true)
    else rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-interface-mode', value => {
  const update = parseInterfaceModeUpdate(value, {
    ...sketchViewMenuState(), sketchPause: sketchSmartLayoutPause,
    figmaView, figmaReview, editHistory, shortcutOverrides,
  })
  const modeChanged = update.mode !== interfaceMode
  // Older renderers only send a layout name. Use that layout's default on
  // transitions, but retain an explicit user choice on same-mode updates.
  const nextProfile = update.shortcutProfile ?? (modeChanged ? layoutProfile(update.mode) : shortcutProfile)
  const profileChanged = nextProfile !== shortcutProfile
  if (modeChanged) {
    const layout = desktopWindowLayout()
    const constrain = layout && window && !window.isDestroyed()
    if (constrain) {
      if (!restoreLayoutWidth) windowLayoutWidths[layout] = window.getNormalBounds().width
      restoreLayoutWidth = true
    }
    interfaceMode = update.mode
    pluginHost.onInterfaceModeChanged()
    if (constrain) { constrainEditorWindow(window); void saveWindowState(window) }
    if (update.mode !== 'sketch') prototypeWindow.close()
  }
  if (update.sketch) ({
    sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
    sketchFrameOrder, sketchLibrarySwap, sketchLibraryEdit,
  } = update.sketch)
  if (update.sketchPause !== undefined) sketchSmartLayoutPause = update.sketchPause
  if (update.figmaView) { figmaView = update.figmaView; session?.fromPartition?.('persist:forma-desktop')?.setSpellCheckerEnabled?.(figmaView.spellCheck !== false) }
  if (update.figmaReview) figmaReview = update.figmaReview
  if (update.editHistory) editHistory = update.editHistory
  shortcutOverrides = update.shortcutOverrides !== undefined ? update.shortcutOverrides : modeChanged ? {} : shortcutOverrides; shortcutProfile = nextProfile
  if (modeChanged || profileChanged || update.changed) rebuildApplicationMenu()
  return { status: 'ok' }
}, false)
register('set-shortcut-profile', value => {
  const next = parseShortcutProfile(value)
  if (next !== shortcutProfile) {
    shortcutProfile = next
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
// The custom menu can request display metadata, never a host action by id.
register('linux-menu-model', value => {
  if (value !== undefined || (process.platform !== 'linux' && process.platform !== 'win32')) throw new Error('Invalid menu request')
  const groups = linuxCommandMenu({
    platform: process.platform, interfaceMode, interfaceLocale, figmaKeyboardLayout, shortcutProfile, sketchView, figmaView, figmaPropertyLabels,
    figmaReview, guidesLocked, editHistory, sketchLibrarySwap, sketchPrototypeMenu,
    sketchLibraryEdit, sketchFrameOrder, sketchSmartLayoutPause,
    sketchPathAction: sketchPathActionForMenu(true), sketchThumbnailChecked, sketchStackState,
    sketchSharedStyleState, shortcutOverrides, enabled: editorMenuState?.mode === interfaceMode ? editorMenuState.enabled : undefined,
    sketchCapabilities: editorMenuState?.mode === 'sketch' ? editorMenuState.sketchCapabilities : undefined,
    appearance: appearanceState().themeSource, autoSave: savingPreferences.autoSave, localPlugins: pluginHost.getLocalPlugins(),
  })
  return { status: 'ok', mode: interfaceMode, locale: interfaceLocale, groups }
}, false)
register('recent-items', value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  if (process.platform === 'darwin') return { status: 'ok', items: [] }
  const paths = recentDocuments.list()
  return {
    status: 'ok',
    items: paths.slice(0, 10).map((filePath, index) => ({
      index, label: recentMenuItemLabel(filePath, paths, process.platform),
    })),
  }
}, false)
register('open-recent', value => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid recent document')
  const filePath = recentDocuments.list()[value]
  if (!filePath || !enqueueNativeFile(filePath)) throw new Error('Recent document unavailable')
  return { status: 'ok' }
}, false)
register('clear-recent', value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  clearRecentDocuments()
  return { status: 'ok' }
}, false)
register('window-close', value => {
  if (value !== 'tab' && value !== 'window') throw new Error('Invalid close request')
  requestWindowCloseForRenderer(value)
  return { status: 'ok' }
}, false)
register('app-quit', value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  app.quit()
  return { status: 'ok' }
}, false)
register('set-editor-menu-state', value => {
  editorMenuState = parseEditorMenuState(value, editorMenuCommands)
  refreshEditorMenu(undefined, true)
  return { status: 'ok' }
}, false)
register('set-sketch-view-options', value => {
  const parsed = parseSketchViewOptions(value, sketchViewMenuState())
  if (parsed.changed) {
    ({
      sketchView, sketchThumbnailChecked, sketchStackState, sketchSharedStyleState,
      sketchFrameOrder, sketchLibrarySwap, sketchLibraryEdit,
    } = parsed.state)
    if ((interfaceMode === 'sketch' || parsed.pixelPreviewSpecified) && !refreshSketchViewMenu())
      rebuildApplicationMenu()
  }
  return { status:'ok' }
}, false)
register('set-pixel-preview', value => {
  if (typeof value !== 'boolean') throw new TypeError('Unsupported pixel preview state')
  if (value !== sketchView.pixelPreview || value !== figmaView.pixelPreview) {
    sketchView = { ...sketchView, pixelPreview: value }
    figmaView = { ...figmaView, pixelPreview: value }
    if ((interfaceMode === 'sketch' ? !refreshSketchViewMenu() : !refreshFigmaViewMenu()))
      rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-sketch-smart-layout-pause', value => {
  const pause = parseSmartLayoutPause(value)
  if (pause !== sketchSmartLayoutPause) {
    sketchSmartLayoutPause = pause
    rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-review-visibility', value => {
  const parsed = parseFigmaReviewVisibility(value, figmaReview)
  if (parsed.changed) {
    figmaReview = parsed.state
    if (interfaceMode === 'figma' && !refreshFigmaViewMenu()) rebuildApplicationMenu()
  }
  return { status: 'ok' }
}, false)
register('set-figma-view-options', value => {
  const parsed = parseFigmaViewOptions(value, figmaView)
  if (parsed.changed) {
    figmaView = parsed.state; session?.fromPartition?.('persist:forma-desktop')?.setSpellCheckerEnabled?.(figmaView.spellCheck !== false)
    if (interfaceMode === 'figma' && !refreshFigmaViewMenu()) rebuildApplicationMenu()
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
    if (!/^[a-z][a-z0-9-]{1,64}$/.test(command) || typeof combo !== 'string' || !isNativeShortcutCombo(combo)) {
      throw new TypeError('Invalid shortcut override entry')
    }
    next[command] = combo
  }
  const changed = Object.keys(next).length !== Object.keys(shortcutOverrides).length ||
    Object.entries(next).some(([command, combo]) => shortcutOverrides[command] !== combo)
  shortcutOverrides = next
  if (changed && hostReady) rebuildApplicationMenu()
  return { status: 'ok' }
}, false)
register('saving-preferences-set', async value => {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['autoSave', 'autosaveIntervalMs', 'recoveryLimit'].includes(key)) || (value.autoSave !== undefined && typeof value.autoSave !== 'boolean') ||
      !Number.isSafeInteger(value.autosaveIntervalMs) || value.autosaveIntervalMs < 1000 || value.autosaveIntervalMs > 60000 ||
      !Number.isSafeInteger(value.recoveryLimit) || value.recoveryLimit < 1 || value.recoveryLimit > 64)
    throw new TypeError('Invalid saving preferences')
  savingPreferences = normalizeSavingPreferences(value)
  await writeFileAtomic(savingPreferencesPath(), JSON.stringify({ version: 1, ...savingPreferences }), { mode: 0o600 }).catch(() => { hostErrors('saving-preferences-save') })
  if (backend) await backend.request('recovery.configure', { limit: savingPreferences.recoveryLimit }).catch(() => { hostErrors('saving-preferences-apply') })
  if (hostReady) rebuildApplicationMenu()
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
register('printers-list', async value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  const contents = window?.webContents
  if (!contents || typeof contents.getPrintersAsync !== 'function') return { status: 'ok', printers: [] }
  const rows = await contents.getPrintersAsync().catch(() => [])
  const printers = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = typeof row?.name === 'string' ? row.name.trim().slice(0, 256) : ''
    if (!name || /[\u0000-\u001f\u007f]/.test(name)) continue
    printers.push({ name, isDefault: row.isDefault === true })
  }
  return { status: 'ok', printers: printers.slice(0, 64) }
}, false)
register('print-document', async value => runHostPrint({
  BrowserWindow,
  dialog: fileDialog, messageBox: hostMessageBox,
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
register('appearance-set', async value => {
  if (value !== 'light' && value !== 'dark' && value !== 'system')
    return resultError({ code: 'INVALID' }, interfaceLocale)
  nativeTheme.themeSource = value
  const payload = broadcastAppearance()
  rebuildApplicationMenu()
  const persist = appearanceStateWrites
    .then(async () => {
      await writeInterfaceAppearance(appearancePreferencePath(), value)
    })
    .catch(() => { hostErrors('appearance-preference-save') })
  appearanceStateWrites = persist
  await persist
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
  isQuitRequested: () => quitRequested, safeMode,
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
register('diagnostics-read', async () => hostDiagnosticEnabled ? ({ok:true, data:await hostDiagnostic.read()}) : {ok:false, error:{code:'PERMISSION_DENIED'}}, false)
register('diagnostics-write', async value => hostDiagnosticEnabled ? hostDiagnostic.write(value) : {ok:false, error:{code:'PERMISSION_DENIED'}}, false)
register('diagnostics-export', async value => {
  if (typeof value !== 'string') throw new TypeError('Invalid diagnostic export')
  const result = await exportJsonWithConfirmation({ dialog: fileDialog, window, messageBox: hostMessageBox,
    text: desktopText[interfaceLocale], title: interfaceLocale === 'en' ? 'Export local error log' : '导出本地错误日志',
    filterName: desktopText[interfaceLocale].jsonDocumentFilter, defaultPath: 'local-errors.json',
    write: target => writeDiagnosticExport(target, value) })
  return result.status === 'error' ? resultError({ code: 'INVALID_PATH' }, interfaceLocale) : result
}, false)
register('diagnostics-host-read', async () => hostDiagnosticEnabled ? ({ok:true, data:JSON.stringify(readHostErrorLogSnapshot(path.join(diagnosticsProfileRoot, HOST_ERROR_LOG_DIRECTORY)))}) : {ok:false, error:{code:'PERMISSION_DENIED'}}, false)
register('diagnostics-host-export', async () => {
  if (!hostDiagnosticEnabled) return resultError({ code: 'PERMISSION_DENIED' }, interfaceLocale)
  const result = await exportJsonWithConfirmation({ dialog: fileDialog, window, messageBox: hostMessageBox,
    text: desktopText[interfaceLocale], title: desktopText[interfaceLocale].exportHostErrorLogTitle,
    filterName: desktopText[interfaceLocale].jsonDocumentFilter, defaultPath: 'host-errors.json',
    write: target => writeHostErrorLogExport(target, JSON.stringify(readHostErrorLogSnapshot(path.join(diagnosticsProfileRoot, HOST_ERROR_LOG_DIRECTORY)))) })
  return result.status === 'error' ? resultError({ code: 'INVALID_PATH' }, interfaceLocale) : result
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
  transferBudget, resourcesRoot: app.isPackaged ? process.resourcesPath : assets,
  cpuOnly,
  timeoutMs: nativeRenderTimeoutMs, gpuPreference,
  get gpuWorkingBudgetMiB() { return gpuWorkingBudgetMiB }, pipelineCacheDir: path.join(app.getPath('userData'), 'gpu-pipeline-cache'),
  assertSender: (event) => assertSender(event, window), onDiagnostic: subprocessDiag.onNativeRenderExited,
})
const closeNativePreparation = registerNativePreparation(ipcMain, {
  transferBudget, resourcesRoot: app.isPackaged ? process.resourcesPath : assets, assertSender: event => assertSender(event, window),
  resolveSourceSnapshot: (token, senderId) => largeDocuments.resolveCanvasSnapshot(token, senderId),
  sourceBitmaps: senderId=>largeDocuments.bitmapGrant(senderId,workspaceRoots.config(workspaceRoots.current).recoveryDir),
  utilityProcess, isPackaged: app.isPackaged, onDiagnostic: subprocessDiag.onPreparationExited,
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
register('live-initial',()=>{ if(initialWorkspaceId&&initialSourceBinding&&!peerInitialSourceHandle){ peerInitialSourceHandle=grant(initialSourceBinding.path,initialSourceBinding.hash,undefined,undefined,initialSourceBinding.path,{readonly:initialSourceBinding.readonly,immutable:initialSourceBinding.immutable,externalLock:initialSourceBinding.externalLock}); grants.get(peerInitialSourceHandle).accepted=true; activeHandle=peerInitialSourceHandle } const source=peerInitialSourceHandle?rendererSourceTransfer(peerInitialSourceHandle,initialSourceBinding,portableSourceKey(initialSourceBinding.path)):undefined; return {status:'ok',documentId:initialWorkspaceId||null,sessionId:localSessionId,canOpenWindow:peerWindowId===undefined,...(source?{source}:{})} },false)
if (peerWindowId !== undefined && process.connected) {
  process.on('message', value => {
    const lifecycle = parsePeerLifecycleMessage(value)
    if (lifecycle?.type === 'quit-request') {
      if (shutdownComplete) return
      parentQuitRequestId = lifecycle.requestId; peerQuitReadyRequestId = null
      quitRequested = true
      if (window && !window.isDestroyed()) window.close()
      else if (windowOpening) void windowOpening.then(() => (window && !window.isDestroyed() ? window.close() : shutdown()), () => shutdown())
      else void shutdown()
    } else if (lifecycle?.type === 'quit-commit') {
      if (parentQuitRequestId !== lifecycle.requestId || peerQuitReadyRequestId !== lifecycle.requestId) return
      permitClose = true
      if (window && !window.isDestroyed()) window.close()
      else void shutdown()
    } else if (lifecycle?.type === 'quit-abort') {
      if (parentQuitRequestId !== lifecycle.requestId) return
      parentQuitRequestId = null
      peerQuitReadyRequestId = null
      quitRequested = false
      permitClose = false
      if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:close-cancelled', { requestId: lifecycle.requestId })
    } else if (lifecycle?.type === 'merge-request') {
      if (pendingParentMergeId !== null || approvedMergeRequestId !== null || mergeCommitRequestId !== null || closePending || closeFinalizing ||
          pendingWorkspaceRoot || quitRequested || shutdownComplete || !rendererReady || !window || window.isDestroyed()) {
        sendPeerLifecycleMessage(process, 'merge-response', lifecycle.requestId, { ok: false })
        return
      }
      pendingParentMergeId = lifecycle.requestId
      window.webContents.send('design-desktop:merge-request', { requestId: lifecycle.requestId })
    } else if (lifecycle?.type === 'merge-abort') {
      const matched = pendingParentMergeId === lifecycle.requestId || approvedMergeRequestId === lifecycle.requestId || mergeCommitRequestId === lifecycle.requestId
      if (pendingParentMergeId === lifecycle.requestId) pendingParentMergeId = null
      if (approvedMergeRequestId === lifecycle.requestId) approvedMergeRequestId = null
      if (mergeCommitRequestId === lifecycle.requestId) mergeCommitRequestId = null
      if (matched && window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:merge-abort', { requestId: lifecycle.requestId })
    } else if (lifecycle?.type === 'merge-commit') {
      if (approvedMergeRequestId !== lifecycle.requestId || !window || window.isDestroyed()) return
      approvedMergeRequestId = null
      const committingWindow = window, requestId = lifecycle.requestId
      void (async () => {
        const abortRenderer = () => { if (window === committingWindow && !committingWindow.isDestroyed() && rendererReady) committingWindow.webContents.send('design-desktop:merge-abort', { requestId }) }
        if (!(await sketchSessions.beforeWindowClose())) { abortRenderer(); return }
        if (!(await commitWorkspaceSwitch())) { abortRenderer(); return }
        if (window !== committingWindow || committingWindow.isDestroyed()) return
        mergeCommitRequestId = requestId
        committingWindow.webContents.send('design-desktop:merge-commit', { requestId })
      })().catch(() => hostErrors('peer-merge-commit'))
    }
  })
}
let disposePeerDisconnectGuard = () => {}
if (peerWindowId !== undefined && process.connected) {
  disposePeerDisconnectGuard = attachPeerParentDisconnectGuard(process, {
    lifecycleLog, isShuttingDown: () => shutdownComplete || !!shutdownPromise || permitClose || quitRequested,
    isDirty: () => dirty, isIsolated: () => process.env.FORMA_LOCAL_ISOLATED === '1',
    isWindowHiddenOrUnready: () => !rendererReady || !window || window.isDestroyed() || window.isVisible?.() === false,
    workspaceStorageExists: () => { try { const cfg = workspaceRoots.current ? workspaceRoots.config(workspaceRoots.current) : null; return existsSync(workspaceRoot) && (!cfg?.workspaceDb || existsSync(cfg.workspaceDb)) } catch { return false } },
    onResetParentCoordination: () => { const hadQuit = parentQuitRequestId !== null; parentQuitRequestId = null; peerQuitReadyRequestId = null; pendingParentMergeId = null; approvedMergeRequestId = null; mergeCommitRequestId = null; return hadQuit },
    onTriggerExit: (reason) => { quitRequested = true; if (reason !== 'clean-peer' || !dirty) permitClose = true; if (window && !window.isDestroyed()) window.close(); else void shutdown(); armForceExitWatchdog(app, { log: lifecycleLog }) },
  })
}
function finishApprovedClose() { if (parentQuitRequestId && !signalTermination.isTerminating()) { peerQuitReadyRequestId = parentQuitRequestId; sendPeerLifecycleMessage(process, 'quit-ready', parentQuitRequestId); return } permitClose = true; window.close() }
register('merge-response', value => {
  if (peerWindowId === undefined) return { accepted: false }
  const answer = record(value, ['requestId', 'ok', 'documents'])
  if (typeof answer.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(answer.requestId) ||
      typeof answer.ok !== 'boolean') throw new TypeError('Invalid merge response')
  if (mergeCommitRequestId !== null && answer.requestId === mergeCommitRequestId) {
    mergeCommitRequestId = null
    if (!answer.ok) return { accepted: true }
    if (!window || window.isDestroyed()) return { accepted: false }
    permitClose = true
    window.close()
    return { accepted: true }
  }
  if (pendingParentMergeId === null || answer.requestId !== pendingParentMergeId) return { accepted: false }
  const fail = () => { pendingParentMergeId = null; approvedMergeRequestId = null; sendPeerLifecycleMessage(process, 'merge-response', answer.requestId, { ok: false }); if (window && !window.isDestroyed() && rendererReady) window.webContents.send('design-desktop:merge-abort', { requestId: answer.requestId }); return { accepted: true } }
  if (!answer.ok) return fail()
  const documents = sanitizePeerMergeDocuments(answer.documents)
  const resolved = documents ? resolveRendererMergeDocuments(documents, handle => validHandle(handle) && grants.get(handle)) : null
  if (!resolved) return fail()
  pendingParentMergeId = null
  approvedMergeRequestId = answer.requestId
  sendPeerLifecycleMessage(process, 'merge-response', answer.requestId, { ok: true, documents: resolved })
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
  Object.assign(target,{hash:opened.hash,readonly:!!opened.readonly,immutable:!!opened.immutable,externalLock:!!opened.externalLock,changeNotified:false,missing:false})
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
  target.readonly=false; target.externalLock=false; target.missing=false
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
  const request=record(value,['id','source']);workspaceIdentity(request.id)
  let source; if(request.source!==undefined){ source=resolveRendererSourceTransfer(request.source,handle=>validHandle(handle)&&grants.get(handle)); if(!source)throw Object.assign(new Error('Source file binding unavailable'),{code:'SOURCE_UNAVAILABLE'}) }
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
    const id=randomUUID(),child=spawn(process.execPath,localWindowLaunchArguments({packaged:app.isPackaged,appPath:app.getAppPath(),peerId:id,cpuOnly,hdrDisplay,displayDither,imageMips,imageAtlas}),{
      detached:true,stdio:['ignore','ignore','ignore','ipc'],env:windowsDocumentChildEnvironment({...process.env,FORMA_LOCAL_WORKSPACE_ROOT:workspaceRoot,FORMA_LOCAL_PRIMARY_PROFILE:sharedProfileRoot,FORMA_LOCAL_DOCUMENT_ID:request.id,...(desktopProfile?{FORMA_LOCAL_ISOLATED:'1'}:{}),...(source?{FORMA_LOCAL_SOURCE_BINDING:encodeInitialSourceBinding(source)}:{})}),
    })
    // Track before waiting for spawn; a simultaneous native close cannot overlook it.
    localChildren.add(child)
    const dropChild = () => { localChildren.delete(child); sweepOrphanedLocalWindowProfiles(workspaceRoot) }
    child.once('exit', dropChild); child.once('error', dropChild)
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
    const documents = attachTransferredSourceDocuments(merged.documents, source => { const handle = grant(source.path, source.hash, undefined, undefined, source.path, { readonly: source.readonly, immutable: source.immutable, externalLock: source.externalLock }); grants.get(handle).accepted = true; return rendererSourceTransfer(handle, source, portableSourceKey(source.path)) })
    return { status: 'ok', documents }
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
const pickScreenColor = createScreenColorPicker({ BrowserWindow, desktopCapturer, screen, ipcMain })
register('pick-screen-color', value => {
  if (value !== undefined) throw new Error('Unexpected arguments')
  return pickScreenColor()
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
    readonly: !!opened.readonly, immutable: !!opened.immutable, externalLock: !!opened.externalLock, sourceKey: portableSourceKey(opened.path) }
})

const { admitPickedFilePath, readNativeImport, readPickedFontFile } = createNativeImportReader({
  app, workspaceRoots, largeDocuments, getWindow: () => window, profileRoots: () => [sharedProfileRoot, workspaceRoot],
  IMPORT_INPUT_MAX_BYTES, IMPORT_IMAGE_EXTENSIONS, IMPORT_DESIGN_EXTENSIONS,
  RASTER_IMPORT_BYTE_LIMIT, SVG_IMPORT_BYTE_LIMIT, IMPORT_FONT_EXTENSIONS, IMPORT_FONT_BYTE_LIMIT,
})
admitPicked = admitPickedFilePath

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
  const selected = await admitPickedFilePath(selection.filePaths[0], new Set(['.sketch']))
  if (window !== requester || requester.isDestroyed() || sketchInspectionEpoch !== epoch) return cancelled()
  if (formatForNativePath(selected) !== 'sketch') throw new Error('Choose a .sketch file')
  const documentId = randomUUID()
  // Extension is routing only. Rust reads bounded bytes and validates the actual archive.
  const result = await backend.request('sketch.inspect', { path: selected, documentId, sessionEpoch: epoch })
  if (window !== requester || requester.isDestroyed() || sketchInspectionEpoch !== epoch) return cancelled()
  return { status: 'ok', ...sketchInspection(result, documentId, epoch, path.basename(selected)) }
})

function portableAccess(opened) {
  return { readonly: !!opened.readonly, immutable: !!opened.immutable, externalLock: !!opened.externalLock, sourceKey: portableSourceKey(opened.path) }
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
register('open-file-dialog', createOpenFileDialogHandler({
  fileDialog,
  getWindow: () => window,
  desktopText,
  getLocale: () => interfaceLocale,
  cancelled,
  readPortableDesign,
  readNativeImport,
  noteRecent,
  openFileFilters,
  releaseGrant,
}))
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
registerHostFilePicker({
  register, fileDialog, getWindow: () => window, getLocale: () => interfaceLocale,
  getText: locale => desktopText[locale], record, cancelled, admitPickedFilePath, shell,
})
register('open-picked-fd', async (value) => {
  const verified = await admitPickedFilePath(record(value, ['path']).path, new Set(['.fd']))
  return readPortableDesign(verified)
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
    const normalizedName = appendMissingExtension(selection.filePath, 'fd')
    let selected = normalizedName.path
    requireFd(selected)
    await assertIndependentExport(selected,sourcePath)
    const current = await backend.request('stat', { path: selected })
    if (normalizedName.appended && current.hash !== null) {
      const overwrite = await hostMessageBox(window, {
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
    displayName: path.basename(saved.path), sourceKey: portableSourceKey(saved.path),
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
  target.hash = saved.hash; target.changeNotified = false; target.missing = false; target.readonly = false; target.externalLock = false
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
registerExports({
  register, fileDialog, cancelled, app, dialog, messageBox: hostMessageBox, nativeImage, shell,
  currentWindow: () => window, currentLocale: () => interfaceLocale,
})

register('recovery-write', async (value) => {
  const params = record(value, ['handle', 'documentId', 'documentJson', 'documentDeflate', 'displayName'])
  if (
    params.displayName !== undefined &&
    (typeof params.displayName !== 'string' || params.displayName.length > 256)
  ) {
    throw new Error('Invalid display name')
  }
  const owner = recoverySlots.owner(params, validHandle), source = params.handle === undefined ? null : await lookup(params.handle, true)
  const saved = await requestDocumentWrite('recovery.write', params, {
    recoveryId: recoverySlots.id(owner), sourcePath: source?.path ?? null, sourceHash: source?.hash ?? null,
  })
  return { status: 'ok', ...(saved.warning ? { warning: saved.warning } : {}) }
}, 'recovery')
register('recovery-clear', async (value) => {
  const params = value === undefined ? {} : record(value, ['recoveryHandle', 'documentId'])
  if (params.recoveryHandle !== undefined && (!validHandle(params.recoveryHandle) || !recoveredSources.has(params.recoveryHandle)))
    throw new Error('Unknown adopted recovery handle')
  if (params.documentId !== undefined) await recoverySlots.remove(recoverySlots.documentOwner(params.documentId), backend)
  else if (params.recoveryHandle === undefined) await recoverySlots.remove('default', backend)
  if (params.recoveryHandle) {
    await backend.request('recovery.remove', { recoveryId: recoveredSources.get(params.recoveryHandle) }); recoveredSources.delete(params.recoveryHandle)
  }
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
  const text = desktopText[interfaceLocale]
  // Read-only recovery selection. Never reattach an original writable capability.
  for (let index = 0; index < entries.length;) {
    const candidate = entries[index], prompt = RecoverySlots.prompt(text, candidate, index, entries.length, recoveryWarning, interfaceLocale)
    const { nextIndex, discardIndex, cancelIndex, name, ...dialog } = prompt
    const answer = await hostMessageBox(window, dialog)
    if (answer.response === cancelIndex) return cancelled()
    if (nextIndex >= 0 && answer.response === nextIndex) { index++; continue }
    if (answer.response === discardIndex) {
      const confirm = await hostMessageBox(window, RecoverySlots.confirm(text, name))
      if (confirm.response !== 1) return cancelled()
      await backend.request('recovery.remove', { recoveryId: candidate.recoveryId }); entries.splice(index, 1); continue
    }
    if (answer.response !== 0) return cancelled()
    const restored = await backend.request('recovery.read', { recoveryId: candidate.recoveryId }), recoveryHandle = randomUUID()
    if (recoveryGrants.size >= 16) recoveryGrants.delete(recoveryGrants.keys().next().value)
    recoveryGrants.set(recoveryHandle, { recoveryId: candidate.recoveryId, hash: restored.hash })
    return { status: 'ok', recoveryHandle, displayName: text.recoveredDisplayName(String(restored.name).slice(0, 160)), documentJson: publishedDocumentJson(restored) }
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
  // Fork the writable identity without consuming a snapshot slot yet. The source remains
  // durable and immutable, including when all recovery slots are full. A user can restore
  // and save that source to free a slot; later edits report quota errors rather than evicting.
  recoverySlots.forgetAdopted(sourceId)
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
    if (notice.state === 'saving') {
      const saveRequestId = notice.requestId
      closeTimer = setTimeout(() => {
        if (!closePending || closeFinalizing || closeRequestId !== saveRequestId || closeAcknowledgedState !== 'saving') return
        closeAcknowledgedState = null
        lifecycleLog('close-save-timeout', { timeoutMs: CLOSE_SAVE_TIMEOUT_MS, dirty, quitRequested })
        hostDiagnostic.record({ component: 'desktop', code: 'CLOSE_TIMEOUT', severity: 'error' }, { direct: true })
        void closeFallback(saveRequestId, 'save-timeout')
      }, CLOSE_SAVE_TIMEOUT_MS)
      closeTimer?.unref?.()
    }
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
        finishApprovedClose()
      } else {
        if (quitRequested) lifecycleLog('quit-cancelled', { reason: 'close-response' }, 'warn')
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
    } finally { closePending = false; closeFinalizing = false; closeAcknowledgedState = null; flushPendingDeepLinks() }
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
    await hostMessageBox(window, { type: 'error', title: desktopText[interfaceLocale].workspaceNotChanged, message: workspaceRootError(error, interfaceLocale).message, buttons: [desktopText[interfaceLocale].keepWorkspace], noLink: true })
    return false
  }
}

async function closeFallback(expectedRequestId = closeRequestId, trigger = 'watchdog-timeout') {
  if (!closePending || closeFinalizing || closeAcknowledgedState || closeRequestId !== expectedRequestId || !window || window.isDestroyed()) return
  lifecycleLog('close-fallback', { reason: trigger, dirty, quitRequested })
  hostDiagnostic.record({ component: 'desktop', code: 'CLOSE_TIMEOUT', severity: 'error' }, { direct: true })
  if (signalTermination.isTerminating()) { closePending = false; closeAcknowledgedState = null; finishApprovedClose(); return }
  const requestId = closeRequestId
  const requestWindow = window
  // A renderer that failed to load/crashed cannot approve discarding work implicitly.
  const answer = await hostMessageBox(requestWindow, {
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
      finishApprovedClose()
    } else {
      if (quitRequested) lifecycleLog('quit-cancelled', { reason: 'close-fallback' }, 'warn')
      pendingWorkspaceRoot = undefined
      quitRequested = false
      if (parentQuitRequestId) {
        sendPeerLifecycleMessage(process, 'quit-cancelled', parentQuitRequestId)
        parentQuitRequestId = null
      }
    }
  } finally { closePending = false; closeFinalizing = false; closeAcknowledgedState = null; flushPendingDeepLinks() }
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
      messageBox: hostMessageBox,
      appUrl: APP_URL,
      csp: CSP,
      mimeTypes: MIME,
      rendererRoot,
      sharedFontsRoot: app.isPackaged ? process.resourcesPath : assets,
      offlineFontPackRoot: () => path.join(sharedProfileRoot, 'offline-font-pack'),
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
    // and Linux (#2962, #5450) instead of rendering a permanent second menu row
    // above the app-owned Figma/Sketch chrome. Both platforms disable auto-hide
    // so Alt cannot reveal the native menu; the renderer draws its own app-owned
    // top menu bar instead (#3399).
    autoHideMenuBar: false,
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
        ...(imageMips ? ['--desktop-image-mips'] : []),
        ...(imageAtlas ? ['--desktop-image-atlas'] : []),
        ...(displayDither ? ['--desktop-display-dither'] : []),
        ...hostRustKernelFlagArguments(hostRustKernelFlags),
        ...displayCapabilityArguments(windowDisplay),
        ...displayFrequencyArgument(windowDisplay),
        ...(tileFrameBudgetMs === undefined ? [] : [`--core-tile-frame-budget-ms=${tileFrameBudgetMs}`]),
        ...displayProbeArguments(displayProbe),
        ...(gpuWorkingBudgetMiB === undefined ? [] : [`--core-gpu-working-budget-mib=${gpuWorkingBudgetMiB}`]), ...(gpuBudgetMaxMiB > 4096 ? [`--core-gpu-budget-max-mib=${gpuBudgetMaxMiB}`] : []),
        ...(gpuColdStartFallbackMs === undefined || cpuOnly ? [] : [`--core-gpu-cold-start-fallback-ms=${gpuColdStartFallbackMs}`]),
        ...(gpuColdStartHoldMs === undefined || gpuColdStartFallbackMs === undefined || cpuOnly ? [] : [`--core-gpu-cold-start-hold-ms=${gpuColdStartHoldMs}`]),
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
      spellcheck: true,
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
    if (!quitRequested && !permitClose && details?.reason !== 'clean-exit') {
      lifecycleLog('render-process-gone', { reason: details?.reason, exitCode: details?.exitCode, quitRequested, permitClose })
      hostDiagnostic.record({
        component: 'render',
        code: details?.reason === 'oom' ? 'OUT_OF_MEMORY' : 'RENDERER_CRASHED',
        severity: 'error',
      }, { direct: true })
    }
  })
  window.webContents.on('before-input-event', (event, input) => {
    forwardNativeEditorShortcut(event, input, {
      platform: process.platform, interfaceMode, figmaKeyboardLayout, recordingShortcut: shortcutRecording, shortcutOverrides, sendCommand,
      setIgnoreMenuShortcuts: (ignore) => ownedWindow.webContents.setIgnoreMenuShortcuts(ignore),
    })
  })
  // Editable context menus are rendered by the app-owned DOM menu (EditableContextMenuHost),
  // never as an OS-native Menu.popup.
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
  let crashRecoveryPrompted = false, rendererLoadFailed = false
  attachWindowLifecycleWatchdog(ownedWindow, {
    log: lifecycleLog,
    onLoadFinished: () => { crashRecoveryPrompted = false; rendererLoadFailed = false },
    onLoadFailed: () => { rendererLoadFailed = true },
    onUnresponsive: {
      isClosePending: () => closePending,
      handle: () => {
        hostDiagnostic.record({ component: 'render', code: 'RENDERER_UNRESPONSIVE', severity: 'error' }, { direct: true })
        if (closePending && !closeFinalizing && window === ownedWindow) { closeAcknowledgedState = null; clearTimeout(closeTimer); closeTimer = undefined; void closeFallback(closeRequestId, 'renderer-unresponsive') }
      },
    },
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    clearEditorMenuState(); applyWindowProgress(ownedWindow, -1); prototypeWindow.close(); assistantWindow.close()
    void automationBridge.close(); pluginHost.clearStorage(); dirty = true
    if (closePending && !closeFinalizing) {
      closeAcknowledgedState = null; clearTimeout(closeTimer); closeTimer = undefined
      void closeFallback(closeRequestId, 'renderer-gone')
      return
    }
    if (details?.reason === 'clean-exit' || crashRecoveryPrompted || quitRequested || permitClose ||
        smoke || inactiveAcceptance || renderCheck) return
    crashRecoveryPrompted = true
    const text = desktopText[interfaceLocale]
    const oom = details?.reason === 'oom'
    void hostMessageBox(window, {
      type: 'warning', buttons: [text.reload, text.closeWindow], defaultId: 0, cancelId: 1, noLink: true,
      message: oom ? text.rendererOutOfMemoryMessage : text.rendererCrashedMessage,
      detail: oom ? text.rendererOutOfMemoryDetail : text.rendererCrashedDetail,
      title: oom ? text.rendererOutOfMemoryTitle : text.rendererCrashedTitle,
    }).then(choice => {
      if (choice.response === 0 && window === ownedWindow && window && !window.isDestroyed()) {
        window.webContents.reload()
      }
    }).catch(() => {})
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
  requestWindowCloseForRenderer = intent => {
    if (window === ownedWindow && !ownedWindow.isDestroyed() && rendererReady && !permitClose) {
      requestRendererClose(intent === 'tab' ? 'tab' : undefined)
      return
    }
    if (window === ownedWindow && !ownedWindow.isDestroyed()) ownedWindow.close()
  }
  window.on('close', (event) => {
    void saveWindowState(ownedWindow)
    if (permitClose) return
    event.preventDefault()
    if (!rendererReady && rendererLoadFailed && !closePending && !closeFinalizing) {
      lifecycleLog('close-renderer-not-ready', { dirty, quitRequested })
      if (!dirty) { finishApprovedClose(); return }
      closePending = true; closeAcknowledgedState = null; closeRequestId = randomUUID()
      void closeFallback(closeRequestId, 'renderer-not-ready')
      return
    }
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
    imageSegmentation.dispose()
    designAgent.dispose()
    externalMcp.disconnectAll()
    pluginHost.onWindowClosed()
    petHost?.detachEditor(ownedWindow)
    clearTimeout(closeTimer)
    closeTimer = undefined
    closeAcknowledgedState = null
    pendingParentMergeId = null
    approvedMergeRequestId = null; mergeCommitRequestId = null
    clearTimeout(windowStateTimer)
    window = undefined
    rendererReady = false
    clearEditorMenuState()
    pendingCommands.length = 0
    activeHandle = undefined
    const openGrantHandles = [...grants.keys()]
    recoveryGrants.clear(); recoveredSources.clear(); recoverySlots.clearWindow()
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
      figmaView,
      figmaPropertyLabels,
      figmaReview,
      guidesLocked,
      appearance: appearanceState().themeSource,
      shortcutOverrides,
      sendCommand,
    })
    const menu = Menu.buildFromTemplate(buildApplicationMenuTemplate({
      platform: process.platform,
      interfaceMode,
      interfaceLocale,
      figmaKeyboardLayout,
      shortcutProfile,
      sketchMenu,
      figmaMenu,
      sketchView, figmaView,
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
      sketchSmartLayoutPause, autoSave: savingPreferences.autoSave,
      sketchPathAction,
      sketchThumbnailChecked,
      sketchStackState,
      sketchSharedStyleState,
      shortcutOverrides,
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
    refreshEditorMenu(focused, false, menu)
    const applied = Menu.setApplicationMenu(menu)
    applicationMenu = menu
    if ((process.platform === 'linux' || process.platform === 'win32') && window && !window.isDestroyed()) {
      // Keep the application menu for its accelerators, but never let the
      // hidden native menu bar return on Alt (#3399, #5450).
      window.setAutoHideMenuBar?.(false)
      window.setMenuBarVisibility?.(false)
    }
    notifyLinuxMenuUpdated()
    return applied
  }
  if (process.platform === 'linux' || process.platform === 'win32') {
    window.setAutoHideMenuBar?.(false)
    window.setMenuBarVisibility?.(false)
  }
  rebuildApplicationMenu()
  await window.loadURL(renderCheck?.url || APP_URL)
  window.webContents.setZoomFactor(1)
  return window
}

const signalTermination = installSignalTerminationHandler(process, app, {
  lifecycleLog, isClosePending: () => closePending, isDirty: () => dirty, isQuitRequested: () => quitRequested,
  onGracefulQuit: () => {
    if (shutdownComplete) { app.quit(); return }
    quitRequested = true; clearTimeout(closeTimer); closeTimer = undefined
    if (!dirty || !rendererReady || closePending) { permitClose = true; if (window && !window.isDestroyed()) window.close(); else void shutdown(); return }
    if (window && !window.isDestroyed()) window.close()
    else if (windowOpening) void windowOpening.then(() => { permitClose = true; if (window && !window.isDestroyed()) window.close(); else void shutdown() }, () => shutdown())
    else void shutdown()
  },
  onForceExit: () => { try { backend?.child?.kill?.('SIGTERM') } catch {} if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath) },
})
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
  app.on('activate', () => { if (hostReady && !quitRequested) void createWindow().then(() => externalMcp.autoConnectSaved()).catch(reportWindowError) })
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
            lifecycleLog('quit-cancelled', { reason: 'peer-cancelled' }, 'warn')
            quitRequested = false
            return
          }
          closePrimary()
        })
        .catch((error) => {
          lifecycleLog('quit-blocked', { reason: 'peer-failed', code: classifyHostErrorCode(error) })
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
      const savedAppearance = await readInterfaceAppearance(appearancePreferencePath())
      if (savedAppearance) nativeTheme.themeSource = savedAppearance
      try {
        const rawSaving = await readFile(savingPreferencesPath(), 'utf8')
        if (rawSaving.length <= 1024) savingPreferences = normalizeSavingPreferences(JSON.parse(rawSaving))
      } catch { /* Missing or invalid preference keeps defaults. */ }
      await recentDocuments.load()
      let verifiedBackend
      if (peerWindowId === undefined) {
        if (!smoke && !guiTest && !renderCheck && typeof app.setAsDefaultProtocolClient === 'function') {
          try { app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME) } catch { /* OS registration is best-effort in unpackaged dev runs. */ }
        }
        const selected = await workspaceRoots.startup({
          isolated: !!desktopProfile || !!renderCheck,
          openStores: async (config, signal) => {
            if (pendingStartupCandidate && pendingStartupWorkspaceDb !== config.workspaceDb)
              await releasePendingStartupCandidate()
            const candidate = pendingStartupCandidate ?? await createSessionBackend(config)
            try { await checkWorkspaceBackend(candidate, signal) }
            catch (error) {
              // A slow SQLite open keeps running after a timeout; retain the
              // same child so Retry resumes waiting instead of restarting work.
              if (error?.code === 'BACKEND_TIMEOUT' && !signal?.aborted) {
                pendingStartupCandidate = candidate
                pendingStartupWorkspaceDb = config.workspaceDb
                throw error
              }
              if (pendingStartupCandidate === candidate) await releasePendingStartupCandidate()
              else await stopCandidate(candidate)
              throw error
            }
            if (pendingStartupCandidate === candidate) {
              pendingStartupCandidate = undefined
              pendingStartupWorkspaceDb = undefined
            }
            verifiedBackend = candidate
            return async () => { verifiedBackend = undefined; await stopCandidate(candidate) }
          },
        })
        if (!selected) {
          await releasePendingStartupCandidate()
          shutdownComplete = true; app.quit(); return
        }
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
      await backend.request('recovery.configure', { limit: savingPreferences.recoveryLimit }).catch(() => { hostErrors('saving-preferences-apply') })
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
        await hostMessageBox(window, {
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
      await pluginHost.closeWatcher()
      await releasePendingStartupCandidate()
      await backend?.stop()
      await sqliteCodec.close()
      if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
      await hostDiagnostic.flush()
      app.exit(1)
    })
}

let activePluginLoadPromise
async function shutdown() {
  if (!shutdownPromise)
    shutdownPromise = (async () => {
      disposePeerDisconnectGuard()
      const stageOpts = { log: lifecycleLog, onTimeout: () => hostDiagnostic.record({ component: 'desktop', code: 'SHUTDOWN_TIMEOUT', severity: 'error' }, { direct: true }) }
      let backendStopped = true
      await runShutdownStages([
        ['plugin-load', () => activePluginLoadPromise], ['plugin-watcher', () => pluginHost.closeWatcher()],
        ['aux-hosts', () => { petHost?.dispose(); externalMcp.dispose(); powerHost?.dispose(); sourceWatch?.close() }],
        ['automation-close', () => automationBridge.close()],
        ['state-writes', () => Promise.all([windowStateWrites, localeStateWrites, appearanceStateWrites, recentDocuments.flush()])],
        ['window-cleanup', () => windowCleanup],
        ['native-helpers', () => Promise.all([closeNativeRender(), closeNativePreparation(), memoryCleaner.dispose()])],
        ['grants-release', () => Promise.all([...grants.keys()].map(handle => releaseGrant(handle)))],
        ['workspace-leave', async () => { if (backend) try { await backend.request('workspace.leave', { id: localSessionId }) } catch { hostErrors('workspace-leave') } }],
        ['startup-candidate', () => releasePendingStartupCandidate()],
        ['backend-stop', async () => { if (backend) backendStopped = await backend.stop() }],
        ['sqlite-codec', () => sqliteCodec.close()], ['directory-grants', () => directoryGrants.clear()],
      ], stageOpts)
      if (!backendStopped) hostErrors('shutdown')
      grants.clear(); recoveryGrants.clear(); recoveredSources.clear(); recoverySlots.clearWindow()
      if (peerProfilePath) cleanupLocalWindowProfile(workspaceRoot, peerProfilePath)
      else sweepOrphanedLocalWindowProfiles(workspaceRoot)
      await runShutdownStages([['host-diagnostic-flush', () => hostDiagnostic.flush()]], stageOpts)
      shutdownComplete = true; armForceExitWatchdog(app, { log: lifecycleLog }); app.quit()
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
