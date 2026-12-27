import { isPluginParameterValue, type PluginParameterValue } from './parameter-values'
import { parameterIconSource } from './parameter-icon'
import { DisposableResult, newQuickJSWASMModuleFromVariant, type ExecutePendingJobsResult, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type QuickJSWASMModule } from 'quickjs-emscripten-core'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import { AutomationError } from '../../automation/types'
import { bundleStorageScope, type PluginStorage, type PluginStorageRequest } from './client-storage'
import { PluginApiError, PluginClosed, PluginPromptSuspend } from './errors'
import { matchNetworkAccess, type PluginFetch } from './network'
import { PLUGIN_LIMITS, type PluginHostLimitOverrides } from './limits'
import { assertPluginBundle, isOfflineCodegenPluginManifest, pluginEditorType, pluginLaunchContext, type PluginBundle, type PluginCodegenLanguage, type PluginCodegenPreference, type PluginEditorType, type PluginLaunchMode } from './manifest'
import { PLUGIN_PRELUDE } from './prelude'
import { normalizeSystemFontFaces } from './figma-font-catalog'
import { resolvePluginSystemFontRead } from './system-font-source'
import {
  createPluginSession, type PluginCodegenOutput, type PluginFontJob, type PluginPaletteFileOutcome, type PluginPaletteFileOpenRequest, type PluginPaletteFileOpenResult, type PluginPaletteFileRequest, type PluginPaletteFileResult, type PluginPaletteFileSaveRequest, type PluginPaletteFileSaveResult, type PluginPromptOutcome, type PluginPromptRequest, type PluginPromptResult, type PluginSession, type PluginSystemFonts, type PluginUiState,
} from './session'
import type { PluginCodegenUnit } from './session-jobs'
import type { PluginDocumentChanges } from './document-changes'
import type { PluginEditorEvent } from './ui-document'
import type { SketchProcessRunner } from './sketch-process'
import { bytesToBase64, canonicalBase64DecodedLength, utf8ByteLength } from '../../shared/encoding'

const CLOSED_PREFIX = '__futureox_plugin_closed__:'
const PROMPT_SUSPEND_TOKEN = '__futureox_prompt_suspend__'
const UI_DROP_TYPES = new Set(['image/svg+xml', 'text/plain'])
let quickJsModule: Promise<QuickJSWASMModule> | null = null

async function quickJs() {
  quickJsModule ??= newQuickJSWASMModuleFromVariant(RELEASE_SYNC)
  return quickJsModule
}

type RuntimePointer = Parameters<QuickJSContext['getMemory']>[0]
type ValuePointer = Parameters<ReturnType<QuickJSContext['getMemory']>['heapValueHandle']>[0]
type QuickJSRuntimeInternals = {
  ffi: {
    QTS_ExecutePendingJob(runtime: RuntimePointer, maxJobs: number, lastJobContext: number): ValuePointer
    QTS_FreeValuePointerRuntime(runtime: RuntimePointer, value: ValuePointer): void
  }
  rt: { value: RuntimePointer }
  module: { HEAPU8: Uint8Array }
  memory: {
    newMutablePointerArray(length: number): { value: { ptr: number }; alive: boolean; dispose(): void }
  }
  contextMap: Map<number, QuickJSContext>
}

/** quickjs-emscripten 0.32's executePendingJobs keeps a typed-array view over
 * WASM heap memory across the FFI call. If executing a job grows WASM memory
 * that view detaches, the context pointer reads as undefined, and the library
 * allocates and drops an unowned extra QuickJS context that later aborts
 * JS_FreeRuntime (#5366). Read the pointer from the current heap instead and
 * fail closed if it does not match a context owned by this runtime. */
function executePendingJobsSafely(runtime: QuickJSRuntime, maxJobsToExecute: number): ExecutePendingJobsResult {
  const internal = runtime as unknown as QuickJSRuntimeInternals
  const ctxPtrOut = internal.memory.newMutablePointerArray(1)
  try {
    const valuePtr = internal.ffi.QTS_ExecutePendingJob(internal.rt.value, maxJobsToExecute, ctxPtrOut.value.ptr)
    const ptr = ctxPtrOut.value.ptr
    const ctxPtr = new Int32Array(internal.module.HEAPU8.buffer, ptr, 1)[0]
    if (ctxPtr === 0) {
      internal.ffi.QTS_FreeValuePointerRuntime(internal.rt.value, valuePtr)
      return DisposableResult.success(0)
    }
    const context = internal.contextMap.get(ctxPtr)
    if (!context) {
      internal.ffi.QTS_FreeValuePointerRuntime(internal.rt.value, valuePtr)
      throw new Error('QuickJS pending job reported a context not owned by this runtime')
    }
    const resultValue = context.getMemory(internal.rt.value).heapValueHandle(valuePtr)
    if (context.typeof(resultValue) === 'number') {
      const executedJobs = context.getNumber(resultValue)
      resultValue.dispose()
      return DisposableResult.success(executedJobs)
    }
    const error = Object.assign(resultValue, { context })
    return DisposableResult.fail(error, error2 => context.unwrapResult(error2))
  } finally {
    if (ctxPtrOut.alive) ctxPtrOut.dispose()
  }
}

function guestText(context: QuickJSContext, handle: QuickJSHandle): string {
  const dumped = context.dump(handle)
  const text = dumped && typeof dumped === 'object' && 'message' in dumped ? String((dumped as { message: unknown }).message) : String(dumped)
  const cleaned = text.replace(/^Error:\s*/i, '').slice(0, 2000)
  // Enrich bare QuickJS `TypeError: not a function` with the last missing
  // `figma.*` API property read by the guest so plugins fail with an
  // actionable diagnostic instead of an opaque `not a function` (#4632).
  if (cleaned === 'not a function' || cleaned === 'TypeError: not a function') {
    let missingHandle: QuickJSHandle | null = null
    try {
      missingHandle = context.getProp(context.global, '__lastMissingFigmaApi')
      const missing = typeof context.dump(missingHandle) === 'string' ? context.getString(missingHandle).trim() : ''
      if (missing) return `unsupported_api: ${missing} is not a function (not available in Futureox Design)`
    } catch {
      // Keep original QuickJS error if reading the diagnostic marker fails.
    } finally {
      missingHandle?.dispose()
    }
  }
  return cleaned
}

function closedNotice(message: string): string | null {
  const index = message.indexOf(CLOSED_PREFIX)
  return index < 0 ? null : message.slice(index + CLOSED_PREFIX.length)
}

function isPromptSuspend(message: string): boolean {
  return message.includes(PROMPT_SUSPEND_TOKEN)
}

function errorFromGuest(message: string): Error {
  if (message === 'interrupted' || message.endsWith('interrupted')) return new PluginApiError('plugin_limit', `Plugin exceeded ${PLUGIN_LIMITS.runtimeMs}ms`)
  const match = /^([a-z0-9_]+): ([\s\S]*)$/i.exec(message)
  if (match) return new PluginApiError(match[1], match[2])
  return new PluginApiError('plugin_error', message)
}

function normalizePaletteFileOutcome(
  request: PluginPaletteFileRequest,
  response: unknown,
): PluginPaletteFileOutcome {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { ok: false, code: 'invalid_value', message: 'Sketch palette file host returned an invalid grant result' }
  }
  const value = response as Record<string, unknown>
  if (value.cancelled === true) return { ok: true, cancelled: true }
  if (value.cancelled !== undefined && value.cancelled !== false) {
    return { ok: false, code: 'invalid_value', message: 'Sketch palette file host returned an invalid grant result' }
  }
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (!name || name.length > 260 || /[\u0000-\u001f\u007f]/.test(name)) {
    return { ok: false, code: 'invalid_value', message: 'Sketch palette file host returned an invalid file name' }
  }
  if (request.kind === 'open') {
    const text = typeof value.text === 'string'
      ? value.text
      : typeof value.contents === 'string' ? value.contents : null
    if (text === null) {
      return { ok: false, code: 'invalid_value', message: 'Sketch palette file host did not return palette text' }
    }
    if (utf8ByteLength(text) > request.maxBytes) {
      return { ok: false, code: 'plugin_limit', message: 'Sketch palette file exceeds the host palette limit' }
    }
    return { ok: true, cancelled: false, name, text }
  }
  return { ok: true, cancelled: false, name }
}

function guestBinaryError(error: unknown): Error {
  if (error instanceof PluginClosed) return new Error(CLOSED_PREFIX + error.message)
  if (error instanceof PluginPromptSuspend) return new Error(PROMPT_SUSPEND_TOKEN)
  if (error instanceof PluginApiError) return new Error(`${error.code}: ${error.message}`)
  return error instanceof Error ? error : new Error(String(error))
}

function waitForPromptAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new PluginApiError('plugin_closed', 'The plugin was stopped'))
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const abort = () => {
      if (settled) return
      settled = true
      reject(new PluginApiError('plugin_closed', 'The plugin was stopped'))
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      value => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
}

/** Race one host-owned async job with the run abort signal so stopping a
 * plugin never waits for a stalled desktop bridge request. */
function waitForAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(abortReason(signal))
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const abort = () => {
      if (settled) return
      settled = true
      void promise.catch(() => {})
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      value => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export type PluginHooks = {
  onNotify?: (message: string) => void
  /** One bounded guest console line from console.log/info/debug/warn/error. */
  onLog?: (message: string) => void
  onLogClear?: () => void
  onUi?: (ui: PluginUiState) => void
  onPostMessage?: (message: unknown) => void
  onError?: (error: unknown) => void
  /** The guest finished itself with closePlugin. Host-initiated stop does not fire it. */
  onClose?: (message: string) => void
  /** Codegen sections collected from a generate handler. */
  onCodegen?: (output: PluginCodegenOutput) => void
  /** Manifest menu command. Omitted when the plugin has no menu. */
  command?: string
  /** Quick-action values supplied by the host. Without a prompt the run event omits parameters. */
  parameters?: Readonly<Record<string, PluginParameterValue>>
  /** Launch context the editor asks for. The manifest and capabilities choose the final one. */
  mode?: PluginLaunchMode
  isModeCurrent?: () => boolean
  signal?: AbortSignal
  storage?: PluginStorage
  storageRequest?: PluginStorageRequest
  /** Host-owned isolated storage namespace (overrides package-fingerprint default). */
  storageScope?: string
  /** Opt-in development mode for manifest.networkAccess.devAllowedDomains (off in production). */
  allowDevDomains?: boolean
  /** Test double for declared-domain fetch. Production uses the platform fetch. */
  fetch?: PluginFetch
  /** Host font catalog. Production reads the desktop `fonts` bridge; the web build has none. */
  systemFonts?: PluginSystemFonts
  /** use_figma file key. The Plugins panel does not set it, so figma.fileKey stays null there. */
  fileKey?: string | null
  /** Host locale used by Sketch NSLocale compatibility. */
  locale?: string
  /** Host-owned live theme used by Sketch UI.getTheme(). */
  getTheme?: () => 'light' | 'dark'
  /** Host operations this launch rejects before they touch the document. */
  rejectOps?: ReadonlySet<string>
  /** Host-owned canvas viewport dimensions used for figma.viewport.center / zoom / scrollAndZoomIntoView. */
  viewport?: { width: number; height: number } | (() => { width: number; height: number })
  /** Optional host-only narrowing overrides for image / export / fetch byte caps (never widens). */
  limits?: PluginHostLimitOverrides
  /** Optional host-owned interactive prompt handler (used by Sketch UI.getInputFromUser). */
  onPromptInput?: (request: PluginPromptRequest) => Promise<PluginPromptResult> | PluginPromptResult
  /** Optional host-owned Sketch palette file picker/save grant hooks. Absent fails closed. */
  openPaletteFile?: (request: PluginPaletteFileOpenRequest) => Promise<PluginPaletteFileOpenResult> | PluginPaletteFileOpenResult
  savePaletteFile?: (request: PluginPaletteFileSaveRequest) => Promise<PluginPaletteFileSaveResult> | PluginPaletteFileSaveResult
  onPaletteFile?: (request: PluginPaletteFileRequest) => Promise<PluginPaletteFileResult> | PluginPaletteFileResult
  /** Optional host-owned external URL opener (figma.openExternal). */
  openExternal?: (url: string) => void | Promise<void>
  /** Optional host-owned process bridge; only executes admitted Sketch package resources. */
  runSketchCommand?: SketchProcessRunner
  /** Optional serializable Sketch action context for an action-launched command. */
  sketchActionContext?: Record<string, unknown>
  /** Optional host-internal callback fired once a controller is bound before guest evaluation (and with null if released early). */
  onController?: (controller: PluginController | null) => void
  /** Explicit host dispatch in one local editor session, separate from menu commands. */
  sketchSelection?: { documentId: string; generation: number; pageId: string; oldIds: readonly string[] }
}

const BINARY_HOST_OPS = new Set(['imageCreate', 'base64Encode', 'base64Decode'])
// Parameter input executes before the user elects to run the plugin. Only
// these observation, hidden-UI message, timer, allowlisted fetch, and
// local-listener operations are available in this phase (never visible UI or
// document writes, #4933).
const PARAMETER_DISCOVERY_OPS = new Set([
  'meta', 'listen', 'log', 'logClear', 'readDocument', 'readNode', 'readNodeSummaries', 'children',
  'viewportRead', 'styleList', 'styleRead', 'collectionList', 'collectionRead',
  'variableList', 'variableRead', 'showUI', 'uiHide', 'uiClose', 'postMessage',
  'timerSchedule', 'timerCancel', 'networkFetch', 'randomBytes', 'readExplicitVariableModes',
])


type ReleasedSessionState = {
  ui: PluginUiState | null
  closed: boolean
  closeMessage: string
  flushes: number
  applying: boolean
  codegen: readonly PluginCodegenOutput[]
  codegenLanguage: string
  codegenUnitOption: PluginSession['codegenUnitOption']
  codegenUnit: PluginSession['codegenUnit']
}

export class PluginController {
  readonly notifications: readonly string[]
  readonly logs: readonly string[]
  private runtime: QuickJSRuntime | null
  private context: QuickJSContext | null
  private session: PluginSession | null
  private released: ReleasedSessionState | null = null
  private readonly pluginIdValue: string
  private readonly modeValue: PluginLaunchMode
  private readonly asyncResults = new Set<QuickJSHandle>()
  private readonly intervalResults = new Set<QuickJSHandle>()
  private readonly exportAbort = new AbortController()
  private currentTurn: Promise<void> | null = null
  private suggestionQueue: Promise<void> = Promise.resolve()
  private queuedTurns = 0
  private readonly runtimeMs: number
  private readonly runtimeMaxMs: number
  private sliceDeadline = 0
  private turnDeadline = 0
  private interruptReason: 'slice' | 'max' | null = null
  private cancelTimerWait: (() => void) | null = null
  private intervalWakeup: ReturnType<typeof setTimeout> | null = null
  private intervalTurnPending = false
  private readonly uiMessageWaiters = new Set<() => void>()
  private readonly stopOnAbort = () => { queueMicrotask(() => this.close()) }
  private systemFaces: Promise<readonly import('./session').PluginSystemFontFace[] | null> | null = null
  private constructor(
    session: PluginSession,
    runtime: QuickJSRuntime,
    context: QuickJSContext,
    private readonly declaredCodegenPreferences: readonly PluginCodegenPreference[],
    private readonly declaredCodegenLanguages: readonly PluginCodegenLanguage[],
    private fetchImpl: PluginFetch | undefined,
    private networkDomains: readonly string[],
    private systemFonts: PluginSystemFonts | undefined,
    private signal: AbortSignal | undefined,
    private onError: PluginHooks['onError'],
    private onPromptInput: PluginHooks['onPromptInput'],
    private readonly parameterDiscovery: boolean,
    private readonly sketchAdapter: boolean,
  ) {
    this.session = session
    this.runtime = runtime
    this.context = context
    this.notifications = session.notifications
    this.logs = session.logs
    this.pluginIdValue = session.pluginId
    this.modeValue = session.launchMode
    this.runtimeMs = session.limits.runtimeMs
    this.runtimeMaxMs = session.limits.runtimeMaxMs
    runtime.setInterruptHandler(() => this.shouldInterruptGuest())
    this.signal?.addEventListener('abort', this.stopOnAbort, { once: true })
  }

  static async open(bundle: PluginBundle, editor: Parameters<typeof createPluginSession>[0], hooks?: PluginHooks, parameterDiscovery = false) {
    assertPluginBundle(bundle)
    const selection = hooks?.sketchSelection
    if (selection && (
      parameterDiscovery || !bundle.sketchAdapter || !bundle.sketchSelectionFinished ||
      hooks?.command !== undefined || hooks?.sketchActionContext ||
      selection.documentId !== editor.authoredDocument.id || selection.generation !== editor.sessionGeneration ||
      selection.pageId !== editor.state.page || selection.oldIds.length > 80 ||
      editor.state.selection.length > 80
    )) throw new PluginApiError('unsupported_api', 'No local Sketch selection action is available in this document session')
    if (!selection && bundle.sketchSelectionActionOnly)
      throw new PluginApiError('unsupported_api', 'Sketch SelectionChanged action handlers are not supported as commands')
    if (!selection && bundle.sketchSelectionFinished && hooks?.command === 'SelectionChanged.finish')
      throw new PluginApiError('unsupported_api', 'Sketch SelectionChanged.finish requires an explicit local selection action start; it is not a menu command')
    const launch = pluginLaunchContext(bundle.manifest, hooks?.mode ?? 'default', hooks?.command)
    const offlineCodegenUi = launch.mode === 'codegen' && isOfflineCodegenPluginManifest(bundle.manifest)
    hooks?.signal?.throwIfAborted()
    const expectedSelection = selection ? [...editor.state.selection] : null
    const quick = await waitForAbort(quickJs(), hooks?.signal)
    hooks?.signal?.throwIfAborted()
    const resolvedPrompts: PluginPromptOutcome[] = []
    const resolvedPaletteFiles: PluginPaletteFileOutcome[] = []
    for (;;) {
      hooks?.signal?.throwIfAborted()
      if (selection && expectedSelection && (editor.authoredDocument.id !== selection.documentId ||
          editor.sessionGeneration !== selection.generation || editor.state.page !== selection.pageId ||
          expectedSelection.length !== editor.state.selection.length ||
          expectedSelection.some((id, index) => id !== editor.state.selection[index])))
        throw new PluginApiError('editor_mode_changed', 'The local Sketch selection changed before the action started')
      if (hooks?.isModeCurrent && !hooks.isModeCurrent())
        throw new PluginApiError('editor_mode_changed', 'The editor mode changed before the plugin started')
      const runtime = quick.newRuntime()
      // Each step releases what the earlier ones created if it throws.
      let release = (): void => { runtime.dispose() }
      let activeSession: PluginSession | null = null
      let suspended: { kind: 'prompt'; request: PluginPromptRequest } | { kind: 'palette-file'; request: PluginPaletteFileRequest } | null = null
      try {
        runtime.setMemoryLimit(PLUGIN_LIMITS.guestMemoryBytes)
        runtime.setMaxStackSize(PLUGIN_LIMITS.guestStackBytes)
        const context = runtime.newContext()
        release = () => { try { context.dispose() } finally { runtime.dispose() } }
        const effectiveDomains = hooks?.allowDevDomains && bundle.manifest.devNetworkDomains?.length
          ? [...bundle.manifest.networkDomains, ...bundle.manifest.devNetworkDomains]
          : bundle.manifest.networkDomains
        const effectiveStorageScope = hooks?.storageScope ?? bundleStorageScope(bundle)
        const session = createPluginSession(editor, {
          name: bundle.manifest.name,
          pluginId: bundle.manifest.id,
          sketchCompatibility: bundle.sketchAdapter === true,
          sketchResources: bundle.sketchAdapter === true ? bundle.sketchResources : undefined,
          sketchBundleFiles: bundle.sketchAdapter === true ? bundle.sketchBundleFiles : undefined,
          storageScope: effectiveStorageScope,
          command: hooks?.command,
          locale: hooks?.locale,
          getTheme: hooks?.getTheme,
          mode: launch.mode,
          codegenLanguages: bundle.manifest.codegenLanguages.map(language => language.value),
          codegenPreferences: bundle.manifest.codegenPreferences,
          offlineCodegenUi,
          isModeCurrent: hooks?.isModeCurrent,
          uiHtml: bundle.ui,
          storage: hooks?.storage,
          storageRequest: hooks?.storageRequest,
          networkDomains: effectiveDomains,
          permissions: bundle.manifest.permissionsIgnored,
          parameters: hooks?.parameters ?? null,
          fetch: hooks?.fetch,
          systemFonts: hooks?.systemFonts,
          fileKey: hooks?.fileKey ?? null,
          viewport: hooks?.viewport,
          limits: hooks?.limits,
          onPromptInput: hooks?.onPromptInput,
          openExternal: hooks?.openExternal,
          resolvedPrompts,
          resolvedPaletteFiles,
          runSketchCommand: hooks?.runSketchCommand,
          sketchActionContext: hooks?.sketchActionContext,
          sketchSelection: selection ? { oldIds: [...selection.oldIds] } : undefined,
          hooks,
        })
        activeSession = session
        const controller = new PluginController(session, runtime, context, bundle.manifest.codegenPreferences ?? [], bundle.manifest.codegenLanguages.map(language => ({ ...language })), hooks?.fetch, effectiveDomains, hooks?.systemFonts, hooks?.signal, hooks?.onError, hooks?.onPromptInput, parameterDiscovery, bundle.sketchAdapter === true)
        release = () => {
          try { hooks?.onController?.(null) } catch (controllerError) { void controllerError }
          session.abandonTurn()
          controller.release()
        }
        hooks?.onController?.(controller)
        const postMessagePayloadCap = Math.ceil(PLUGIN_LIMITS.messageBytes * 4 / 3) + 65536
        const showUiPayloadCap = offlineCodegenUi
          ? Math.max(PLUGIN_LIMITS.payloadBytes, PLUGIN_LIMITS.codegenUiBytes * 2 + 65536)
          : bundle.sketchAdapter === true
            ? Math.max(PLUGIN_LIMITS.payloadBytes, PLUGIN_LIMITS.sketchUiBytes * 2 + 65536)
            : PLUGIN_LIMITS.payloadBytes
        const host = context.newFunction('__host', (opHandle, payloadHandle) => {
          let op = ''
          try {
            op = context.getString(opHandle)
            if (parameterDiscovery && !PARAMETER_DISCOVERY_OPS.has(op))
              throw new PluginApiError('unsupported_api', 'Parameter suggestions can only read document context')
            if (hooks?.rejectOps?.has(op)) throw new PluginApiError('unsupported_api', `${op} is not supported by use_figma`)
            const payloadText = context.getString(payloadHandle)
            const limit = op === 'postMessage'
              ? postMessagePayloadCap
              : op === 'showUI'
                ? showUiPayloadCap
                : BINARY_HOST_OPS.has(op)
                  ? PLUGIN_LIMITS.binaryPayloadBytes
                  : PLUGIN_LIMITS.payloadBytes
            if (payloadText.length > limit) throw new PluginApiError('plugin_limit', 'Plugin payload is too large')
            const payload = JSON.parse(payloadText) as unknown
            if (parameterDiscovery && op === 'showUI') {
              const showPayload = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null
              if (showPayload?.visible !== false)
                throw new PluginApiError('unsupported_api', 'Parameter suggestions can only open a hidden UI')
            }
            const result = session.call(op, payload)
            // Successful host work is bounded by host-owned limits and is not
            // guest CPU; extend the execution slice for cooperative plugins.
            controller.refreshCpuBudget()
            return context.newString(JSON.stringify({ ok: true, result: result ?? null }))
          } catch (error) {
            if (error instanceof PluginClosed) {
              // closePlugin stops the guest via the interrupt handler, not a
              // catchable guest exception (#5446).
              if (op === 'close') return context.newString(JSON.stringify({ ok: true, result: null }))
              return context.newString(JSON.stringify({ ok: false, code: 'plugin_closed', message: error.message }))
            }
            if (error instanceof PluginPromptSuspend) return context.newString(JSON.stringify({ ok: false, code: 'prompt_suspend', message: 'prompt_suspend' }))
            const code = error instanceof PluginApiError ? error.code : 'plugin_failed'
            const message = error instanceof Error ? error.message : String(error)
            return context.newString(JSON.stringify({ ok: false, code, message: message.slice(0, 2000) }))
          }
        })
        // A handle that outlives its write aborts QuickJS when the runtime is freed.
        try { context.setProp(context.global, '__host', host) } finally { host.dispose() }
        const binaryEncode = context.newFunction('__hostBinaryEncode', handle => {
          try {
            const buffer = context.getArrayBuffer(handle)
            try { return context.newString(session.base64EncodeBytes(buffer.value)) } finally { buffer.dispose() }
          } catch (error) { throw guestBinaryError(error) }
        })
        try { context.setProp(context.global, '__hostBinaryEncode', binaryEncode) } finally { binaryEncode.dispose() }
        const binaryDecode = context.newFunction('__hostBinaryDecode', textHandle => {
          try {
            const bytes = session.base64DecodeText(context.getString(textHandle))
            const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer
            return context.newArrayBuffer(buffer)
          } catch (error) { throw guestBinaryError(error) }
        })
        try { context.setProp(context.global, '__hostBinaryDecode', binaryDecode) } finally { binaryDecode.dispose() }
        const binaryImage = context.newFunction('__hostBinaryImage', handle => {
          try {
            const buffer = context.getArrayBuffer(handle)
            let bytes: Uint8Array
            try { bytes = buffer.value.slice() } finally { buffer.dispose() }
            return context.newString(session.createImageBytes(bytes))
          } catch (error) { throw guestBinaryError(error) }
        })
        try { context.setProp(context.global, '__hostBinaryImage', binaryImage) } finally { binaryImage.dispose() }
        const html = context.newString(bundle.ui ?? '')
        try { context.setProp(context.global, '__html__', html) } finally { html.dispose() }
        if (bundle.uiFiles) {
          const uiFiles = context.newObject(context.null)
          try {
            for (const [name, content] of Object.entries(bundle.uiFiles)) {
              const file = context.newString(content)
              try { context.setProp(uiFiles, name, file) } finally { file.dispose() }
            }
            context.setProp(context.global, '__uiFiles__', uiFiles)
          } finally { uiFiles.dispose() }
        }
        // The first guest expression can begin with '(' after Node strips a type-only import.
        const pending = controller.evaluate(PLUGIN_PRELUDE + '\n;\n' + bundle.main)
        if (pending) await waitForAbort(pending, hooks?.signal)
        hooks?.signal?.throwIfAborted()
        const suspendedPrompt = session.takeSuspendedPrompt()
        const suspendedPaletteFile = session.takeSuspendedPaletteFile()
        if (suspendedPrompt) suspended = { kind: 'prompt', request: suspendedPrompt }
        else if (suspendedPaletteFile) suspended = { kind: 'palette-file', request: suspendedPaletteFile }
        if (suspended) {
          release()
        } else {
          hooks?.signal?.throwIfAborted()
          if (!parameterDiscovery) {
            await waitForAbort(controller.deliverRun(), hooks?.signal)
            hooks?.signal?.throwIfAborted()
            controller.finishTurn()
          }
          return controller
        }
      } catch (error) {
        // A failed turn drops only the unflushed queue. commitUndo, closePlugin,
        // export, and reads that already flushed stay in the undo history.
        if (error && typeof error === 'object' && activeSession) {
          try {
            const capturedLogs = [...activeSession.logs]
            const capturedNotifications = [...activeSession.notifications]
            Object.defineProperty(error, 'pluginLogs', { value: capturedLogs, enumerable: false, configurable: true })
            Object.defineProperty(error, 'pluginNotifications', { value: capturedNotifications, enumerable: false, configurable: true })
          } catch (metadataError) { void metadataError }
        }
        release()
        throw error
      }
      hooks?.signal?.throwIfAborted()
      if (hooks?.isModeCurrent && !hooks.isModeCurrent())
        throw new PluginApiError('editor_mode_changed', 'The editor mode changed before the plugin resumed')
      if (suspended.kind === 'prompt') {
        let outcome: PluginPromptOutcome
        try {
          if (!hooks?.onPromptInput) {
            outcome = { ok: false, code: 'ui_input_unavailable', message: 'Interactive input prompt is not available in this host' }
          } else {
            const response = await waitForPromptAbort(Promise.resolve(hooks.onPromptInput(suspended.request)), hooks?.signal)
            outcome = response.cancelled
              ? { ok: false, code: 'user_cancelled', message: 'User cancelled input prompt' }
              : { ok: true, value: response.value, ...(response.values ? { values: response.values } : {}) }
          }
        } catch (error) {
          outcome = {
            ok: false,
            code: error instanceof PluginApiError ? error.code : 'prompt_failed',
            message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          }
        }
        hooks?.signal?.throwIfAborted()
        if (hooks?.isModeCurrent && !hooks.isModeCurrent())
          throw new PluginApiError('editor_mode_changed', 'The editor mode changed before the plugin resumed')
        resolvedPrompts.push(outcome)
        continue
      }
      let outcome: PluginPaletteFileOutcome
      try {
        const request = suspended.request
        const hook = request.kind === 'open'
          ? (hooks?.openPaletteFile ?? hooks?.onPaletteFile)
          : (hooks?.savePaletteFile ?? hooks?.onPaletteFile)
        if (!hook) {
          outcome = { ok: false, code: 'permission_denied', message: 'Sketch palette file access requires a host-owned file grant' }
        } else {
          const response = await waitForPromptAbort(Promise.resolve(hook(request as never)), hooks?.signal)
          outcome = normalizePaletteFileOutcome(request, response)
        }
      } catch (error) {
        outcome = {
          ok: false,
          code: error instanceof PluginApiError ? error.code : 'plugin_failed',
          message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        }
      }
      hooks?.signal?.throwIfAborted()
      if (hooks?.isModeCurrent && !hooks.isModeCurrent())
        throw new PluginApiError('editor_mode_changed', 'The editor mode changed before the plugin resumed')
      resolvedPaletteFiles.push(outcome)
    }
  }

  get ui(): PluginUiState | null { return this.session ? this.session.ui : this.released?.ui ?? null }
  get closed() { return this.session ? this.session.closed : this.released?.closed ?? true }
  get closeMessage() { return this.session ? this.session.closeMessage : this.released?.closeMessage ?? '' }
  get flushes() { return this.session ? this.session.flushes : this.released?.flushes ?? 0 }
  get pluginId() { return this.pluginIdValue }
  get applying() { return this.session ? this.session.applying : this.released?.applying ?? false }
  /** Dispatch a bounded local sketch://plugin/<plugin-id>/<command-id> UI URL to the declared HandleURL action. */
  dispatchSketchUrl(rawUrl: string): Promise<void> | void {
    if (typeof rawUrl !== 'string' || rawUrl.length > 16384 || /[\u0000-\u001f\u007f]/.test(rawUrl))
      throw new PluginApiError('invalid_value', 'Sketch plugin URL is invalid')
    let parsed: URL
    try { parsed = new URL(rawUrl) } catch { throw new PluginApiError('invalid_value', 'Sketch plugin URL is invalid') }
    if (parsed.protocol !== 'sketch:' || parsed.hostname !== 'plugin')
      throw new PluginApiError('unsupported_api', 'Only sketch://plugin/... URLs are supported')
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    if (pathParts.length < 2 || pathParts.length > 4 || pathParts.some(part => part.length > 160))
      throw new PluginApiError('invalid_value', 'Sketch plugin URL path is invalid')
    let pluginId: string
    let commandId: string
    try {
      pluginId = decodeURIComponent(pathParts[0])
      commandId = decodeURIComponent(pathParts[1])
    } catch {
      throw new PluginApiError('invalid_value', 'Sketch plugin URL path is invalid')
    }
    if (pluginId !== this.pluginIdValue)
      throw new PluginApiError('unsupported_api', 'Sketch plugin URL targets a different plugin')
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(commandId))
      throw new PluginApiError('invalid_value', 'Sketch plugin URL command is invalid')
    const rawQuery = parsed.search.startsWith('?') ? parsed.search.slice(1) : ''
    if (rawQuery.length > 16384) throw new PluginApiError('plugin_limit', 'Sketch plugin URL query is too large')
    const query: Record<string, string> = Object.create(null)
    if (rawQuery) {
      const pairs = rawQuery.split('&')
      if (pairs.length > 16) throw new PluginApiError('plugin_limit', 'Sketch plugin URL has too many query parameters')
      for (const pair of pairs) {
        const separator = pair.indexOf('=')
        let key: string
        try { key = decodeURIComponent(separator >= 0 ? pair.slice(0, separator) : pair) } catch {
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query key is invalid')
        }
        if (!/^[A-Za-z0-9._:-]{1,80}$/.test(key) || key === '__proto__' || key === 'constructor' || key === 'prototype')
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query is invalid')
        const rawValue = separator >= 0 ? pair.slice(separator + 1) : ''
        if (rawValue.length > 16384)
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query is invalid')
        let value: string
        try { value = decodeURIComponent(rawValue) } catch {
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query value is invalid')
        }
        if (value.length > 16384)
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query is invalid')
        if (Object.prototype.hasOwnProperty.call(query, key))
          throw new PluginApiError('invalid_value', 'Sketch plugin URL query repeats a parameter')
        query[key] = value
      }
    }
    if (this.closed) throw new PluginApiError('plugin_closed', 'The plugin has finished')
    return this.dispatch(`globalThis.__deliverSketchAction('HandleURL', ${JSON.stringify(commandId)}, { query: Object.assign(Object.create(null), ${JSON.stringify(query)}) })`)
  }

  /** Context this launch resolved to: default (design), inspect, or codegen. */
  get mode(): PluginLaunchMode { return this.modeValue }
  get editorType(): PluginEditorType { return pluginEditorType(this.modeValue) }
  /** Sections from the latest codegen generate event. */
  get codegen(): readonly PluginCodegenOutput[] { return this.session ? this.session.codegenOutputs : this.released?.codegen ?? [] }
  get codegenLanguages(): readonly PluginCodegenLanguage[] { return this.declaredCodegenLanguages }
  get codegenLanguage() { return this.session?.codegenLanguage ?? this.released?.codegenLanguage ?? this.declaredCodegenLanguages[0]?.value ?? 'plaintext' }
  /** Manifest-declared preferences, including actions and select entries. */
  get codegenPreferences(): readonly PluginCodegenPreference[] { return this.declaredCodegenPreferences }
  get codegenUnitOption() { return this.session ? this.session.codegenUnitOption : this.released?.codegenUnitOption }
  get codegenSelectOptions() { return this.session?.codegenSelectOptions ?? [] }
  get codegenCustomSettings() { return this.session?.codegenCustomSettings ?? {} }
  get codegenUnit() { return this.session ? this.session.codegenUnit : this.released?.codegenUnit ?? 'PIXEL' }
  /** Ask the plugin's generate handler for code sections for the current selection.
   * Resolves false when nothing is selected or the plugin has no runnable context. */
  async requestCodegen(unit?: PluginCodegenUnit, selection?: string | { propertyName: string; value: string }): Promise<boolean> {
    const language = typeof selection === 'string' ? selection : undefined
    const select = typeof selection === 'object' && selection !== null ? selection : undefined
    const session = this.session
    if ((session?.launchMode ?? this.modeValue) !== 'codegen')
      throw new PluginApiError('unsupported_codegen', 'Codegen events only run in codegen mode')
    if (select !== undefined && session && !session.closed) {
      const pref = session.codegenSelectOptions.find(option => option.propertyName === select.propertyName)
      // Reject an invalid host selection before dispatch; a rejected input must
      // not tear down an otherwise healthy plugin or change its previous value.
      if (!pref || !pref.options.some(option => option.value === select.value))
        throw new PluginApiError('invalid_value', 'This codegen preference value is not available')
    }
    for (let round = 0; round < PLUGIN_LIMITS.codegenRefreshRounds; round++) {
      if (!this.context || !session || session.closed) return false
      let generated = false
      const pending = this.dispatch(() => {
        if (!this.context || !session || session.closed) return
        // Change the chosen preferences inside the serialized plugin turn so an async
        // generate callback cannot read a newer preference than its event.
        if (round === 0 && language !== undefined) session.chooseCodegenLanguage(language)
        if (round === 0 && unit !== undefined) session.chooseCodegenUnit(unit)
        if (round === 0 && select !== undefined) session.chooseCodegenSelect(select.propertyName, select.value)
        generated = session.codegenTarget() !== null
        return generated ? 'globalThis.__deliverPluginCodegen()' : undefined
      })
      if (pending) await pending
      if (!generated) return false
      if (!session?.takeCodegenRefresh()) return true
    }
    return true
  }

  /** Run one declared codegenPreferences action inside this plugin's sandbox only. */
  async dispatchPreferencesChange(propertyName: string): Promise<void> {
    const session = this.session
    if ((session?.launchMode ?? this.modeValue) !== 'codegen')
      throw new PluginApiError('unsupported_codegen', 'Codegen preferences only run in codegen mode')
    if (!this.context || !session || session.closed) return
    const pending = this.dispatch(`globalThis.__deliverPluginPreferencesChange(${JSON.stringify(String(propertyName))})`)
    if (pending) await pending
  }

  watches(type: PluginEditorEvent | 'drop' | 'run') { return this.session ? this.session.watches(type) : false }

  emit(type: PluginEditorEvent, change?: PluginDocumentChanges) {
    return this.dispatch(`globalThis.__deliverPluginEvent(${JSON.stringify(type)}, ${JSON.stringify(change ?? null)})`)
  }

  /** Only called by the local canvas adapter, not plugin UI or remote tools. */
  async dispatchPngDrop(name: string, bytes: Uint8Array, x: number, y: number, isCurrent: () => boolean): Promise<boolean> {
    if (!bytes.byteLength || bytes.byteLength > PLUGIN_LIMITS.imageBytes ||
      name.length > 255 || !Number.isFinite(x) || !Number.isFinite(y)) return false
    let handled = false
    await this.dispatch(() => {
      if (!isCurrent() || !this.watches('drop')) return
      const args = [name, bytesToBase64(bytes), x, y].map(value => JSON.stringify(value)).join(',')
      return `globalThis.__deliverPluginPngDrop(${args})`
    }, (context, result) => { handled = context.eq(result, context.true) })
    return handled
  }

  async dispatchItemDrop(
    items: ReadonlyArray<{ type: string; data: string }>,
    x: number,
    y: number,
    dropMetadata?: unknown,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    return this.dispatchUiDrop({ items }, x, y, dropMetadata, isCurrent)
  }

  /** Deliver bounded UI `pluginDrop` items or files to an active Figma design plugin. */
  async dispatchUiDrop(
    drop: {
      items?: ReadonlyArray<{ type: string; data: string }>
      files?: ReadonlyArray<{ name: string; type: string; base64: string }>
    },
    x: number,
    y: number,
    dropMetadata?: unknown,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    if (!drop || typeof drop !== 'object' || !Number.isFinite(x) || !Number.isFinite(y)) return false
    const hasItems = Array.isArray(drop.items)
    const hasFiles = !hasItems && Array.isArray(drop.files)
    if (!hasItems && !hasFiles) return false
    const entries: ReadonlyArray<{ name?: string; type: string; data?: string; base64?: string }> = hasItems ? drop.items! : drop.files!
    if (entries.length === 0 || entries.length > 8) return false
    const maxBytes = hasFiles ? 512 * 1024 : PLUGIN_LIMITS.messageBytes
    const maxBase64Chars = 4 * Math.ceil(maxBytes / 3)
    const safeItems: Array<{ type: string; data: string }> = []
    const safeFiles: Array<{ name: string; type: string; base64: string }> = []
    let totalBytes = 0
    for (const entry of entries) {
      if (!entry || typeof entry.type !== 'string' || !UI_DROP_TYPES.has(entry.type)) return false
      if (hasFiles) {
        if (typeof entry.name !== 'string' || entry.name.length > 255 || typeof entry.base64 !== 'string' || entry.base64.length > maxBase64Chars) return false
        const byteLength = entry.base64 === '' ? 0 : canonicalBase64DecodedLength(entry.base64)
        if (byteLength === null) return false
        totalBytes += byteLength
        if (totalBytes > maxBytes) return false
        safeFiles.push({ name: entry.name, type: entry.type, base64: entry.base64 })
      } else {
        if (typeof entry.data !== 'string') return false
        totalBytes += utf8ByteLength(entry.data)
        if (totalBytes > maxBytes) return false
        safeItems.push({ type: entry.type, data: entry.data })
      }
    }
    let metaJson = 'undefined'
    if (dropMetadata !== undefined) {
      const encoded = JSON.stringify(dropMetadata)
      if (encoded === undefined || encoded.length > 65536) return false
      metaJson = encoded
    }
    let handled = false
    await this.dispatch(() => {
      if (!isCurrent() || !this.watches('drop')) return
      return `globalThis.__deliverPluginUiDrop(${JSON.stringify(safeItems)}, ${JSON.stringify(safeFiles)}, ${JSON.stringify(x)}, ${JSON.stringify(y)}, ${metaJson})`
    }, (context, result) => { handled = context.eq(result, context.true) })
    return handled
  }

  /** Figma fires `run` once when the plugin starts, after the main script registered
   * its handlers. The host never collects quick-action parameters, so the event has
   * no parameters property, the same shape Figma sends when the parameter UI was skipped. */
  async deliverRun() {
    const session = this.session
    if (!this.context || !session || session.closed || !session.listensToRun()) return
    const pending = this.evaluate('globalThis.__deliverPluginRun()')
    if (pending) await pending
  }

  /** Invoke registered figma.parameters.on('input', ...) handlers for quick-action parameter suggestions. */
  suggestParameters(
    key: string,
    query: string,
    parameters: Readonly<Record<string, PluginParameterValue>> = {},
  ): Promise<{ suggestions: Array<{ name: string; data: unknown; icon?: string }>; error: string | null; loadingMessage: string | null }> {
    const run = this.suggestionQueue.then(() => this.suggestParametersNow(key, query, parameters))
    this.suggestionQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private async suggestParametersNow(
    key: string,
    query: string,
    parameters: Readonly<Record<string, PluginParameterValue>>,
  ): Promise<{ suggestions: Array<{ name: string; data: unknown; icon?: string }>; error: string | null; loadingMessage: string | null }> {
    const empty = { suggestions: [], error: null, loadingMessage: null }
    const session = this.session
    if (!this.context || !session || session.closed) return empty
    session.beginParameterSuggestion()
    const text = await this.evaluateStringResult(
      `globalThis.__deliverPluginParameterInput(${JSON.stringify(key)}, ${JSON.stringify(query)}, JSON.parse(${JSON.stringify(JSON.stringify(parameters))}))`,
      'plugin-parameters.js',
    )
    if (text === null) return empty
    if (text.length > PLUGIN_LIMITS.payloadBytes)
      throw new PluginApiError('plugin_limit', 'Plugin parameter suggestions are too large')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned invalid JSON')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid result')
    const raw = parsed as { suggestions?: unknown; error?: unknown; loadingMessage?: unknown }
    if (!Array.isArray(raw.suggestions) || raw.suggestions.length > 50)
      throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid result')
    const suggestions = raw.suggestions.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid suggestion')
      const entry = item as { name?: unknown; data?: unknown; icon?: unknown }
      if (typeof entry.name !== 'string')
        throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid suggestion')
      const icon = parameterIconSource(entry.icon)
      return { name: entry.name, data: entry.data, ...(icon ? { icon } : {}) }
    })
    return {
      suggestions,
      error: typeof raw.error === 'string' ? raw.error.slice(0, 512) : null,
      loadingMessage: typeof raw.loadingMessage === 'string' ? raw.loadingMessage.slice(0, 512) : null,
    }
  }

  deliver(message: unknown) {
    if (!this.context) throw new PluginApiError('plugin_closed', 'The plugin has finished')
    const packed = packHostBinaryMessage(message ?? null)
    const json = JSON.stringify(packed)
    const limit = Math.ceil(PLUGIN_LIMITS.messageBytes * 4 / 3) + 65536
    if (json.length > limit) throw new PluginApiError('message_too_large', 'Plugin UI message is too large')
    const pending = this.dispatch(`globalThis.__deliverPluginMessage(JSON.parse(${JSON.stringify(json)}))`)
    if (pending) return pending.finally(() => this.notifyUiWaiters())
    this.notifyUiWaiters()
    return pending
  }

  private notifyUiWaiters() {
    if (!this.uiMessageWaiters.size) return
    const waiters = [...this.uiMessageWaiters]
    this.uiMessageWaiters.clear()
    for (const wake of waiters) wake()
  }

  private waitForUiMessage(deadline: number): Promise<void> {
    const remaining = Math.max(0, Math.ceil(deadline - performance.now()))
    if (remaining <= 0) return Promise.resolve()
    return new Promise<void>(resolve => {
      let done = false
      const wake = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.uiMessageWaiters.delete(wake)
        this.signal?.removeEventListener('abort', wake)
        resolve()
      }
      const timer = setTimeout(wake, remaining)
      this.uiMessageWaiters.add(wake)
      this.signal?.addEventListener('abort', wake, { once: true })
    })
  }

  close() {
    this.session?.abandonTurn()
    this.release()
  }

  private dispatch(code: string | (() => string | undefined), capture?: (context: QuickJSContext, result: QuickJSHandle) => void): Promise<void> | void {
    const run = () => {
      const session = this.session
      if (!this.context || !session || session.closed) return
      const fail = (error: unknown) => { this.close(); throw error }
      try {
        const source = typeof code === 'function' ? code() : code
        const pending = source === undefined ? undefined : this.evaluate(source, capture)
        if (pending) return pending.then(() => this.finishTurn()).catch(fail)
        this.finishTurn()
      } catch (error) { fail(error) }
    }
    const previous = this.currentTurn
    let completion
    if (previous) {
      if (this.queuedTurns >= PLUGIN_LIMITS.pendingTurns) throw new PluginApiError('plugin_limit', 'Too many pending plugin messages')
      this.queuedTurns += 1
      completion = previous.then(run).finally(() => { this.queuedTurns -= 1 })
    } else completion = run()
    if (!completion) return
    this.currentTurn = completion
    const clear = () => { if (this.currentTurn === completion) this.currentTurn = null }
    void completion.then(clear, clear)
    return completion
  }

  private finishTurn() {
    const session = this.session
    if (!this.context || !session) return
    // Guest-side appendChild moves are batched to amortize host calls; flush
    // them at the end of every successful turn so nodes created and appended
    // in the same script never remain detached or leak into the next UI turn.
    if (!session.closed) {
      try {
        const flushed = this.evalGuest('globalThis.__flushPluginPendingMoves ? globalThis.__flushPluginPendingMoves() : undefined')
        if (flushed && flushed.alive) flushed.dispose()
      } catch (error) {
        if (!session.closed) throw error
      }
    }
    session.flush()
    if (!this.parameterDiscovery && !session.closed && !session.uiShown && !session.listening && !session.nextInterval())
      session.complete()
    if (session.closed) this.release()
    else this.scheduleInterval()
  }

  private scheduleInterval() {
    if (this.intervalWakeup !== null) clearTimeout(this.intervalWakeup)
    this.intervalWakeup = null
    const session = this.session
    if (!this.context || !session || session.closed || this.intervalTurnPending) return
    const next = session.nextInterval()
    if (!next) return
    this.intervalWakeup = setTimeout(() => {
      this.intervalWakeup = null
      this.intervalTurnPending = true
      const reportError = this.onError
      const complete = () => { this.intervalTurnPending = false; this.scheduleInterval() }
      const fail = (error: unknown) => { this.close(); reportError?.(error) }
      try {
        const turn = this.dispatch(() => this.session?.advanceInterval(next.id)
          ? `globalThis.__deliverPluginTimer(${next.id})` : undefined)
        if (turn) void turn.then(complete, fail)
        else complete()
      } catch (error) { fail(error) }
    }, Math.max(0, Math.ceil(next.due - performance.now())))
  }

  private waitForTimer(delay: number) {
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(handle)
        this.cancelTimerWait = null
        resolve()
      }
      const handle = setTimeout(finish, Math.max(0, delay))
      this.cancelTimerWait = finish
    })
  }

  private evaluate(code: string, capture?: (context: QuickJSContext, result: QuickJSHandle) => void): Promise<void> | void {
    const session = this.session
    if (!this.context || !this.runtime || !session) throw new PluginApiError('plugin_closed', 'The plugin has finished')
    this.beginTurnBudget()
    const result = this.evalGuest(code)
    if (!result) return
    try {
      capture?.(this.context, result)
      this.drain()
      this.observeIntervalResults()
      const waiting = this.completionPending(result)
      if (!session.closed && !session.hasSuspendedPrompt() && (session.hasNetwork() || session.hasFontJobs() || session.hasFontCatalogJobs() || session.hasExportJobs() || session.hasPromptJobs() || session.hasTimers() || session.hasStorageJobs())) {
        // Hold completion promises so an asynchronous throw reaches the
        // caller, and dispose them before closing a suspended QuickJS turn.
        this.asyncResults.add(result)
        return this.finishAsync().then(() => {
          this.observeIntervalResults()
          for (const completion of this.asyncResults) {
            if (this.completionPending(completion) && this.retainForInterval(completion)) this.asyncResults.delete(completion)
          }
        }).finally(() => this.disposeAsyncResults())
      }
      if (waiting) this.retainForInterval(result)
    } finally {
      if (result.alive && !this.asyncResults.has(result) && !this.intervalResults.has(result)) result.dispose()
    }
  }

  private evalGuest(code: string, filename = 'plugin.js') {
    const context = this.context
    if (!context) return
    const evaluated = context.evalCode(code, filename, { type: 'global' })
    if (evaluated.error) {
      const message = guestText(context, evaluated.error)
      evaluated.dispose()
      if (this.session?.closed || closedNotice(message) != null || isPromptSuspend(message)) return
      throw this.guestError(message)
    }
    return evaluated.value
  }

  private promisePending(handle: QuickJSHandle): boolean {
    if (!this.context || !handle.alive) return false
    const state = this.context.getPromiseState(handle)
    if (state.type === 'pending') return true
    if (state.type === 'fulfilled' && !state.notAPromise) state.value.dispose()
    else if (state.type === 'rejected') state.error.dispose()
    return false
  }

  private readGuestStringResult(handle: QuickJSHandle): string | null {
    const context = this.context
    if (!context || !handle.alive) return null
    const state = context.getPromiseState(handle)
    if (state.type === 'pending') return null
    if (state.type === 'rejected') {
      const message = guestText(context, state.error)
      state.error.dispose()
      if (closedNotice(message) != null || isPromptSuspend(message)) return null
      throw errorFromGuest(message)
    }
    if (state.notAPromise) {
      if (context.typeof(handle) !== 'string')
        throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid result')
      return context.getString(handle)
    }
    try {
      if (context.typeof(state.value) !== 'string')
        throw new PluginApiError('plugin_failed', 'Plugin parameter suggestions returned an invalid result')
      return context.getString(state.value)
    } finally {
      state.value.dispose()
    }
  }

  private async evaluateStringResult(code: string, filename: string): Promise<string | null> {
    const session = this.session
    if (!this.context || !this.runtime || !session) throw new PluginApiError('plugin_closed', 'The plugin has finished')
    this.beginTurnBudget()
    const result = this.evalGuest(code, filename)
    if (!result) return null
    this.asyncResults.add(result)
    try {
      this.drain()
      this.observeIntervalResults()
      const immediate = this.readGuestStringResult(result)
      if (immediate !== null) return immediate
      const active = () => this.context !== null && this.session === session && !session.closed
      if (!active()) return null
      const hasPendingHostJobs = () =>
        session.hasNetwork() || session.hasFontJobs() || session.hasFontCatalogJobs() ||
        session.hasExportJobs() || session.hasPromptJobs() || session.hasTimers() || session.hasStorageJobs()
      const uiWaitDeadline = Math.min(this.turnDeadline, performance.now() + 8000)
      for (;;) {
        if (hasPendingHostJobs()) {
          await this.finishAsync(() => !this.promisePending(result))
        }
        if (!active()) return null
        this.drain()
        this.observeIntervalResults()
        const settled = this.readGuestStringResult(result)
        if (settled !== null) return settled
        if (!session.uiShown || this.signal?.aborted || performance.now() >= uiWaitDeadline) break
        await this.waitForUiMessage(uiWaitDeadline)
        if (!active()) return null
        this.refreshCpuBudget()
      }
      if (!active()) return null
      this.drain()
      this.observeIntervalResults()
      const settled = this.readGuestStringResult(result)
      if (settled !== null) return settled
      throw new PluginApiError('plugin_limit', 'Plugin parameter suggestions did not finish')
    } finally {
      this.asyncResults.delete(result)
      if (result.alive) result.dispose()
    }
  }

  /** The script completion promise is the host-visible channel for an async rejection.
   * A caught rejection fulfills. closePlugin's sentinel is a normal stop, not a failure. */
  private completionPending(result: QuickJSHandle): boolean {
    if (!this.context || !result.alive) return false
    const state = this.context.getPromiseState(result)
    if (state.type !== 'rejected') {
      if (state.type === 'fulfilled' && !state.notAPromise) state.value.dispose()
      return state.type === 'pending'
    }
    const message = guestText(this.context, state.error)
    state.error.dispose()
    if (this.session?.closed || closedNotice(message) != null || isPromptSuspend(message)) return false
    throw this.guestError(message)
  }

  private retainForInterval(result: QuickJSHandle) {
    if (!this.session?.nextInterval()) return false
    if (this.intervalResults.size >= PLUGIN_LIMITS.pendingTimers)
      throw new PluginApiError('plugin_limit', 'Too many outstanding interval promises')
    this.intervalResults.add(result)
    return true
  }

  private observeIntervalResults() {
    const intervals = this.session?.nextInterval()
    for (const result of this.intervalResults) {
      if (this.completionPending(result) && intervals) continue
      this.intervalResults.delete(result)
      result.dispose()
    }
  }

  private shouldInterruptGuest(): boolean {
    if (this.signal?.aborted) return true
    if (this.session?.closed) return true
    const now = performance.now()
    if (now > this.turnDeadline) {
      this.interruptReason = 'max'
      return true
    }
    if (now > this.sliceDeadline) {
      this.interruptReason = 'slice'
      return true
    }
    return false
  }

  private beginTurnBudget() {
    const now = performance.now()
    this.turnDeadline = now + this.runtimeMaxMs
    this.sliceDeadline = Math.min(now + this.runtimeMs, this.turnDeadline)
    this.interruptReason = null
  }

  private interruptMessage(): string {
    return this.interruptReason === 'max'
      ? `Plugin exceeded the ${this.runtimeMaxMs}ms maximum runtime`
      : `Plugin exceeded ${this.runtimeMs}ms`
  }

  private guestError(message: string): Error {
    if (message === 'interrupted' || message.endsWith('interrupted')) {
      this.signal?.throwIfAborted()
      if (this.interruptReason) return new PluginApiError('plugin_limit', this.interruptMessage())
    }
    if (this.sketchAdapter && !/^invalid_plugin:/i.test(message) && /\b(?:expecting\b|syntaxerror\b|unexpected token|invalid syntax|unexpected end of input)/i.test(message)) {
      return new PluginApiError('unsupported_api', `Sketch plugin script is not valid isolated JavaScript (CocoaScript or native syntax is unsupported): ${message}`)
    }
    return errorFromGuest(message)
  }

  private assertTurnBudget() {
    this.signal?.throwIfAborted()
    if (performance.now() <= this.turnDeadline) return
    this.interruptReason = 'max'
    throw new PluginApiError('plugin_limit', this.interruptMessage())
  }

  private refreshCpuBudget() {
    // Host calls and async I/O (font catalog/reads, storage, fetch, raster
    // export, prompts) are bounded by host-owned limits and must not consume
    // the guest's QuickJS CPU interrupt budget (#4652). Only the execution
    // slice is extended; the host-owned per-turn ceiling stays fixed so a
    // cooperative long plugin completes while a non-progressing loop or an
    // unbounded turn still fails closed (#4847, #4851).
    if (!this.runtime || this.signal?.aborted) return
    const now = performance.now()
    this.sliceDeadline = Math.min(now + this.runtimeMs, this.turnDeadline)
  }

  private async finishAsync(until?: () => boolean) {
    const session = this.session
    if (!session) return
    const active = () => this.context !== null && this.session === session && !session.closed
    let firedTimers = 0
    while (active() && !session.hasSuspendedPrompt()) {
      if (until?.()) break
      this.assertTurnBudget()
      const storage = session.takeStorageJob()
      if (storage) {
        let payload: Record<string, unknown>
        const signal = this.signal
        try { payload = { ok: true, value: await waitForAbort(session.performStorage(storage.operation), signal) } }
        catch (error) {
          if (signal?.aborted) throw abortReason(signal)
          payload = {
            ok: false, code: error instanceof PluginApiError ? error.code : 'storage_failed',
            message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
          }
        }
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishPluginStorage(${storage.id}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      if (session.hasPromptJobs()) {
        const promptJob = session.takePromptJob()
        if (!promptJob) break
        let payload: Record<string, unknown>
        const signal = this.signal
        try {
          if (!this.onPromptInput) {
            payload = { ok: false, code: 'ui_input_unavailable', message: 'Interactive input prompt is not available in this host' }
          } else {
            const response = await waitForPromptAbort(Promise.resolve(this.onPromptInput(promptJob.request)), signal)
            if (response.cancelled) payload = { ok: false, code: 'user_cancelled', message: 'User cancelled input prompt' }
            else payload = { ok: true, value: response.value, ...(response.values ? { values: response.values } : {}) }
          }
        } catch (error) {
          if (signal?.aborted) throw abortReason(signal)
          payload = {
            ok: false,
            code: error instanceof PluginApiError ? error.code : 'prompt_failed',
            message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          }
        }
        // Waiting for a user prompt should not consume the guest's CPU budget.
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishPromptInput(${JSON.stringify(promptJob.id)}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      if (session.hasNetwork()) {
        const job = session.takeNetwork()
        if (!job) break
        let payload: Record<string, unknown>
        const signal = this.signal
        try { payload = await waitForAbort(performPluginFetch(job, this.fetchImpl, this.networkDomains, session.limits.fetchResponseBytes), signal) }
        catch (error) {
          if (signal?.aborted) throw abortReason(signal)
          payload = { ok: false, code: error instanceof PluginApiError ? error.code : 'network_denied', message: error instanceof Error ? error.message : String(error) }
        }
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishFetch(${job.id}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      if (session.hasFontJobs()) {
        const job = session.takeFontJobs()
        if (!job) break
        const payload = await waitForAbort(this.loadSystemFont(job), this.signal)
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishFont(${JSON.stringify(job.id)}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      if (session.hasFontCatalogJobs()) {
        const job = session.takeFontCatalogJob()
        if (!job) break
        const payload = await waitForAbort(this.loadSystemFontCatalog(), this.signal)
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishFontCatalog(${JSON.stringify(job.id)}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      const job = session.takeExportJobs()
      if (job) {
        let payload: Record<string, unknown>
        const signal = this.signal
        try { payload = { ok: true, ...(await waitForAbort(session.captureRasterExport(job, this.exportAbort.signal), signal)) } }
        catch (error) {
          if (signal?.aborted) throw abortReason(signal)
          const code = error instanceof PluginApiError || error instanceof AutomationError && error.code === 'export_limit' ? error.code : 'export_failed'
          payload = { ok: false, code, message: (error instanceof Error ? error.message : String(error)).slice(0, 500) }
        }
        this.refreshCpuBudget()
        this.inject(`globalThis.__finishExport(${JSON.stringify(job.id)}, ${JSON.stringify(payload)})`)
        this.drain()
        continue
      }
      const timer = session.nextTimer()
      if (!timer) break
      if (++firedTimers > PLUGIN_LIMITS.timerCallbacksPerTurn) {
        throw new PluginApiError('plugin_limit', 'Plugin timer work exceeded its turn budget')
      }
      await waitForAbort(this.waitForTimer(Math.ceil(timer.due - performance.now())), this.signal)
      if (!active()) break
      this.assertTurnBudget()
      this.refreshCpuBudget()
      session.assertCurrent()
      if (session.consumeTimer(timer.id)) {
        const result = this.evalGuest(`globalThis.__deliverPluginTimer(${timer.id})`, 'plugin-timer.js')
        if (result) this.asyncResults.add(result)
        this.drain()
        this.observeIntervalResults()
        if (result) this.completionPending(result)
      }
    }
  }
  private async systemFaceList(): Promise<readonly import('./session').PluginSystemFontFace[] | null> {
    if (!this.systemFonts) return null
    this.systemFaces ??= this.systemFonts.list()
    const faces = await this.systemFaces
    return faces ? normalizeSystemFontFaces(faces) : null
  }

  /** Resolves one loadFontAsync miss: catalog match, byte read, then the same
   * `font.import` admission (parsing, embedding rights, budgets) as any other
   * caller. The plugin promise resolves only after the document owns the font. */
  private async loadSystemFont(job: PluginFontJob): Promise<Record<string, unknown>> {
    try {
      const session = this.session
      if (!session) return { ok: false, code: 'plugin_closed', message: 'The plugin has finished' }
      const systemFonts = this.systemFonts
      if (!systemFonts) {
        if (session.hasDocumentFamily(job.family)) return { ok: true }
        return { ok: false, code: 'font_unavailable', message: `Font ${job.family} is not loaded in this document` }
      }
      const faces = await this.systemFaceList()
      if (!this.context || this.session !== session || session.closed) return { ok: false, code: 'plugin_closed', message: 'The plugin has finished' }
      if (!faces) {
        if (session.hasDocumentFamily(job.family)) return { ok: true }
        return { ok: false, code: 'font_unavailable', message: 'No system font catalog is available in this build' }
      }
      const face = session.matchSystemFont(faces, job.family, job.style)
      if (!face) {
        if (session.hasDocumentFamily(job.family)) return { ok: true }
        return { ok: false, code: 'font_unavailable', message: `Font ${job.family} ${job.style} is not installed` }
      }
      if (session.reuseImportedSystemFont(job, face)) return { ok: true }
      const bytes = await systemFonts.read({ id: face.id })
      if (!this.context || this.session !== session || session.closed) return { ok: false, code: 'plugin_closed', message: 'The plugin has finished' }
      if (!bytes) return { ok: false, code: 'font_unavailable', message: `Font ${job.family} could not be read` }
      const resolved = resolvePluginSystemFontRead(face, bytes)
      if ('error' in resolved) return { ok: false, code: 'font_failed', message: resolved.error }
      session.importSystemFont(job, bytes.data, resolved.face, resolved.index)
      return { ok: true }
    } catch (error) {
      const code = error instanceof PluginApiError ? error.code : 'font_failed'
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, code, message: message.slice(0, 500) }
    }
  }

  /** Resolves listAvailableFontsAsync from the same cached host catalog that
   * loadFontAsync matches. Only names/styles are returned; reads happen later. */
  private async loadSystemFontCatalog(): Promise<Record<string, unknown>> {
    try {
      const session = this.session
      if (!session) return { ok: false, code: 'plugin_closed', message: 'The plugin has finished' }
      const faces = this.systemFonts ? await this.systemFaceList() : null
      if (!this.context || this.session !== session || session.closed) return { ok: false, code: 'plugin_closed', message: 'The plugin has finished' }
      return { ok: true, fonts: session.availableFonts(faces) }
    } catch (error) {
      const code = error instanceof PluginApiError ? error.code : 'font_failed'
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, code, message: message.slice(0, 500) }
    }
  }

  private inject(code: string) {
    this.evalGuest(code, 'plugin-async.js')?.dispose()
  }

  private drain() {
    if (!this.runtime || !this.context) return
    for (let guard = 0; guard < 100 && this.runtime.hasPendingJob(); guard++) {
      const jobs = executePendingJobsSafely(this.runtime, 1000)
      try {
        if (jobs.error) {
          const message = guestText(this.context, jobs.error)
          if (!this.session?.closed && closedNotice(message) == null && !isPromptSuspend(message)) throw this.guestError(message)
        }
      } finally { jobs.dispose() }
    }
    if (this.runtime.hasPendingJob()) throw new PluginApiError('plugin_limit', 'Plugin async work did not finish')
  }

  private release() {
    // Null out runtime/context/session handles before disposal and isolate
    // QuickJS teardown errors so stopping a plugin can never wedge the host
    // panel, pin the closed editor/document, or leave the plugin UI open (#4651, #4652).
    const context = this.context
    const runtime = this.runtime
    const session = this.session
    this.context = null
    this.runtime = null
    this.session = null
    if (session) {
      this.released ??= {
        ui: session.ui, closed: session.closed, closeMessage: session.closeMessage, flushes: session.flushes,
        applying: session.applying, codegen: [...session.codegenOutputs],
        codegenLanguage: session.codegenLanguage, codegenUnitOption: session.codegenUnitOption, codegenUnit: session.codegenUnit,
      }
      try { session.abandonTurn() } catch {}
    }
    this.notifyUiWaiters()
    this.signal?.removeEventListener('abort', this.stopOnAbort)
    this.signal = undefined
    this.fetchImpl = undefined
    this.networkDomains = []
    this.systemFonts = undefined
    this.systemFaces = null
    this.onError = undefined
    this.onPromptInput = undefined
    try { this.exportAbort.abort() } catch {}
    try { this.cancelTimerWait?.() } catch {}
    if (this.intervalWakeup !== null) clearTimeout(this.intervalWakeup)
    this.intervalWakeup = null
    for (const completion of this.intervalResults) {
      try { if (completion.alive) completion.dispose() } catch {}
    }
    this.intervalResults.clear()
    this.disposeAsyncResults()
    if (context) {
      try { context.dispose() } catch {}
    }
    if (runtime) {
      try { runtime.dispose() } catch {}
    }
    if (session) {
      try { session.release() } catch (error) { void error }
    }
  }

  private disposeAsyncResults() {
    for (const completion of this.asyncResults) {
      try { if (completion.alive) completion.dispose() } catch {}
    }
    this.asyncResults.clear()
  }
}

const MAX_FETCH_BODY_BYTES = 1024 * 1024
const MAX_FETCH_REDIRECTS = 5

function packHostBinaryMessage(value: unknown, seen = new Set<unknown>(), depth = 0): unknown {
  if (depth > 32) throw new PluginApiError('invalid_value', 'Plugin UI message exceeds nesting depth')
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array) return { __futureox_u8__: bytesToBase64(value) }
  if (value instanceof ArrayBuffer) return { __futureox_u8__: bytesToBase64(new Uint8Array(value)) }
  if (seen.has(value)) throw new PluginApiError('invalid_value', 'Plugin UI message cannot contain circular references')
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => packHostBinaryMessage(item, seen, depth + 1))
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      if (entry !== undefined) out[key] = packHostBinaryMessage(entry, seen, depth + 1)
    }
    const outKeys = Object.keys(out)
    if (outKeys.length === 1 && (outKeys[0] === '__futureox_u8__' || outKeys[0] === '__futureox_u8_esc__')) {
      return { __futureox_u8_esc__: out }
    }
    return out
  } finally {
    seen.delete(value)
  }
}

async function readBoundedResponseBytes(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.().catch(() => {})
    throw new PluginApiError('plugin_limit', 'Plugin fetch response is too large')
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > limit) throw new PluginApiError('plugin_limit', 'Plugin fetch response is too large')
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => {})
        throw new PluginApiError('plugin_limit', 'Plugin fetch response is too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function performPluginFetch(
  job: { url: string; method: string; headers: Record<string, string>; body: string | null },
  fetchImpl: PluginFetch | undefined,
  domains: readonly string[],
  maxResponseBytes: number,
) {
  const initialDecision = matchNetworkAccess(job.url, domains)
  if (!initialDecision.ok) throw new PluginApiError('network_denied', initialDecision.reason)
  const effectiveMaxResponseBytes = Math.min(MAX_FETCH_BODY_BYTES, Math.max(0, Math.floor(maxResponseBytes)))
  const result = fetchImpl
    ? await fetchImpl(initialDecision.url.toString(), {
        method: job.method,
        headers: job.headers,
        ...(job.body == null || job.method === 'GET' || job.method === 'HEAD' ? {} : { body: job.body }),
      })
    : await platformFetchBounded(initialDecision.url.toString(), {
        method: job.method,
        headers: job.headers,
        ...(job.body == null || job.method === 'GET' || job.method === 'HEAD' ? {} : { body: job.body }),
      }, domains, effectiveMaxResponseBytes)
  const decision = matchNetworkAccess(result.url, domains)
  if (!decision.ok) throw new PluginApiError('network_denied', 'Plugin fetch redirected outside declared domains')
  if (result.body.byteLength > maxResponseBytes) throw new PluginApiError('plugin_limit', 'Plugin fetch response is too large')
  return { ok: true, status: result.status, url: result.url, headers: result.headers, bodyBase64: bytesToBase64(result.body) }
}

async function platformFetchBounded(
  input: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  domains: readonly string[],
  maxResponseBytes: number = MAX_FETCH_BODY_BYTES,
) {
  let currentUrl = input
  let currentMethod = init.method
  let currentHeaders = { ...init.headers }
  let currentBody = init.body
  const signal = AbortSignal.timeout(8_000)
  for (let hop = 0; hop <= MAX_FETCH_REDIRECTS; hop++) {
    const response = await fetch(currentUrl, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
      redirect: 'manual',
      credentials: 'omit',
      signal,
    })
    const status = response.status
    const isRedirect = status === 301 || status === 302 || status === 303 || status === 307 || status === 308
    if (isRedirect) {
      await response.body?.cancel?.().catch(() => {})
      if (hop === MAX_FETCH_REDIRECTS) {
        throw new PluginApiError('network_denied', 'Plugin fetch exceeded redirect limit')
      }
      const location = response.headers.get('location')
      if (!location) throw new PluginApiError('network_denied', 'Plugin fetch redirect missing Location header')
      let resolved: string
      try { resolved = new URL(location, currentUrl).toString() } catch {
        throw new PluginApiError('network_denied', 'Plugin fetch redirect target is invalid')
      }
      const nextDecision = matchNetworkAccess(resolved, domains)
      if (!nextDecision.ok) {
        throw new PluginApiError('network_denied', 'Plugin fetch redirected outside declared domains')
      }
      const nextOrigin = nextDecision.url.origin
      const prevOrigin = new URL(currentUrl).origin
      const nextHeaders = { ...currentHeaders }
      if (nextOrigin !== prevOrigin) {
        delete nextHeaders.authorization
        delete nextHeaders['proxy-authorization']
      }
      const dropBody = status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')
      if (dropBody) {
        currentMethod = 'GET'
        currentBody = undefined
        delete nextHeaders['content-type']
      }
      currentHeaders = nextHeaders
      currentUrl = nextDecision.url.toString()
      continue
    }
    const bytes = await readBoundedResponseBytes(response, Math.min(MAX_FETCH_BODY_BYTES, Math.max(0, Math.floor(maxResponseBytes))))
    const headers: Record<string, string> = {}
    const type = response.headers.get('content-type')
    if (type) headers['content-type'] = type
    return { status, url: response.url || currentUrl, headers, body: bytes }
  }
  throw new PluginApiError('network_denied', 'Plugin fetch exceeded redirect limit')
}

export async function openPlugin(editor: Parameters<typeof createPluginSession>[0], bundle: PluginBundle, hooks?: PluginHooks) {
  return PluginController.open(bundle, editor, hooks)
}

/** Load parameter handlers without starting the command or granting guest
 * writes, visible UI, storage, or file operations. Hidden UI (`visible: false`)
 * and allowlisted fetches are permitted so plugins such as Capital can supply
 * parameter suggestions (#4933). Callers own the lifetime. */
export async function openPluginParameterDiscovery(
  editor: Parameters<typeof createPluginSession>[0],
  bundle: PluginBundle,
  hooks?: Pick<PluginHooks, 'command' | 'mode' | 'signal' | 'isModeCurrent' | 'onUi' | 'onPostMessage' | 'fetch' | 'onError'>,
) {
  const controller = await PluginController.open(bundle, editor, hooks, true)
  return {
    suggest: async (key: string, query: string, values?: Readonly<Record<string, PluginParameterValue>>) => {
      const bounded = Object.fromEntries(Object.entries(values ?? {}).slice(0, 16)
        .filter(([name, value]) => name.length <= 80 && isPluginParameterValue(value)))
      const result = await controller.suggestParameters(key.slice(0, 80), query.slice(0, 512), bounded)
      const suggestions = result.suggestions.filter((item): item is { name: string; data: PluginParameterValue; icon?: string } =>
        item.name.length <= 512 && isPluginParameterValue(item.data))
      return { ...result, suggestions }
    },
    deliver: (message: unknown) => controller.deliver(message),
    close: () => controller.close(),
  }
}
