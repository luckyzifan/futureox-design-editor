import type { Editor } from '../../engine'
import { PluginApiError } from './errors'
import type { PluginBundle } from './manifest'
import { openPlugin, type PluginController, type PluginHooks } from './runtime'

export type SketchSelectionListenerStopReason = 'user' | 'document_changed' | 'error' | 'dispose'

export type SketchSelectionListenerOptions = Omit<PluginHooks, 'command' | 'parameters' | 'mode' | 'sketchSelection' | 'sketchActionContext' | 'onController'> & {
  onStop?: (reason: SketchSelectionListenerStopReason) => void
  onEventCompleted?: (info: { oldIds: readonly string[]; newIds: readonly string[]; notifications: readonly string[] }) => void
}

export type SketchSelectionListener = {
  readonly active: boolean
  readonly documentId: string | null
  start(): void
  stop(reason?: SketchSelectionListenerStopReason): void
  whenIdle(): Promise<void>
}

const MAX_SELECTION_IDS = 80

function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false
  }
  return true
}

/**
 * Explicit user-controlled lifecycle host for local Sketch plugins whose
 * manifest declares a `SelectionChanged.finish` action (#5137).
 *
 * - Never executes plugin code on construction, discovery, or installation.
 * - Starts only on explicit `start()`, scoped strictly to the active document
 *   and session generation.
 * - Tears down immediately on `stop()`, document switch, session reload, or
 *   error, aborting any in-flight run and rejecting cross-document delivery.
 */
export function createSketchSelectionListener(
  editor: Editor,
  bundle: PluginBundle,
  options: SketchSelectionListenerOptions = {},
): SketchSelectionListener {
  let active = false
  let scopedDocumentId: string | null = null
  let scopedGeneration = 0
  let trackedPageId = ''
  let lastSelection: string[] = []
  let unsubscribe: (() => void) | null = null
  let runAbort: AbortController | null = null
  let currentController: PluginController | null = null
  let inFlight = false
  let pendingEvent: { pageId: string; oldIds: string[]; newIds: string[] } | null = null
  let drainPromise: Promise<void> = Promise.resolve()
  let listenerGeneration = 0

  function stop(reason: SketchSelectionListenerStopReason = 'user') {
    if (!active) return
    active = false
    listenerGeneration += 1
    pendingEvent = null
    const off = unsubscribe
    unsubscribe = null
    const abort = runAbort
    runAbort = null
    const controller = currentController
    currentController = null
    scopedDocumentId = null
    if (off) {
      try { off() } catch (error) { void error }
    }
    if (abort) {
      try { abort.abort() } catch (error) { void error }
    }
    if (controller) {
      try { controller.close() } catch (error) { void error }
    }
    options.onStop?.(reason)
  }

  function isCurrentScope(token: number, pageId: string): boolean {
    return (
      active &&
      token === listenerGeneration &&
      scopedDocumentId !== null &&
      editor.authoredDocument.id === scopedDocumentId &&
      editor.sessionGeneration === scopedGeneration &&
      editor.state.page === pageId
    )
  }

  async function dispatchOne(token: number, event: { pageId: string; oldIds: string[]; newIds: string[] }) {
    if (!isCurrentScope(token, event.pageId)) return
    const docId = scopedDocumentId
    if (docId === null) return
    if (event.oldIds.length > MAX_SELECTION_IDS || editor.state.selection.length > MAX_SELECTION_IDS) return
    if (options.isModeCurrent && !options.isModeCurrent()) {
      stop('document_changed')
      return
    }
    const abort = new AbortController()
    runAbort = abort
    const onOuterAbort = () => abort.abort()
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })
    let controller: PluginController | null = null
    try {
      controller = await openPlugin(editor, bundle, {
        ...options,
        signal: abort.signal,
        onController: activeController => {
          if (active && token === listenerGeneration) {
            currentController = activeController
          } else if (activeController) {
            try { activeController.close() } catch (closeError) { void closeError }
          }
        },
        onNotify: message => {
          if (isCurrentScope(token, event.pageId)) options.onNotify?.(message)
        },
        onPostMessage: message => {
          if (isCurrentScope(token, event.pageId)) options.onPostMessage?.(message)
        },
        onError: error => {
          if (active && token === listenerGeneration) {
            options.onError?.(error)
            stop('error')
          }
        },
        sketchSelection: {
          documentId: docId,
          generation: scopedGeneration,
          pageId: event.pageId,
          oldIds: event.oldIds,
        },
      })
      currentController = controller
      const notifications = [...controller.notifications]
      const deliveredSelection = [...editor.state.selection]
      controller.close()
      currentController = null
      if (active && token === listenerGeneration) {
        options.onEventCompleted?.({
          oldIds: event.oldIds,
          newIds: deliveredSelection,
          notifications,
        })
      }
    } catch (error) {
      if (controller) {
        try { controller.close() } catch (closeError) { void closeError }
      }
      if (currentController === controller) currentController = null
      if (!active || token !== listenerGeneration || abort.signal.aborted) return
      if (error instanceof PluginApiError && (error.code === 'editor_mode_changed' || error.code === 'document_changed')) {
        stop('document_changed')
        return
      }
      options.onError?.(error)
      stop('error')
    } finally {
      options.signal?.removeEventListener('abort', onOuterAbort)
      if (runAbort === abort) runAbort = null
    }
  }

  function pump(token: number) {
    if (inFlight || !active || token !== listenerGeneration) return
    const next = pendingEvent
    if (!next) return
    pendingEvent = null
    inFlight = true
    const step = dispatchOne(token, next).finally(() => {
      inFlight = false
      if (active && token === listenerGeneration && pendingEvent) {
        pump(token)
      }
    })
    drainPromise = drainPromise.then(() => step, () => step)
  }

  function start() {
    if (active) return
    if (!bundle.sketchAdapter || !bundle.sketchSelectionFinished) {
      throw new PluginApiError('unsupported_api', 'No local Sketch selection action is available in this plugin bundle')
    }
    if (options.signal?.aborted) {
      throw new PluginApiError('editor_mode_changed', 'Selection listener was aborted before starting')
    }
    if (options.isModeCurrent && !options.isModeCurrent()) {
      throw new PluginApiError('editor_mode_changed', 'The editor mode is not current for this Sketch selection listener')
    }
    active = true
    listenerGeneration += 1
    const token = listenerGeneration
    scopedDocumentId = editor.authoredDocument.id
    scopedGeneration = editor.sessionGeneration
    trackedPageId = editor.state.page
    lastSelection = [...editor.state.selection]
    pendingEvent = null

    const onSignalAbort = () => stop('dispose')
    options.signal?.addEventListener('abort', onSignalAbort, { once: true })

    const unsub = editor.subscribe(() => {
      if (!active || token !== listenerGeneration) return
      if (editor.authoredDocument.id !== scopedDocumentId || editor.sessionGeneration !== scopedGeneration) {
        stop('document_changed')
        return
      }
      if (options.isModeCurrent && !options.isModeCurrent()) {
        stop('document_changed')
        return
      }
      // Ignore selection updates caused while this listener's own handler is applying.
      if (currentController?.applying) {
        lastSelection = [...editor.state.selection]
        trackedPageId = editor.state.page
        return
      }
      const nextPageId = editor.state.page
      const nextSelection = [...editor.state.selection]
      if (nextPageId !== trackedPageId) {
        trackedPageId = nextPageId
        lastSelection = nextSelection
        pendingEvent = null
        return
      }
      if (sameSelection(lastSelection, nextSelection)) return
      const oldIds = lastSelection
      lastSelection = nextSelection
      if (pendingEvent && pendingEvent.pageId === nextPageId) {
        // Coalesce burst changes while keeping the original pre-burst oldIds.
        pendingEvent = { pageId: nextPageId, oldIds: pendingEvent.oldIds, newIds: nextSelection }
      } else {
        pendingEvent = { pageId: nextPageId, oldIds, newIds: nextSelection }
      }
      pump(token)
    })

    unsubscribe = () => {
      options.signal?.removeEventListener('abort', onSignalAbort)
      unsub()
    }
  }

  return {
    get active() { return active },
    get documentId() { return scopedDocumentId },
    start,
    stop,
    async whenIdle() {
      // Wait through any chained queued events until none remain.
      for (let guard = 0; guard < 64; guard++) {
        await drainPromise
        if (!inFlight && !pendingEvent) break
      }
    },
  }
}
