'use strict'
// Sandboxed preloads can require Electron, but must not expose it or ipcRenderer.
const { contextBridge, ipcRenderer, sharedTexture, webUtils } = require('electron')
// Sandboxed preload cannot import local host modules. Accept only the host's
// canonical numeric argument, with the same launch bounds as the pure parser.
const gpuBudgetMaxPrefix = '--core-gpu-budget-max-mib='
const gpuBudgetMaxArguments = process.argv.filter(value => value.startsWith(gpuBudgetMaxPrefix))
let gpuBudgetMaxMiB = 4096
if (gpuBudgetMaxArguments.length) {
  const rawMax = gpuBudgetMaxArguments.length === 1 ? gpuBudgetMaxArguments[0].slice(gpuBudgetMaxPrefix.length) : ''
  gpuBudgetMaxMiB = Number(rawMax)
  const limit = process.platform === 'win32' ? 4096 : 65536
  if (gpuBudgetMaxArguments.length !== 1 || !/^[1-9][0-9]*$/.test(rawMax) || !Number.isSafeInteger(gpuBudgetMaxMiB) || gpuBudgetMaxMiB < 256 || gpuBudgetMaxMiB > limit) throw new TypeError('Invalid trusted GPU budget ceiling')
}
const gpuBudgetPrefix = '--core-gpu-working-budget-mib='
const gpuBudgetArguments = process.argv.filter(value => value === '--core-gpu-working-budget-mib' || value.startsWith(gpuBudgetPrefix))
let gpuWorkingBudgetMiB
if (gpuBudgetArguments.length) {
  const raw = gpuBudgetArguments[0].slice(gpuBudgetPrefix.length)
  const invalid = () => new TypeError(`--core-gpu-working-budget-mib must occur once with a decimal integer from 256 to ${gpuBudgetMaxMiB} MiB`)
  if (gpuBudgetArguments.length !== 1 || !/^[1-9][0-9]*$/.test(raw)) throw invalid()
  gpuWorkingBudgetMiB = Number(raw)
  if (!Number.isSafeInteger(gpuWorkingBudgetMiB) || String(gpuWorkingBudgetMiB) !== raw || gpuWorkingBudgetMiB < 256 || gpuWorkingBudgetMiB > gpuBudgetMaxMiB) throw invalid()
}
// This can only lower the default pool ceiling. It never enables the pool.
const workerPrefix = '--core-cpu-tile-workers='
const workerArguments = process.argv.filter(value => value === '--core-cpu-tile-workers' || value.startsWith(workerPrefix))
let cpuTileWorkers
if (workerArguments.length) {
  const raw = workerArguments[0].slice(workerPrefix.length)
  if (workerArguments.length !== 1 || !/^[1-8]$/.test(raw))
    throw new TypeError('--core-cpu-tile-workers must occur once with a decimal integer from 1 to 8')
  cpuTileWorkers = Number(raw)
}
// Same canonical numeric argument and launch bounds as the host's pure parser.
const gpuColdStartPrefix = '--core-gpu-cold-start-fallback-ms='
const gpuColdStartArguments = process.argv.filter(value => value.startsWith(gpuColdStartPrefix))
let gpuColdStartFallbackMs
if (gpuColdStartArguments.length) {
  const raw = gpuColdStartArguments[0].slice(gpuColdStartPrefix.length)
  const invalid = () => new TypeError('--core-gpu-cold-start-fallback-ms must occur once with a decimal integer from 1000 to 29000 ms')
  if (gpuColdStartArguments.length !== 1 || !/^[1-9][0-9]*$/.test(raw)) throw invalid()
  gpuColdStartFallbackMs = Number(raw)
  if (!Number.isSafeInteger(gpuColdStartFallbackMs) || String(gpuColdStartFallbackMs) !== raw || gpuColdStartFallbackMs < 1000 || gpuColdStartFallbackMs > 29000) throw invalid()
}
// Same canonical numeric argument and launch bounds as the host's pure parser.
const gpuColdStartHoldPrefix = '--core-gpu-cold-start-hold-ms='
const gpuColdStartHoldArguments = process.argv.filter(value => value === '--core-gpu-cold-start-hold-ms' || value.startsWith(gpuColdStartHoldPrefix))
let gpuColdStartHoldMs
if (gpuColdStartHoldArguments.length) {
  const raw = gpuColdStartHoldArguments[0].slice(gpuColdStartHoldPrefix.length)
  const invalid = () => new TypeError('--core-gpu-cold-start-hold-ms must occur once with a decimal integer from 1000 to 180000 ms')
  if (gpuColdStartHoldArguments.length !== 1 || !/^[1-9][0-9]*$/.test(raw)) throw invalid()
  gpuColdStartHoldMs = Number(raw)
  if (!Number.isSafeInteger(gpuColdStartHoldMs) || String(gpuColdStartHoldMs) !== raw || gpuColdStartHoldMs < 1000 || gpuColdStartHoldMs > 180000) throw invalid()
}
// Sandboxed preload accepts the same finite adapter choices as the host.
const gpuAdapterPrefix = '--core-gpu-adapter-preference='
const gpuAdapterArguments = process.argv.filter(value => value === '--core-gpu-adapter-preference' || value.startsWith(gpuAdapterPrefix))
let gpuAdapterPreference
if (gpuAdapterArguments.length) {
  const raw = gpuAdapterArguments[0].slice(gpuAdapterPrefix.length)
  if (gpuAdapterArguments.length !== 1 || (raw !== 'auto' && raw !== 'integrated' && raw !== 'discrete'))
    throw new TypeError('--core-gpu-adapter-preference must occur once with auto, integrated or discrete')
  if (raw !== 'auto') gpuAdapterPreference = raw
}
function exactBareHostSwitch(flag) {
  const matches = process.argv.filter(value => value === flag || value.startsWith(`${flag}=`))
  if (matches.length > 1 || (matches.length === 1 && matches[0] !== flag))
    throw new TypeError(`${flag} must occur at most once without a value`)
  return matches.length === 1
}
const gpuColdStartReference = exactBareHostSwitch('--core-gpu-cold-start-reference')
const gpuColdStartPrograms = exactBareHostSwitch('--core-gpu-cold-start-programs')

// Same canonical numeric argument and launch bounds as the host's pure parser.
const tileFrameBudgetPrefix = '--core-tile-frame-budget-ms='
const tileFrameBudgetArguments = process.argv.filter(value => value.startsWith(tileFrameBudgetPrefix))
let tileFrameBudgetMs
if (tileFrameBudgetArguments.length) {
  const raw = tileFrameBudgetArguments[0].slice(tileFrameBudgetPrefix.length)
  const invalid = () => new TypeError('--core-tile-frame-budget-ms must occur once with a decimal integer from 1 to 34 ms')
  if (tileFrameBudgetArguments.length !== 1 || !/^[1-9][0-9]*$/.test(raw)) throw invalid()
  tileFrameBudgetMs = Number(raw)
  if (!Number.isSafeInteger(tileFrameBudgetMs) || String(tileFrameBudgetMs) !== raw || tileFrameBudgetMs < 1 || tileFrameBudgetMs > 34) throw invalid()
}
// Refresh rate of the display hosting the editor window (decimal Hz). The main
// process re-sends validated updates over design-desktop:display-frequency;
// the listener below forwards only validated decimals 1..1000 (at most 3
// decimal places) or undefined.
const displayFrequencyPrefix = '--desktop-display-frequency='
const displayFrequencyPattern = /^[1-9][0-9]{0,3}(?:\.[0-9]{1,3})?$/
const validDisplayFrequency = value => typeof value === 'number' && Number.isFinite(value) &&
  value >= 1 && value <= 1000 && Number(value.toFixed(3)) === value
const parseDisplayFrequencyArgument = raw => {
  if (!displayFrequencyPattern.test(raw)) return undefined
  const value = Number(raw)
  if (!validDisplayFrequency(value) || String(value) !== raw) return undefined
  return value
}
const displayFrequencyArguments = process.argv.filter(value =>
  value === '--desktop-display-frequency' || value.startsWith(displayFrequencyPrefix))
let displayFrequencyHz
if (displayFrequencyArguments.length) {
  const raw = displayFrequencyArguments[0].slice(displayFrequencyPrefix.length)
  const invalid = () => new TypeError('--desktop-display-frequency must occur once with a decimal number from 1 to 1000 Hz and at most 3 decimal places')
  if (displayFrequencyArguments.length !== 1) throw invalid()
  displayFrequencyHz = parseDisplayFrequencyArgument(raw)
  if (displayFrequencyHz === undefined) throw invalid()
}
const documentBudgetPrefix = '--core-document-memory-bytes='
const documentBudgetArguments = process.argv.filter(value => value.startsWith(documentBudgetPrefix))
let documentMemoryBytes
if (documentBudgetArguments.length) {
  const raw = documentBudgetArguments[0].slice(documentBudgetPrefix.length)
  documentMemoryBytes = Number(raw)
  if (documentBudgetArguments.length !== 1 || !/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(documentMemoryBytes) || documentMemoryBytes < 1024 * 1024 || documentMemoryBytes > 4 * 1024 ** 3)
    throw new TypeError('Invalid trusted document memory policy')
}
const diskAvailablePrefix = '--core-host-disk-available-bytes='
const diskTotalPrefix = '--core-host-disk-total-bytes='
const diskAvailableArguments = process.argv.filter(value => value.startsWith(diskAvailablePrefix))
const diskTotalArguments = process.argv.filter(value => value.startsWith(diskTotalPrefix))
let hostDiskBudget
if (diskAvailableArguments.length || diskTotalArguments.length) {
  if (diskAvailableArguments.length !== 1 || diskTotalArguments.length !== 1)
    throw new TypeError('Invalid trusted host disk budget')
  const available = Number(diskAvailableArguments[0].slice(diskAvailablePrefix.length))
  const total = Number(diskTotalArguments[0].slice(diskTotalPrefix.length))
  const rawAvailable = diskAvailableArguments[0].slice(diskAvailablePrefix.length)
  const rawTotal = diskTotalArguments[0].slice(diskTotalPrefix.length)
  if (!/^(?:0|[1-9][0-9]*)$/.test(rawAvailable) || !/^[1-9][0-9]*$/.test(rawTotal) ||
      !Number.isSafeInteger(available) || !Number.isSafeInteger(total) || available < 0 || total < available)
    throw new TypeError('Invalid trusted host disk budget')
  hostDiskBudget = Object.freeze({ availableBytes: available, totalBytes: total })
}
const localePrefix = '--core-interface-locale='
const localeArguments = process.argv.filter(value => value.startsWith(localePrefix))
const locale = localeArguments.length === 1 ? localeArguments[0].slice(localePrefix.length) : undefined
// Host-owned HDR display launch bit. Only the exact bare switch from the main
// process enables it; any value form or duplicate fails closed before a bridge
// is exposed, so a renderer can never relax float/HDR display presentation.
const hdrDisplayArguments = process.argv.filter(value => value === '--desktop-hdr-display' || value.startsWith('--desktop-hdr-display='))
if (hdrDisplayArguments.length > 1 || (hdrDisplayArguments.length === 1 && hdrDisplayArguments[0] !== '--desktop-hdr-display'))
  throw new TypeError('--desktop-hdr-display must occur at most once without a value')
const hdrDisplay = hdrDisplayArguments.length === 1
// Host-owned image sampling/packing launch bits. Same bare-switch shape as HDR.
const imageMipsArguments = process.argv.filter(value => value === '--desktop-image-mips' || value.startsWith('--desktop-image-mips='))
if (imageMipsArguments.length > 1 || (imageMipsArguments.length === 1 && imageMipsArguments[0] !== '--desktop-image-mips'))
  throw new TypeError('--desktop-image-mips must occur at most once without a value')
const imageMips = imageMipsArguments.length === 1
const imageAtlasArguments = process.argv.filter(value => value === '--desktop-image-atlas' || value.startsWith('--desktop-image-atlas='))
if (imageAtlasArguments.length > 1 || (imageAtlasArguments.length === 1 && imageAtlasArguments[0] !== '--desktop-image-atlas'))
  throw new TypeError('--desktop-image-atlas must occur at most once without a value')
const imageAtlas = imageAtlasArguments.length === 1
// Host-owned 8-bit display dither launch bit. Same shape as the HDR bit: only
// the exact bare switch enables it, and any value form or duplicate fails closed
// before a bridge is exposed. Absent means off, so the render policy keeps its
// existing key set for every default launch.
const displayDitherArguments = process.argv.filter(value => value === '--desktop-display-dither' || value.startsWith('--desktop-display-dither='))
if (displayDitherArguments.length > 1 || (displayDitherArguments.length === 1 && displayDitherArguments[0] !== '--desktop-display-dither'))
  throw new TypeError('--desktop-display-dither must occur at most once without a value')
const displayDither = displayDitherArguments.length === 1
// Host-owned Rust kernel opt-in flags. Only the canonical allowlisted bare
// value form is accepted; duplicates or unknown names fail closed.
const rustKernelFlagPrefix = '--desktop-rust-kernel-flag='
const rustKernelFlagNames = ['FUTUREOX_CUDA_PREVIEW', 'FUTUREOX_LINE_BASIS_STRICT']
if (process.argv.includes('--desktop-rust-kernel-flag'))
  throw new TypeError('--desktop-rust-kernel-flag must use the canonical value form')
const rustKernelFlagArguments = process.argv.filter(value => value.startsWith(rustKernelFlagPrefix))
const rustKernelEnabled = new Set()
for (const argument of rustKernelFlagArguments) {
  const name = argument.slice(rustKernelFlagPrefix.length)
  if (!rustKernelFlagNames.includes(name) || rustKernelEnabled.has(name))
    throw new TypeError('--desktop-rust-kernel-flag must name one allowlisted flag at most once')
  rustKernelEnabled.add(name)
}
const rustKernelFlags = rustKernelEnabled.size
  ? Object.freeze(Object.fromEntries(rustKernelFlagNames.map(name => [name, rustKernelEnabled.has(name)])))
  : undefined
// Host-reported window display capability. Advisory and fail-closed: malformed
// entries are dropped so the renderer keeps its CSS media-query behavior, and
// Host reported values are normalized again by the renderer, so a bad argument
// cannot inject an unrecognized color space or bit depth.
const displayArguments = prefix => process.argv.filter(value => value.startsWith(prefix))
const displayColorSpace = (() => {
  const values = displayArguments('--desktop-display-color-space=')
  if (values.length !== 1) return undefined
  const raw = values[0].slice('--desktop-display-color-space='.length)
  return raw === 'srgb' || raw === 'display-p3' ? raw : undefined
})()
const displayBitDepth = prefix => {
  const values = displayArguments(prefix)
  if (values.length !== 1) return undefined
  const raw = values[0].slice(prefix.length)
  if (!/^[1-9][0-9]*$/.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value <= 64 ? value : undefined
}
const displayDepthPerComponent = displayBitDepth('--desktop-display-depth-per-component=')
const displayColorDepth = displayBitDepth('--desktop-display-color-depth=')
// Trusted Windows probe capability (issue #2237). Same fail-closed posture as
// the Electron-reported fields: a duplicate, value form, out-of-range number, or
// malformed digest is dropped instead of being forwarded. The probe reports
// HDR state and the SDR white point; neither selects the float/HDR transport,
// which stays the explicit launch bit.
const displayBoolean = prefix => {
  const values = displayArguments(prefix)
  if (values.length !== 1) return undefined
  const raw = values[0].slice(prefix.length)
  if (raw === '1') return true
  if (raw === '0') return false
  return undefined
}
const displayHdrSupported = displayBoolean('--desktop-display-hdr-supported=')
const displayHdrEnabled = displayBoolean('--desktop-display-hdr-enabled=')
const displayBitsPerChannel = displayBitDepth('--desktop-display-bits-per-channel=')
const displaySdrWhiteNits = (() => {
  const values = displayArguments('--desktop-display-sdr-white-nits=')
  if (values.length !== 1) return undefined
  const raw = values[0].slice('--desktop-display-sdr-white-nits='.length)
  if (!/^[1-9][0-9]*$/.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value <= 100000 ? value : undefined
})()
const displayIccSha256 = (() => {
  const values = displayArguments('--desktop-display-icc-sha256=')
  if (values.length !== 1) return undefined
  const raw = values[0].slice('--desktop-display-icc-sha256='.length)
  return /^[0-9a-f]{64}$/.test(raw) ? raw : undefined
})()
const displayCapability = Object.freeze({
  ...(displayColorSpace === undefined ? {} : { colorSpace: displayColorSpace }),
  ...(displayDepthPerComponent === undefined ? {} : { depthPerComponent: displayDepthPerComponent }),
  ...(displayColorDepth === undefined ? {} : { colorDepth: displayColorDepth }),
  ...(displayHdrSupported === undefined ? {} : { hdrSupported: displayHdrSupported }),
  ...(displayHdrEnabled === undefined ? {} : { hdrEnabled: displayHdrEnabled }),
  ...(displayBitsPerChannel === undefined ? {} : { bitsPerChannel: displayBitsPerChannel }),
  ...(displaySdrWhiteNits === undefined ? {} : { sdrWhiteNits: displaySdrWhiteNits }),
  ...(displayIccSha256 === undefined ? {} : { iccSha256: displayIccSha256 }),
})
// An issued session may bind at most one pose port, one canvas-patch port, and one canvas-compile port from this top-level document.
const terminalSessions = new Set()
const canvasPatchSessions = new Set()
const canvasCompileSessions = new Set()
if (typeof window !== 'undefined') window.addEventListener('message', event => {
  if (event.source !== window || event.ports?.length !== 1) return
  if (event.data?.type === 'futureox-terminal-port-v1' && terminalSessions.delete(event.data.session)) {
    ipcRenderer.postMessage('native-preparation:terminal-port', event.data.session, [event.ports[0]])
  } else if (event.data?.type === 'futureox-canvas-patch-port-v1' && canvasPatchSessions.delete(event.data.session)) {
    ipcRenderer.postMessage('native-preparation:canvas-patch-port', event.data.session, [event.ports[0]])
  } else if (event.data?.type === 'futureox-canvas-compile-port-v1' && canvasCompileSessions.delete(event.data.session)) {
    ipcRenderer.postMessage('native-preparation:canvas-compile-port', event.data.session, [event.ports[0]])
  }
})
const diagnosticListeners = new Set()
const IPC_DIAGNOSTIC_DEDUPE_MS = 30_000
const lastIpcDiagnostics = new Map()
const clearIpcDiagnostic = name => {
  for (const key of lastIpcDiagnostics.keys()) {
    if (key.startsWith(`${name}:`)) lastIpcDiagnostics.delete(key)
  }
}
const reportDiagnostic = (code, name = '') => {
  const safeCode = typeof code === 'string' && code ? code : 'OPERATION_FAILED'
  if (name) {
    const key = `${name}:${safeCode}`
    const now = Date.now()
    const prev = lastIpcDiagnostics.get(key)
    if (prev !== undefined && now >= prev && now - prev < IPC_DIAGNOSTIC_DEDUPE_MS) return
    lastIpcDiagnostics.set(key, now)
    if (lastIpcDiagnostics.size > 64) {
      const oldest = lastIpcDiagnostics.keys().next().value
      if (oldest !== undefined) lastIpcDiagnostics.delete(oldest)
    }
  }
  for (const listener of diagnosticListeners) { try { listener({code: safeCode}) } catch {} }
}
const invoke = (name, value) => ipcRenderer.invoke(`design-desktop:${name}`, value).then(result => {
  if (!name.startsWith('diagnostics-')) {
    if (result?.status === 'error') reportDiagnostic(result.code, name)
    else if (result?.status === 'ok') clearIpcDiagnostic(name)
  }
  return result
}, error => {
  if (!name.startsWith('diagnostics-')) reportDiagnostic('OPERATION_FAILED', name)
  throw error
})
function subscribe(channel, callback, validate) {
  if (typeof callback !== 'function') throw new TypeError('Expected a callback')
  const listener = (_event, value) => {
    if (validate(value)) callback(value)
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
function interfaceEnglish() {
  try { return JSON.parse(localStorage.getItem('forma.interface-preferences.v1') || '{}').locale === 'en' }
  catch { return false }
}
contextBridge.exposeInMainWorld(
  'coreDesktop',
  Object.freeze({
    version: 1,
    // Host platform for app-owned chrome (the Linux in-app top menu bar, #3399).
    platform: ['darwin', 'win32', 'linux'].includes(process.platform) ? process.platform : undefined,
    // Sync the native window chrome (and Electron's nativeTheme) with the
    // renderer's Sketch appearance preference. The host validates the value.
    setAppearance: value => invoke('appearance-set', value),
    getSystemAppearance: () => invoke('appearance-get'),
    onSystemAppearanceChange: callback => subscribe('design-desktop:appearance-updated', callback,
      value => typeof value?.shouldUseDarkColors === 'boolean' && ['system', 'light', 'dark'].includes(value.themeSource)),
    onFileDialogState: callback => subscribe('design-desktop:file-dialog-state', callback,
      value => !!value && typeof value === 'object' && typeof value.active === 'boolean'),
    prototypePreview: Object.freeze({
      open: value => invoke('prototype-open', value),
      update: value => invoke('prototype-update', value),
      close: owner => invoke('prototype-close', owner),
      subscribe: callback => subscribe('design-desktop:prototype-event', callback,
        value => typeof value?.owner === 'string' && ['closed', 'settings', 'reveal', 'flag'].includes(value.kind)),
    }),
    assistantWindow: Object.freeze({
      open: value => invoke('assistant-open', value),
      update: value => invoke('assistant-update', value),
      close: () => invoke('assistant-close', undefined),
      subscribe: callback => subscribe('design-desktop:assistant-event', callback,
        value => typeof value?.kind === 'string' && ['prompt', 'draft', 'undo', 'plan-dismiss', 'close', 'closed', 'stop', 'permission-decision', 'write-decision'].includes(value.kind)),
    }),
    designAi: Object.freeze({
      status: () => invoke('design-ai-status'),
      configure: value => invoke('design-ai-configure', value),
      run: value => invoke('design-ai-run', value),
      cancel: value => invoke('design-ai-cancel', value),
    }),
    imageSegmentation: Object.freeze({
      status: () => invoke('image-segmentation-status'),
      removeBackground: value => invoke('image-segmentation-remove-background', value),
      cancel: value => invoke('image-segmentation-cancel', value),
    }),
    designAgent: Object.freeze({
      status: () => invoke('design-agent-status'),
      turn: value => invoke('design-agent-turn', value),
      upsert: value => invoke('design-agent-upsert', value),
      activate: value => invoke('design-agent-activate', value),
      remove: value => invoke('design-agent-remove', value),
      cancel: value => invoke('design-agent-cancel', value),
      presets: () => invoke('design-agent-presets'),
      probe: value => invoke('design-agent-probe', value),
      models: value => invoke('design-agent-models', value),
      getConfig: () => invoke('design-agent-config-get'),
      setConfig: value => invoke('design-agent-config-set', value),
      testPrivacy: value => invoke('design-agent-privacy-test', value),
      usage: () => invoke('design-agent-usage'),
      resetUsage: () => invoke('design-agent-usage-reset'),
      stream: value => invoke('design-agent-stream', value),
      abortStream: value => invoke('design-agent-stream-abort', value),
      onStreamEvent: callback => subscribe('design-desktop:design-agent-stream-event', callback,
        value => !!value && typeof value === 'object' && typeof value.streamId === 'string' && !!value.event && typeof value.event === 'object'),
    }),
    externalMcp: Object.freeze({
      list: () => invoke('external-mcp-list'),
      upsert: value => invoke('external-mcp-upsert', value),
      importJson: value => invoke('external-mcp-import-json', value),
      remove: value => invoke('external-mcp-remove', value),
      setTrust: value => invoke('external-mcp-set-trust', value),
      connect: value => invoke('external-mcp-connect', value),
      disconnect: value => invoke('external-mcp-disconnect', value),
      call: value => invoke('external-mcp-call', value),
      cancel: value => invoke('external-mcp-cancel', value),
    }),
    designSkills: Object.freeze({
      list: () => invoke('design-skills-list'),
      load: value => invoke('design-skills-load', value),
      save: value => invoke('design-skills-save', value),
      remove: value => invoke('design-skills-remove', value),
      toggle: value => invoke('design-skills-toggle', value),
    }),
    speechToText: Object.freeze({
      status: () => invoke('design-speech-status'),
    }),
    designMemory: Object.freeze({
      list: () => invoke('design-memory-list'),
      setEnabled: value => invoke('design-memory-set-enabled', value),
      add: value => invoke('design-memory-add', value),
      update: value => invoke('design-memory-update', value),
      remove: value => invoke('design-memory-remove', value),
      clear: () => invoke('design-memory-clear'),
      search: value => invoke('design-memory-search', value),
    }),
    designKnowledge: Object.freeze({
      list: () => invoke('design-knowledge-list'),
      add: value => invoke('design-knowledge-add', value),
      update: value => invoke('design-knowledge-update', value),
      remove: value => invoke('design-knowledge-remove', value),
      search: value => invoke('design-knowledge-search', value),
    }),
    makeKits: Object.freeze({
      list: () => invoke('make-kits-list'),
      save: value => invoke('make-kits-save', value),
      remove: value => invoke('make-kits-remove', value),
    }),
    localCodebase: Object.freeze({
      open: () => invoke('local-codebase-open'),
      write: value => invoke('local-codebase-write', value),
      close: value => invoke('local-codebase-close', value),
    }),
    designAttachments: Object.freeze({
      status: () => invoke('design-attachments-status'),
      transcribeAudio: value => invoke('design-attachments-transcribe-audio', value),
    }),
    codeConnect: Object.freeze({
      list: value => invoke('code-connect-list', value),
      save: value => invoke('code-connect-save', value),
      remove: value => invoke('code-connect-remove', value),
    }),
    ...(documentMemoryBytes === undefined ? {} : { documentCapacity: Object.freeze({ memoryBytes: documentMemoryBytes }) }),
    ...(hostDiskBudget === undefined ? {} : { resourceBudget: Object.freeze({
      ...(documentMemoryBytes === undefined ? {} : { memoryBytes: documentMemoryBytes }),
      diskAvailableBytes: hostDiskBudget.availableBytes,
      diskTotalBytes: hostDiskBudget.totalBytes,
    }) }),
    // Aggregate process-memory pressure from the trusted host governor. The
    // payload carries a level only; no process identifiers or byte detail.
    memory: Object.freeze({
      onPressure: callback => {
        if (typeof callback !== 'function') throw new TypeError('Expected a callback')
        const listener = (_event, value) => {
          if (value && typeof value === 'object' && (value.level === 'elevated' || value.level === 'over'))
            callback(Object.freeze({ level: value.level }))
        }
        ipcRenderer.on('design-desktop:memory-pressure', listener)
        return () => ipcRenderer.removeListener('design-desktop:memory-pressure', listener)
      },
    }),
    renderDiagnostics: process.argv.includes('--core-render-diagnostics'),
    renderDiagnosticsDetail: process.argv.includes('--core-render-diagnostics-detail'),
    plugins: Object.freeze({
      pick: value => invoke('plugins-pick', value),
      pickArchive: value => invoke('plugins-pick-archive', value),
      list: () => invoke('plugins-list'),
      remove: value => invoke('plugins-remove', value),
      setEnabled: value => invoke('plugins-set-enabled', value),
      reveal: value => invoke('plugins-reveal', value),
      showFolder: () => invoke('plugins-show-folder'),
      read: value => invoke('plugins-read', value),
      readResources: value => invoke('plugins-read-resources', value),
      execSync: value => ipcRenderer.sendSync('design-desktop:plugins-exec', value),
      runNative: value => invoke('plugins-native-run', value),
      cancelNative: value => invoke('plugins-native-cancel', value),
      onNativeHostRequest: callback => subscribe('design-desktop:native-plugin-host-request', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) &&
          /^[0-9a-f-]{36}$/.test(value.token) && typeof value.id === 'string' && typeof value.method === 'string' &&
          Object.hasOwn(value, 'params')),
      respondNativeHostRequest: value => invoke('plugins-native-host-response', value),
      sendNativeHostEvent: value => invoke('plugins-native-event', value),
      compileSource: value => invoke('plugins-compile-source', value),
      catalog: value => invoke('plugins-catalog', value),
      installCatalog: value => invoke('plugins-install-catalog', value),
      fetch: value => invoke('plugins-fetch', value),
      storage: Object.freeze({
        begin: value => invoke('plugins-storage-begin', value),
        call: value => invoke('plugins-storage-call', value),
        end: value => invoke('plugins-storage-end', value),
      }),
      openUi: value => invoke('plugins-ui-open', value),
      postUi: value => invoke('plugins-ui-post', value),
      closeUi: value => invoke('plugins-ui-close', value),
      resizeUi: value => invoke('plugins-ui-resize', value),
      setUiVisible: value => invoke('plugins-ui-visible', value),
      onUiMessage: callback => subscribe('design-desktop:plugin-ui-message', callback,
        value => !!value && typeof value === 'object' && Object.hasOwn(value, 'pluginMessage')),
      onUiDrop: callback => subscribe('design-desktop:plugin-ui-drop', callback,
        value => !!value && typeof value === 'object' && !!value.pluginDrop &&
          (Array.isArray(value.pluginDrop.items) || Array.isArray(value.pluginDrop.files))),
      onUiClosed: callback => subscribe('design-desktop:plugin-ui-closed', callback,
        value => !!value && value.closed === true),
      onUiSketchUrl: callback => subscribe('design-desktop:plugin-ui-sketch-url', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) &&
          typeof value.url === 'string' && value.url.length <= 16384 && value.url.startsWith('sketch://plugin/') &&
          !/[\u0000-\u001f\u007f]/.test(value.url)),
      onUiNotice: callback => subscribe('design-desktop:plugin-ui-notice', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) &&
          typeof value.kind === 'string' &&
          ['network-blocked', 'network-wildcard-unsupported', 'message-rejected', 'download-saved', 'download-cancelled', 'download-rejected', 'dismiss-host'].includes(value.kind) &&
          (value.filename === undefined || (typeof value.filename === 'string' && value.filename.length <= 200))),
      onLaunch: callback => subscribe('design-desktop:plugin-launch', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) && typeof value.grant === 'string' &&
          /^[0-9a-f-]{36}$/.test(value.grant) &&
          Object.keys(value).every(key => key === 'grant' || key === 'command') &&
          (value.command === undefined || (typeof value.command === 'string' && value.command.length > 0 && value.command.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value.command)))),
      onChanged: callback => subscribe('design-desktop:plugins-changed', callback,
        value => value?.changed === true),
    }),
    petConfigure: mode => invoke('pet-configure', mode),
    petEvent: event => invoke('pet-event', event),
    onPetStatus: callback => subscribe('design-desktop:pet-status', callback, value => value &&
      ['off', 'quiet', 'active'].includes(value.mode) && ['off', 'starting', 'ready', 'unavailable'].includes(value.phase) &&
      Number.isSafeInteger(value.revision) && value.revision >= 0),
    // Host-owned AC/battery state. The steady sample is the same fixed shape the
    // host sends on transitions; malformed values are dropped, never guessed.
    powerState: () => invoke('power-state'),
    onPowerState: callback => subscribe('design-desktop:power-state', callback, value => !!value && typeof value === 'object' &&
      value.version === 1 && ['ac', 'battery', 'unknown'].includes(value.state) && typeof value.adaptive === 'boolean'),
    onGpuProcessGone: callback => subscribe('design-desktop:gpu-process-gone', callback, value => !!value && typeof value === 'object' &&
      !Array.isArray(value) && Object.keys(value).length === 3 &&
      Object.hasOwn(value, 'reasonCode') && Object.hasOwn(value, 'crashCount') && Object.hasOwn(value, 'gpuDisabled') &&
      Number.isSafeInteger(value.reasonCode) && value.reasonCode >= 0 && value.reasonCode <= 8 &&
      Number.isSafeInteger(value.crashCount) && value.crashCount >= 0 && typeof value.gpuDisabled === 'boolean'),
    diagnostics: Object.freeze({ read: () => invoke('diagnostics-read'), write: value => invoke('diagnostics-write', value),
      exportJSON: value => invoke('diagnostics-export', value),
      readHost: () => invoke('diagnostics-host-read'), exportHostJSON: () => invoke('diagnostics-host-export'),
      onError: callback => { if (typeof callback !== 'function') throw new TypeError('Expected a callback'); diagnosticListeners.add(callback); return () => diagnosticListeners.delete(callback) },
      onRecord: callback => subscribe('design-desktop:diagnostics-record', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) &&
          typeof value.time === 'number' && Number.isFinite(value.time) &&
          ['error', 'warning'].includes(value.severity) &&
          typeof value.component === 'string' && value.component.length <= 32 &&
          typeof value.code === 'string' && value.code.length <= 64 &&
          (value.operation === undefined || (typeof value.operation === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value.operation)))),
    }),
    // Enabling always requires native confirmation; renderer requests cannot
    // grant external access without that per-document approval.
    automation: Object.freeze({
      status: () => invoke('automation-status'),
      config: () => invoke('automation-config'),
      configure: value => invoke('automation-configure', value),
      auditHistory: value => invoke('automation-audit-history', value),
      storageStatus: () => invoke('automation-storage-status'),
      enable: value => invoke('automation-enable', value),
      disable: () => invoke('automation-disable'),
      copyConnection: format => invoke('automation-copy-connection', ['stdio', 'codex', 'figma-stdio', 'figma-http', 'sketch-stdio', 'sketch-http'].includes(format) ? format : undefined),
      onStatus: callback => subscribe('design-desktop:automation-status', callback,
        value => value && typeof value.enabled === 'boolean'),
      register: value => invoke('automation-register', value),
      recordEdit: value => invoke('automation-record-edit', value),
      respond: value => invoke('automation-response', value),
      onRequest: callback => subscribe('design-desktop:automation-request', callback,
        value => value && typeof value.requestId === 'string' && ['capabilities', 'execute', 'host'].includes(value.kind)),
      onCancel: callback => subscribe('design-desktop:automation-cancel', callback,
        value => value && typeof value.requestId === 'string'),
    }),
    initialInterfaceLocale: locale === 'en' || locale === 'zh-CN' ? locale : undefined,
    setInterfaceLocale: locale => invoke('set-interface-locale', locale),
    setWindowTitle: title => invoke('set-window-title', title),
    setInterfaceMode: (mode, layout) => invoke('set-interface-mode', layout === undefined ? mode : { mode, ...layout }),
    ...(process.platform === 'linux' || process.platform === 'win32' ? {
      linuxMenuModel: () => invoke('linux-menu-model'),
      onMenuUpdated: callback => subscribe('design-desktop:menu-updated', callback,
        value => !!value && typeof value === 'object' && !Array.isArray(value) &&
          Object.keys(value).length === 2 &&
          (value.mode === 'figma' || value.mode === 'sketch') &&
          (value.locale === 'zh-CN' || value.locale === 'en')),
    } : {}),
    recentItems: () => invoke('recent-items'),
    openRecent: index => invoke('open-recent', index),
    clearRecentDocuments: () => invoke('clear-recent'),
    requestWindowClose: intent => invoke('window-close', intent),
    quitApplication: () => invoke('app-quit'),
    setEditorMenuState: state => invoke('set-editor-menu-state', state),
    setEditHistory: value => invoke('set-edit-history', value),
    setSketchViewOptions: value => invoke('set-sketch-view-options', value),
    setPixelPreview: active => invoke('set-pixel-preview', active),
    setSketchSmartLayoutPause: value => invoke('set-sketch-smart-layout-pause', value),
    setFigmaReviewVisibility: value => invoke('set-figma-review-visibility', value),
    setFigmaViewOptions: value => invoke('set-figma-view-options', value),
    setFigmaKeyboardLayout: layout => invoke('set-figma-keyboard-layout', layout),
    setFigmaPropertyLabels: visible => invoke('set-figma-property-labels', visible),
    setShortcutRecording: recording => invoke('set-shortcut-recording', recording),
    setShortcutOverrides: overrides => invoke('set-shortcut-overrides', overrides),
    setShortcutProfile: profile => invoke('set-shortcut-profile', profile),
    setGuidesLocked: value => invoke('set-guides-locked', value),
    setSavingPreferences: value => invoke('saving-preferences-set', value),
    setProgressBar: value => invoke('set-progress-bar', value),
    clearRepresentedFile: () => invoke('clear-represented-file'),
    listPrinters: () => invoke('printers-list'),
    printDocument: value => invoke('print-document', value),
    cancelPrintDocument: requestId => invoke('print-cancel', requestId),
    rendererReady: locale => invoke('renderer-ready', locale),
    openExternalLink: (value) => invoke('open-external-link', value),
    performTextCommand: (value) => invoke('text-command', value),
    fonts: Object.freeze({ list: (value) => invoke('fonts-list', value), refresh: () => invoke('fonts-refresh'), read: (value) => invoke('fonts-read', value) }),
    workspaceRoot: Object.freeze({
      status: () => invoke('workspace-root-status'),
      select: () => invoke('workspace-root-select'),
      useDefault: () => invoke('workspace-root-default'),
      activate: value => invoke('workspace-root-activate', value),
    }),
    revealWorkspaceLibrary: value => invoke('workspace-reveal-library', value),
    workspace: Object.freeze({
      list: (value) => invoke('workspace-list', value),
      head: (value) => invoke('workspace-head', value),
      nodes: (value) => invoke('workspace-nodes', value),
      open: (value) => invoke('workspace-open', value),
      openCurrent: (value) => invoke('workspace-open-current', value),
      commit: (value) => invoke('workspace-commit', value),
      commitDeflate: (value) => invoke('workspace-commit', value),
      commitDelta: (value) => invoke('workspace-commit-delta', value),
      trash: (value) => invoke('workspace-trash', value),
      purge: (value) => invoke('workspace-purge', value),
      emptyTrash: () => invoke('workspace-empty-trash'),
      revisions: (value) => invoke('workspace-revisions', value),
      restore: (value) => invoke('workspace-restore', value),
      labelRevision: (value) => invoke('workspace-label-revision', value),
      createMilestone: (value) => invoke('workspace-create-milestone', value),
      duplicateRevision: (value) => invoke('workspace-duplicate-revision', value),
      reveal: () => invoke('workspace-reveal'),
    }),
    // Documents opened from a disk file. The host owns the path; the renderer
    // only names the document it adopted.
    source: Object.freeze({
      save: value => invoke('source-save', value),
      open: value => invoke('source-open', value),
      reveal: value => invoke('source-reveal', value),
    }),
    live: Object.freeze({
      initial:()=>invoke('live-initial'),
      observe:value=>invoke('live-observe',value),
      openWindow:value=>invoke('live-new-window',value),
      claimWrite:value=>invoke('live-claim-write',value),
      mergeAllWindows:()=>invoke('merge-all-windows'),
      respondMerge:value=>invoke('merge-response',value),
      onMergeRequest:callback=>subscribe('design-desktop:merge-request',callback,
        value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&
          typeof value.requestId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.requestId)),
      onMergeAbort:callback=>subscribe('design-desktop:merge-abort',callback,
        value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&
          typeof value.requestId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.requestId)),
      onMergeCommit:callback=>subscribe('design-desktop:merge-commit',callback,
        value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&
          typeof value.requestId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.requestId)),
    }),
    clipboard: Object.freeze({
      read: () => invoke('clipboard-read'),
      write: (value) => invoke('clipboard-write', value),
    }),
    pickScreenColor: () => invoke('pick-screen-color'),
    renderPolicy: Object.freeze({
      cpuOnly: process.argv.includes('--core-cpu-only'),
      // Default off. The renderer pins this once; documents and render
      // requests cannot override it.
      hdrDisplay,
      // Image sampling/packing host launch bits, default off and immutable.
      imageMips,
      imageAtlas,
      // Presentation-only launch bit, default off. Only the canvas present is
      // allowed to dither; texture passes (exports/readbacks) stay exact.
      ...(displayDither ? { displayDither: true } : {}),
      ...(Object.keys(displayCapability).length ? { display: displayCapability } : {}),
      ...(rustKernelFlags ? { rustKernelFlags } : {}),
      ...(cpuTileWorkers === undefined ? {} : { cpuTileWorkers }),
      ...(gpuWorkingBudgetMiB === undefined ? {} : { gpuWorkingBudgetMiB }),
      ...(gpuAdapterPreference === undefined ? {} : { gpuAdapterPreference }),
    }),
    // Launch budget, not an execution policy: it only bounds how long the
    // first canvas waits for GPU programs before exact CPU presentation.
    ...(gpuColdStartFallbackMs === undefined ? {} : { gpuColdStartFallbackMs }),
    // Launch bound, not an execution policy: a worker that is still building
    // the first GPU programs may keep its GPU attempt this long.
    ...(gpuColdStartHoldMs === undefined ? {} : { gpuColdStartHoldMs }),
    // Launch policy, not an execution policy: a canvas may show its exact CPU
    // picture while its first GPU programs compile; the GPU takes over after.
    ...(gpuColdStartReference ? { gpuColdStartReference: true } : {}),
    // Launch policy, not an execution policy: Windows HLSL/DXC cold-start
    // shader specialization, loop compaction and post-first-frame upgrades.
    ...(gpuColdStartPrograms ? { gpuColdStartPrograms: true } : {}),
    // Trusted host tile schedule inputs. tileFrameBudgetMs is a launch-only
    // A/B pin; displayFrequencyHz updates over the validated push channel.
    ...(tileFrameBudgetMs === undefined ? {} : { tileFrameBudgetMs }),
    ...(displayFrequencyHz === undefined ? {} : { displayFrequencyHz }),
    onDisplayFrequency: callback => subscribe('design-desktop:display-frequency', callback,
      value => value === undefined || validDisplayFrequency(value)),
    preparation: Object.freeze({
      terminalPortV1: typeof window !== 'undefined' && typeof ipcRenderer.postMessage === 'function',
      canvasPatchPortV1: typeof window !== 'undefined' && typeof ipcRenderer.postMessage === 'function',
      canvasCompilePortV1: typeof window !== 'undefined' && typeof ipcRenderer.postMessage === 'function',
      open: async () => {
        const session = await ipcRenderer.invoke('native-preparation:open')
        if (typeof session === 'string') {
          terminalSessions.add(session)
          canvasPatchSessions.add(session)
          canvasCompileSessions.add(session)
        }
        return session
      },
      cancel: (session, cancellationId) => ipcRenderer.invoke('native-preparation:cancel', session, cancellationId),
      request: (session, request) => ipcRenderer.invoke('native-preparation:request', session, request),
      close: session => { terminalSessions.delete(session); canvasPatchSessions.delete(session); canvasCompileSessions.delete(session); return ipcRenderer.invoke('native-preparation:close', session) },
    }),
    documentCodec: Object.freeze({
      // The persistent codec worker serializes plain admitted objects with JSON.stringify.
      encoding: 'json-stringify-v1',
      // Versioned exact JSON.parse contract, including the trusted resource-aware input allowance.
      decoding: 'json-parse-v1',
      encode: value => ipcRenderer.invoke('native-document:encode', value),
      encodeIncremental: value => ipcRenderer.invoke('native-document:encode-incremental', value),
      decode: value => ipcRenderer.invoke('native-document:decode', value),
      reset: () => ipcRenderer.invoke('native-document:reset'),
    }),
    nativeRender: Object.freeze({
      motionAvailable: () => ipcRenderer.invoke('native-render:motion-available'),
      load: (value) => ipcRenderer.invoke('native-render:load', value),
      patch: (patchJson) => ipcRenderer.invoke('native-render:patch', patchJson),
      applyInteractionTransforms: (transforms) =>
        ipcRenderer.invoke('native-render:interaction-transforms', transforms),
      frame: (options, pan, intent, transport) =>
        transport === undefined
          ? ipcRenderer.invoke('native-render:frame', options, pan, intent)
          : ipcRenderer.invoke('native-render:frame', options, pan, intent, transport),
      stop: () => ipcRenderer.invoke('native-render:stop'),
      stats: () => ipcRenderer.invoke('native-render:stats'),
      onSharedTextureFrame: (callback) => {
        if (typeof callback !== 'function') throw new TypeError('Expected a callback')
        if (!sharedTexture || typeof sharedTexture.setSharedTextureReceiver !== 'function') {
          return () => {}
        }
        let active = true
        sharedTexture.setSharedTextureReceiver(async (received, meta) => {
          const imported = received?.importedSharedTexture
          if (!active || !imported) {
            try { imported?.release?.() } catch {}
            return
          }
          let released = false
          const release = () => {
            if (released) return
            released = true
            try { imported.release() } catch {}
          }
          const payload = Object.freeze({
            frameId: typeof meta?.frameId === 'number' && Number.isSafeInteger(meta.frameId) ? meta.frameId : 0,
            width: typeof meta?.width === 'number' && Number.isSafeInteger(meta.width) ? meta.width : 0,
            height: typeof meta?.height === 'number' && Number.isSafeInteger(meta.height) ? meta.height : 0,
            stats: meta?.stats && typeof meta.stats === 'object' && !Array.isArray(meta.stats) ? meta.stats : {},
            // VideoFrame and the imported surface stay in the isolated world.
            // Never expose native handles, permit arbitrary selectors or paint
            // a visible canvas before its correlated reply has arrived.
            paintMotion: level => {
              if (level !== undefined && level !== 'detail') return false
              if (released || !Number.isSafeInteger(meta?.width) || !Number.isSafeInteger(meta?.height) ||
                  meta.width <= 0 || meta.height <= 0 || meta.width * meta.height > 8388608) return false
              const nodes = document.querySelectorAll(level === 'detail'
                ? 'canvas[data-native-motion-staging="2"]' : 'canvas[data-native-motion-staging="1"]')
              if (nodes.length !== 1 || !nodes[0].hidden) return false
              const target = nodes[0]
              const video = imported.getVideoFrame()
              try {
                if (video.displayWidth !== meta.width || video.displayHeight !== meta.height) return false
                if (target.width !== meta.width) target.width = meta.width
                if (target.height !== meta.height) target.height = meta.height
                const context = target.getContext('2d')
                if (!context) return false
                // A full-size replacement also copies transparent pixels.
                // Avoid a separate clear of a multi-megapixel staging surface.
                context.save()
                try {
                  context.globalCompositeOperation = 'copy'
                  context.drawImage(video, 0, 0)
                } finally { context.restore() }
                return true
              } finally { video.close() }
            },
            getVideoFrame: () => {
              if (released) throw new Error('Shared texture frame already released')
              return imported.getVideoFrame()
            },
            release,
          })
          try {
            await callback(payload)
          } finally {
            release()
          }
        })
        void ipcRenderer.invoke('native-render:shared-texture-receiver', true).catch(() => {})
        return () => {
          if (!active) return
          active = false
          try {
            sharedTexture.setSharedTextureReceiver(async (received) => {
              try { received?.importedSharedTexture?.release?.() } catch {}
            })
          } catch {}
          void ipcRenderer.invoke('native-render:shared-texture-receiver', false).catch(() => {})
        }
      },
    }),
    // Latest E6 four-bucket GPU memory breakdown as a JSON string, or null
    // when no native frame has rendered yet (GpuMemoryPanel consumes this).
    videoEncode: Object.freeze({
      status: () => invoke('video-encode-status'),
      encode: value => invoke('video-encode', value),
      decodeAudio: value => invoke('video-decode-audio', value),
    }),
    nativeRenderStats: async () => {
      try {
        const result = await ipcRenderer.invoke('native-render:stats')
        const memory = result && result.ok ? result.stats?.gpu_memory : undefined
        return memory ? JSON.stringify(memory) : null
      } catch {
        return null
      }
    },
    listCatalog: () => invoke('catalog-list'),
    selectCatalogDirectory: () => invoke('catalog-select'),
    scanCatalogDirectory: (value) => invoke('catalog-scan', value),
    openCatalogFile: (value) => invoke('catalog-open', value),
    openDocument: () => invoke('open'),
    openFileDialog: () => invoke('open-file-dialog'),
    // Host-owned byte pickers for renderer import surfaces (#3412, #3430).
    pickImageFiles: () => invoke('pick-import-files', { kind: 'images' }),
    pickFontFiles: () => invoke('pick-import-files', { kind: 'fonts' }),
    pickFiles: request => invoke('pick-files', request),
    revealPickedFile: value => invoke('picked-file-reveal', typeof value === 'string' ? { token: value } : value),
    pickedFileExists: value => invoke('picked-file-exists', value),
    // Only a genuine Chromium file-picker/drop File has a filesystem path.
    // The renderer cannot request arbitrary paths with this capability.
    openPickedFile: file => {
      const path = webUtils.getPathForFile(file)
      if (!path) return Promise.reject(Object.assign(new Error(interfaceEnglish() ? 'Choose a local .fd file' : '请选择本机 .fd 文件'), { code: 'LOCAL_FILE_PATH_UNAVAILABLE' }))
      return invoke('open-picked-fd', { path })
    },
    inspectSketch: () => invoke('sketch-inspect'),
    largeDocument: Object.freeze({
      status: () => invoke('large-document-status'),
      open: () => invoke('large-document-open'),
      // webUtils validates a real browser File. Renderer-constructed Files have
      // no native path; arbitrary path strings are never accepted by this API.
      openFile: file => {
        const path = webUtils.getPathForFile(file)
        if (!path) return Promise.reject(Object.assign(new Error(interfaceEnglish() ? 'Choose a local JSON or Sketch file' : '请选择本机 JSON / Sketch 文件'), { code: 'LOCAL_FILE_PATH_UNAVAILABLE' }))
        return invoke('large-document-open-file', { path })
      },
      read: value => invoke('large-document-read', value),
      children: value => invoke('large-document-children', value),
      canvasLayout: value => invoke('large-document-canvas-layout', value),
      canvasSnapshot: value => invoke('large-document-canvas-snapshot', value),
      canvasPreview: value => invoke('large-document-canvas-preview', value),
      openingView: value => invoke('large-document-opening-view', value),
      apply: value => invoke('large-document-apply', value),
      project: value => invoke('large-document-project', value),
      scene: value => invoke('large-document-scene', value),
      sceneCommit: value => invoke('large-document-scene-commit', value),
      commitCanvas: value => invoke('large-document-commit-canvas', value),
      undo: value => invoke('large-document-undo', value),
      redo: value => invoke('large-document-redo', value),
      export: value => invoke('large-document-export', value),
      close: value => invoke('large-document-close', value),
      cancel: () => invoke('large-document-cancel'),
      progress: () => invoke('large-document-progress'),
      onSourceChanged: callback => {
        if (typeof callback !== 'function') throw new TypeError('Expected a callback')
        const listener = (_event, value) => {
          if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.changed === 'boolean')
            callback(value.changed)
        }
        ipcRenderer.on('design-desktop:large-source-changed', listener)
        return () => ipcRenderer.removeListener('design-desktop:large-source-changed', listener)
      },
    }),
    sketchSession: Object.freeze({
      open: () => invoke('sketch-session-open'),
      rename: value => invoke('sketch-session-rename', value),
      textTargets: value => invoke('sketch-session-text-targets', value),
      textValue: value => invoke('sketch-session-text-value', value),
      resizeLegacyContainer: value => invoke('sketch-session-resize-legacy-container', value),
      setTextOverride: value => invoke('sketch-session-set-text-override', value),
      undo: value => invoke('sketch-session-undo', value),
      redo: value => invoke('sketch-session-redo', value),
      status: value => invoke('sketch-session-status', value),
      preview: value => invoke('sketch-session-preview', value),
      leafFrame: value => invoke('sketch-session-leaf-frame', value),
      setLeafFrame: value => invoke('sketch-session-set-leaf-frame', value),
      saveAs: value => invoke('sketch-session-save-as', value),
      close: value => invoke('sketch-session-close', value),
    }),
    openPendingDocument: () => invoke('open-pending'),
    openPendingImport: () => invoke('open-pending-import'),
    acceptDocument: (value) => invoke('document-accept', value),
    reloadDocument: (value) => invoke('file-reload', value),
    releaseDocument: (value) => invoke('file-release', value),
    onFileAccess: callback => subscribe('design-desktop:file-access', callback, value =>
      !!value && (value.handle === undefined || typeof value.handle === 'string') &&
      (value.sourceKind === undefined || value.sourceKind === 'portable' || value.sourceKind === 'sketch' || value.sourceKind === 'large') &&
      (value.changed === undefined || typeof value.changed === 'boolean') &&
      (value.missing === undefined || typeof value.missing === 'boolean')),
    saveDocument: (value) => invoke('save', value),
    saveDocumentDeflate: (value) => invoke('save', value),
    // The main process validates exports and selects the destination through a native dialog.
    exportProductFile: value => invoke('export-product-file', value),
    exportPdfSet: value => invoke('export-pdf-set', value),
    exportAssetFolder: value => invoke('export-asset-folder', value),
    exportAssetsDirectory: value => invoke('export-assets-directory', value),
    // Host-validated native Save dialog and Folder export (no native paths exposed to renderer).
    saveExportFile: value => invoke('save-export-file', value),
    saveExportFolder: value => invoke('save-export-folder', value),
    startExportDrag: value => invoke('export-drag-start', value),
    revealExport: value => invoke('reveal-export', value),
    readRecovery: () => invoke('recovery-read'),
    acceptRecovery: (value) => invoke('recovery-accept', value),
    writeRecovery: (value) => invoke('recovery-write', value),
    writeRecoveryDeflate: (value) => invoke('recovery-write', value),
    clearRecovery: (value) => invoke('recovery-clear', value),
    reclaimMemory: () => invoke('reclaim-memory'),
    setDirty: (value) => invoke('dirty', value),
    acknowledgeClose: (value) => invoke('close-acknowledge', value),
    respondToClose: (value) => invoke('close-response', value),
    onCloseRequested: (callback) =>
      subscribe(
        'design-desktop:close-request',
        callback,
        (value) => value && typeof value.requestId === 'string' && (value.intent === undefined || value.intent === 'tab'),
      ),
    onCloseCancelled: (callback) =>
      subscribe(
        'design-desktop:close-cancelled',
        callback,
        (value) => !!value && typeof value === 'object' && !Array.isArray(value) &&
          Object.keys(value).length === 1 && typeof value.requestId === 'string',
      ),
    onDeepLink: (callback) =>
      subscribe(
        'design-desktop:deep-link',
        callback,
        (value) =>
          !!value &&
          typeof value === 'object' &&
          Object.keys(value).every(key => key === 'documentId' || key === 'nodeId' || key === 'pageId') &&
          typeof value.documentId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.documentId) &&
          (value.nodeId === undefined || (typeof value.nodeId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value.nodeId))) &&
          (value.pageId === undefined || (typeof value.pageId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value.pageId))),
      ),
    onSketchDownload: callback => subscribe('design-desktop:sketch-download', callback, value =>
      !!value && Object.keys(value).length === 2 && typeof value.url === 'string' &&
      /^blob:design-app:\/\/app\/[0-9a-f-]{36}$/.test(value.url) && typeof value.completed === 'boolean'),
    onCommand: (callback) =>
      subscribe('design-desktop:command', callback, (value) =>
        ['settings', 'automation-settings', 'plugins', 'new', 'new-page', 'open', 'openPending', 'save', 'saveAs', 'duplicate-document', 'revert', 'export-all-assets', 'export-frames-pdf', 'export-png', 'export-fig', 'export-sketch', 'export-comments-csv', 'place-image', 'page-setup', 'print-document', 'sketch-reduce-file-size', 'recover', 'reopen-closed-tab', 'close-tab', 'close-window', 'quit-app', 'detach-tab-window', 'merge-all-windows', 'appearance-system', 'appearance-light', 'appearance-dark', 'interface-scale-in', 'interface-scale-out', 'interface-scale-reset', 'zoomIn', 'zoomOut', 'zoom100', 'undo', 'redo', 'cut', 'copy', 'paste', 'copy-properties', 'paste-properties', 'paste-properties-no-corners', 'paste-as-rich-text',
          'paste-fills', 'paste-replace-fills', 'paste-image-as-fill', 'paste-borders', 'paste-replace-borders', 'paste-shadows', 'paste-replace-shadows', 'paste-inner-shadows', 'paste-replace-inner-shadows', 'paste-effects', 'paste-position', 'paste-size', 'paste-layout', 'paste-interactions',
          'select-matching', 'select-inverse', 'select-properties', 'select-fill', 'select-stroke', 'select-effect', 'select-text', 'select-font', 'select-instance', 'copy-as-png', 'copy-as-svg', 'copy-as-css', 'copy-as-html', 'copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'paste-to-replace', 'paste-over-selection', 'paste-in-place', 'select-all', 'duplicate', 'duplicate-behind', 'duplicate-without-interactions', 'group', 'frame-selection', 'ungroup', 'delete', 'zoom-fit', 'zoom-selection', 'center-selection', 'zoom-next-frame', 'zoom-previous-frame',
          'align-left', 'align-horizontal-center', 'align-right', 'align-top', 'align-vertical-center', 'align-bottom', 'distribute-horizontal', 'distribute-vertical',
          'align-left-in-frame', 'align-horizontal-center-in-frame', 'align-right-in-frame', 'align-top-in-frame', 'align-vertical-center-in-frame', 'align-bottom-in-frame', 'graphic-selection',
          'fit-frame-content', 'fit-frame-width', 'fit-frame-height', 'size-to-fill', 'size-to-fill-width', 'size-to-fill-height', 'round-to-pixel', 'toggle-pixel-snapping',
          'sketch-image-replace', 'sketch-image-remove-bg-people', 'sketch-image-remove-bg-object', 'sketch-image-trim-transparency', 'sketch-image-reduce-size', 'sketch-image-replace-with-fill',
          'sketch-style-create', 'sketch-style-rename', 'sketch-style-detach', 'sketch-style-update', 'sketch-style-reset', 'sketch-style-unlink', 'sketch-style-unlink-update', 'sketch-style-include-corners', 'sketch-style-include-color', 'sketch-style-include-alignment', 'sketch-style-select-layers', 'sketch-style-open-assets',
          'sketch-corners-auto', 'sketch-corners-max', 'sketch-corners-rounded', 'sketch-corners-smooth', 'sketch-corners-angled', 'sketch-corners-inside-square', 'sketch-corners-inside-arc', 'sketch-corners-reset',
          'set-tool-section', 'section-selection', 'sketch-container-section', 'set-tool-frame', 'set-tool-graphic', 'set-tool-rectangle', 'insert-rounded-rectangle', 'set-tool-ellipse', 'insert-triangle', 'set-tool-regular-polygon', 'set-tool-star', 'set-tool-line', 'set-tool-arrow', 'set-tool-marquee',
          'set-tool-pen', 'set-tool-pencil', 'set-tool-text', 'set-tool-text-path', 'set-tool-hotspot', 'set-tool-slice',
          'sketch-replace-with-component', 'sketch-new-from-template', 'sketch-replace-graphic-template',
          'flip-horizontal', 'flip-vertical', 'toggle-rotation-origin', 'set-tool-scale',
          'create-component', 'combine-variants', 'toggle-multi-edit-variants', 'check-designs', 'detach-instance', 'go-to-main-component', 'sketch-detach-all-contents',
          'mask-selection', 'mask-image', 'ignore-underlying-mask', 'sketch-mask-outline', 'sketch-mask-alpha', 'flatten', 'flatten-to-bitmap', 'resize-to-original-size', 'edit-bitmap', 'select-containing-symbol', 'edit-parent-component', 'edit-selection', 'rename',
          'bring-to-front', 'bring-forward', 'send-backward', 'send-to-back', 'sketch-move-up', 'sketch-move-to-frame', 'sketch-move-to-top', 'select-children', 'select-parent',
          'hide-selection', 'lock-selection', 'toggle-visibility', 'toggle-lock',
          'sketch-smart-none', 'sketch-smart-ttb', 'sketch-smart-v-center', 'sketch-smart-btt', 'sketch-smart-ltr', 'sketch-smart-h-center', 'sketch-smart-rtl',
          'sketch-send-to', 'sketch-send-new-page', 'sketch-send-components',
          'sketch-choose-smart-layout', 'sketch-toggle-smart-layout-pause', 'sketch-toggle-template', 'sketch-set-thumbnail', 'sketch-container-frame', 'sketch-container-graphic', 'sketch-container-group',
          'sketch-copy-css','sketch-open-workspace','sketch-document-settings','sketch-add-as-library','sketch-enable-library','sketch-replace-library','sketch-replace-selected-library','sketch-find-color','sketch-collapse-layers', 'sketch-show-canvas', 'sketch-show-assets', 'sketch-show-selection',
          'figma-show-comments', 'figma-show-annotations', 'figma-run-last-plugin', 'figma-show-plugins-folder', 'figma-import-plugin', 'figma-hot-reload-plugin', 'figma-toggle-plugin-console', 'figma-import-widget', 'figma-manage-widgets', 'figma-select-all-widgets', 'figma-code-connect',
          'toggle-grid', 'sketch-grid-settings', 'sketch-layout-settings', 'sketch-toggle-minimap', 'sketch-hide-grids',
          'sketch-show-comments', 'sketch-include-resolved', 'sketch-show-prototyping', 'sketch-show-guides', 'sketch-show-highlight', 'sketch-select-next', 'sketch-select-previous', 'sketch-deselect',
          'sketch-assets-symbols', 'sketch-assets-text', 'sketch-assets-layer', 'sketch-assets-color', 'sketch-assets-frames', 'sketch-assets-graphics',
          'sketch-assets-view-grid', 'sketch-assets-view-list',
          'sketch-insert-text-style', 'sketch-insert-layer-style', 'sketch-insert-frame-template', 'sketch-insert-graphic-template', 'sketch-data-populate', 'sketch-transform', 'sketch-refresh-data', 'sketch-detach-data',
          'sketch-show-in-assets', 'reset-instance', 'sketch-unlink-from-library', 'sketch-view-external-components',
          'sketch-toggle-agents', 'sketch-start-agent-session', 'sketch-run-script', 'sketch-run-last-plugin', 'sketch-show-plugins-folder', 'sketch-start-mcp-server', 'sketch-copy-layer-id',
          'sketch-add-glass', 'sketch-add-fade', 'sketch-add-layer-blur', 'sketch-add-background-blur', 'sketch-add-motion-zoom-blur',
          'fill-rule-evenodd', 'fill-rule-nonzero',
          'select-all-force', 'select-all-top-level',
          'sketch-focus-layers', 'sketch-find-layer', 'sketch-reveal-layer', 'toggle-left-sidebar', 'toggle-right-inspector',
          'sketch-stack-horizontal', 'sketch-stack-vertical', 'sketch-stack-main-start', 'sketch-stack-main-center', 'sketch-stack-main-end',
          'sketch-stack-main-between', 'sketch-stack-main-evenly', 'sketch-stack-main-around', 'sketch-stack-cross-start', 'sketch-stack-cross-center', 'sketch-stack-cross-end', 'sketch-stack-cross-stretch',
          'sketch-stack-wrap', 'sketch-stack-wrap-start', 'sketch-stack-wrap-center', 'sketch-stack-wrap-end', 'sketch-stack-wrap-between', 'sketch-stack-wrap-evenly', 'sketch-stack-wrap-around',
          'sketch-stack-include-borders', 'sketch-stack-layering-first', 'sketch-stack-layering-last', 'sketch-ignore-stack',
          'auto-layout', 'remove-auto-layout', 'make-grid', 'toggle-pixel-grid', 'toggle-pixel-preview', 'toggle-layout-grids', 'toggle-rulers', 'toggle-lock-guides', 'reset-ruler-origin', 'toggle-outlines', 'toggle-mask-outlines', 'accessibility-settings', 'toggle-ui', 'toggle-property-labels', 'tidy-up',
          'text-bold', 'text-italic', 'text-underline', 'text-strikethrough', 'text-align-left', 'text-align-center', 'text-align-right',
          'text-change-typeface', 'increase-font-size', 'decrease-font-size', 'set-tool-text-path', 'sketch-text-on-path', 'detach-text-on-path',
          'text-kern-default', 'text-kern-none', 'decrease-letter-spacing', 'increase-letter-spacing',
          'text-ligature-default', 'text-ligature-none', 'text-ligature-all', 'text-case-none', 'text-case-upper', 'text-case-lower',
          'text-list-none', 'text-numbered-list', 'text-bullet-list', 'text-list-options',
          'text-baseline-default', 'text-baseline-superscript', 'text-baseline-subscript', 'text-baseline-raise', 'text-baseline-lower',
          'text-align-justify', 'text-align-top', 'text-align-middle', 'text-align-bottom',
          'text-feature-liga', 'text-feature-dlig', 'text-feature-tnum', 'toggle-text-direction',
          'close-path', 'open-path', 'join-paths', 'smooth-join', 'delete-and-heal', 'split-vector', 'simplify-vector', 'offset-vector',
          'set-tool-cut', 'reverse-order', 'rotate-copies', 'outline-stroke', 'convert-vector', 'boolean-add',
          'toggle-grid', 'toggle-layout-guides', 'toggle-overview', 'sketch-grid-settings', 'sketch-layout-settings', 'text-align-justify', 'text-align-top', 'text-align-middle', 'text-align-bottom', 'text-change-typeface', 'text-kern-default', 'text-case-none', 'text-case-upper', 'text-case-lower', 'text-list-none', 'text-bullet-list', 'text-numbered-list', 'toggle-text-direction', 'increase-font-size', 'decrease-font-size', 'decrease-letter-spacing', 'increase-letter-spacing', 'rename-all', 'rename-with-last-format',
          'style-add-tint', 'style-add-fill', 'style-add-border', 'style-add-shadow', 'style-add-inner-shadow',
          'style-move-fills-to-tints', 'style-copy-fills-to-tints', 'style-set-default-style',
          'sketch-remove-unused-styles', 'convert-groups-to-frames', 'sketch-clip-content',
          'pin-left', 'pin-right', 'pin-top', 'pin-bottom', 'pin-all', 'pin-none', 'reset-pins',
          'sketch-width-fixed', 'sketch-width-fit', 'sketch-width-fill', 'sketch-width-relative',
          'sketch-height-fixed', 'sketch-height-fit', 'sketch-height-fill', 'sketch-height-relative',
          'round-to-pixel', 'set-tool-offset-path', 'set-tool-eyedropper',
          'toggle-sketch-fills', 'toggle-sketch-borders', 'swap-fills-and-strokes',
          'auto-pin-selection', 'auto-pin-contents',
          'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude', 'next-page', 'previous-page', 'command-search', 'shortcut-reference',
          'sketch-trigger-tap', 'sketch-trigger-toggle', 'sketch-trigger-hover', 'sketch-trigger-press', 'sketch-animation-instant',
          'sketch-animation-dissolve', 'sketch-animation-smart', 'sketch-slide-right', 'sketch-slide-bottom',
          'sketch-slide-left', 'sketch-slide-top', 'sketch-easing-linear', 'sketch-easing-in',
          'sketch-easing-out', 'sketch-easing-in-out', 'sketch-easing-back-in', 'sketch-easing-back-out', 'sketch-easing-back-both', 'sketch-preserve-scroll', 'sketch-go-to-target',
          'sketch-scroll-none', 'sketch-scroll-vertical', 'sketch-scroll-horizontal', 'sketch-scroll-both',
          'sketch-viewport-frame', 'sketch-viewport-custom', 'sketch-scroll-fixed', 'sketch-visibility-show',
          'sketch-visibility-hide', 'sketch-visibility-toggle', 'sketch-visibility-hover', 'sketch-visibility-press',
          'sketch-visibility-both', 'sketch-remove-interaction',
          'sketch-create-interaction', 'sketch-link-back', 'sketch-auto-link-right', 'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links', 'preview-prototype', 'reclaim-memory',
          'show-version-history', 'save-version-history', 'open-layer-find', 'find-and-replace', 'set-default-properties', 'select-none', 'select-variant', 'copy-as-text',
          'figma-width-hug', 'figma-width-fill', 'figma-height-hug', 'figma-height-fill', 'toggle-aspect-ratio-lock', 'convert-section', 'convert-frame', 'convert-group',
          'rotate-180', 'rotate-90-left', 'rotate-90-right', 'remove-fill', 'remove-stroke', 'hide-other-layers', 'collapse-layers',
          'pack-horizontal', 'pack-vertical', 'distribute-left', 'distribute-horizontal-centers', 'distribute-right', 'distribute-top', 'distribute-vertical-centers', 'distribute-bottom',
          'increase-font-weight', 'decrease-font-weight', 'increase-line-height', 'decrease-line-height', 'text-direction-ltr', 'text-direction-rtl', 'text-create-link',
          'toggle-show-slices', 'toggle-frame-outlines', 'minimize-ui', 'toggle-dev-mode',
          'toggle-keep-tool-selected', 'toggle-right-click-pan',
          'toggle-figma-invert-zoom', 'toggle-figma-keyboard-zoom-selection', 'toggle-figma-rename-duplicates',
          'toggle-figma-snap-geometry', 'toggle-figma-snap-objects', 'toggle-figma-flip-resizing',
          'toggle-figma-highlight-hover', 'toggle-figma-show-dimensions', 'toggle-figma-hide-ui-changes',
          'toggle-figma-smart-quotes', 'toggle-figma-number-opacity', 'toggle-figma-old-outlines-shortcut',
          'toggle-figma-arrow-rotate', 'toggle-minimize-left-nav', 'toggle-spell-check',
          'toggle-outline-hidden-layers', 'toggle-outline-object-bounds',
          'show-layers-panel', 'show-assets-panel', 'show-design-panel', 'show-prototype-panel',
          'toggle-variables-panel', 'toggle-memory-usage', 'find-next', 'find-previous',
          'copy-as-css-all', 'copy-as-animated-svg', 'increase-text-indentation', 'decrease-text-indentation',
          'convert-to-slot', 'convert-slot-to-frame', 'wrap-in-new-slot', 'reset-slot',
          'push-instance-changes', 'restore-main-component', 'suggest-auto-layout', 'remove-all-auto-layout', 'delete-contents'].includes(value) ||
          /^sketch-(?:insert|populate)-data:[^\u0000-\u001f\u007f]{1,256}$/.test(value) ||
          /^text-feature-[A-Za-z0-9_]{1,4}$/.test(value),
      ),
  }),
)
