'use strict'
// Sandboxed preload for the standalone prototype window. It exposes only the
// fixed prototype relay plus the host-owned render policy/display capability
// needed by the renderer; no filesystem, raw IPC, storage or network bridge.
const { contextBridge, ipcRenderer } = require('electron')

// Sandboxed preloads cannot require a local module. Keep the same parser
// in each window so a missing value cannot fall back to the default budget.
const hostValueArguments = prefix => process.argv.filter(value =>
  value === prefix.slice(0, -1) || value.startsWith(prefix))
const gpuBudgetMaxPrefix = '--core-gpu-budget-max-mib='
const gpuBudgetMaxArguments = hostValueArguments(gpuBudgetMaxPrefix)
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
const workerPrefix = '--core-cpu-tile-workers='
const workerArguments = process.argv.filter(value => value === '--core-cpu-tile-workers' || value.startsWith(workerPrefix))
let cpuTileWorkers
if (workerArguments.length) {
  const raw = workerArguments[0].slice(workerPrefix.length)
  if (workerArguments.length !== 1 || !/^[1-8]$/.test(raw))
    throw new TypeError('--core-cpu-tile-workers must occur once with a decimal integer from 1 to 8')
  cpuTileWorkers = Number(raw)
}
const gpuAdapterPrefix = '--core-gpu-adapter-preference='
const gpuAdapterArguments = process.argv.filter(value => value === '--core-gpu-adapter-preference' || value.startsWith(gpuAdapterPrefix))
let gpuAdapterPreference
if (gpuAdapterArguments.length) {
  const raw = gpuAdapterArguments[0].slice(gpuAdapterPrefix.length)
  if (gpuAdapterArguments.length !== 1 || (raw !== 'auto' && raw !== 'integrated' && raw !== 'discrete'))
    throw new TypeError('--core-gpu-adapter-preference must occur once with auto, integrated or discrete')
  if (raw !== 'auto') gpuAdapterPreference = raw
}
const cpuOnlyArguments = process.argv.filter(value => value === '--core-cpu-only' || value.startsWith('--core-cpu-only='))
if (cpuOnlyArguments.length > 1 || (cpuOnlyArguments.length === 1 && cpuOnlyArguments[0] !== '--core-cpu-only'))
  throw new TypeError('--core-cpu-only must occur at most once without a value')
const hdrDisplayArguments = process.argv.filter(value => value === '--desktop-hdr-display' || value.startsWith('--desktop-hdr-display='))
if (hdrDisplayArguments.length > 1 || (hdrDisplayArguments.length === 1 && hdrDisplayArguments[0] !== '--desktop-hdr-display'))
  throw new TypeError('--desktop-hdr-display must occur at most once without a value')
const hdrDisplay = hdrDisplayArguments.length === 1
const imageMipsArguments = process.argv.filter(value => value === '--desktop-image-mips' || value.startsWith('--desktop-image-mips='))
if (imageMipsArguments.length > 1 || (imageMipsArguments.length === 1 && imageMipsArguments[0] !== '--desktop-image-mips'))
  throw new TypeError('--desktop-image-mips must occur at most once without a value')
const imageMips = imageMipsArguments.length === 1
const imageAtlasArguments = process.argv.filter(value => value === '--desktop-image-atlas' || value.startsWith('--desktop-image-atlas='))
if (imageAtlasArguments.length > 1 || (imageAtlasArguments.length === 1 && imageAtlasArguments[0] !== '--desktop-image-atlas'))
  throw new TypeError('--desktop-image-atlas must occur at most once without a value')
const imageAtlas = imageAtlasArguments.length === 1
const displayDitherArguments = process.argv.filter(value => value === '--desktop-display-dither' || value.startsWith('--desktop-display-dither='))
if (displayDitherArguments.length > 1 || (displayDitherArguments.length === 1 && displayDitherArguments[0] !== '--desktop-display-dither'))
  throw new TypeError('--desktop-display-dither must occur at most once without a value')
const displayDither = displayDitherArguments.length === 1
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
const displayArguments = prefix => process.argv.filter(value => value.startsWith(prefix))
const displayColorSpace = (() => {
  const prefix = '--desktop-display-color-space='
  const values = displayArguments(prefix)
  const raw = values[0]?.slice(prefix.length)
  if (process.argv.includes('--desktop-display-color-space') || values.length > 1 ||
      (values.length === 1 && raw !== 'srgb' && raw !== 'display-p3'))
    throw new TypeError('--desktop-display-color-space must occur at most once with srgb or display-p3')
  return raw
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

contextBridge.exposeInMainWorld('coreDesktop', Object.freeze({
  version: 1,
  renderPolicy: Object.freeze({
    cpuOnly: cpuOnlyArguments.length === 1,
    hdrDisplay,
    imageMips,
    imageAtlas,
    ...(displayDither ? { displayDither: true } : {}),
    ...(Object.keys(displayCapability).length ? { display: displayCapability } : {}),
    ...(rustKernelFlags ? { rustKernelFlags } : {}),
    ...(cpuTileWorkers === undefined ? {} : { cpuTileWorkers }),
    ...(gpuWorkingBudgetMiB === undefined ? {} : { gpuWorkingBudgetMiB }),
    ...(gpuAdapterPreference === undefined ? {} : { gpuAdapterPreference }),
  }),
}))

contextBridge.exposeInMainWorld('prototypeWindow', Object.freeze({
  close: () => ipcRenderer.invoke('design-prototype:action', { kind: 'close' }),
  read: revision => ipcRenderer.invoke('design-prototype:read', revision),
  onChange: callback => {
    if (typeof callback !== 'function') throw new TypeError('Expected a prototype change callback')
    const listener = () => callback()
    ipcRenderer.on('design-prototype:changed', listener)
    return () => ipcRenderer.removeListener('design-prototype:changed', listener)
  },
  follow: enabled => ipcRenderer.invoke('design-prototype:action', { kind: 'follow', enabled }),
  floating: enabled => ipcRenderer.invoke('design-prototype:action', { kind: 'floating', enabled }),
  flag: (id, page, revision, enabled) =>
    ipcRenderer.invoke('design-prototype:action', { kind: 'flag', id, page, revision, enabled }),
  reveal: (id, revision) => ipcRenderer.invoke('design-prototype:action', { kind: 'reveal', id, revision }),
  openExternalLink: url => ipcRenderer.invoke('design-prototype:action', { kind: 'open-external-link', url }),
}))
