import type { Editor } from '../engine'
import { hasPendingEdits } from '../pending-edits'
import { memoryPluginStorage } from './rich-host/client-storage'
import { PluginApiError } from './rich-host/errors'
import { openPlugin, type PluginController } from './rich-host/runtime'
import { buildSketchPluginBundle, parseSketchManifest } from './rich-host/sketch-plugin'
import { sketchRunScriptSource } from '../sketch-run-script-source'

type SketchRunRequest = {
  params?: Record<string, unknown>
  documentId?: string
  session?: number
  expectedRevision?: number
  signal?: AbortSignal
}

function failure(editor: Editor, code: string, message: string) {
  return {
    ok: false as const, method: 'run_code', documentId: editor.state.doc.id, session: editor.sessionGeneration, revision: editor.state.version,
    error: { code, message: message.slice(0, 500) },
  }
}

/** Run bounded Sketch Plugin API JavaScript in the isolated QuickJS plugin host. */
export async function runSketchCode(editor: Editor, request: SketchRunRequest = {}) {
  const params = request.params ?? {}
  const code = typeof params.code === 'string' ? params.code : ''
  if (!code.trim() || code.length > 50_000) return failure(editor, 'invalid_params', 'run_code requires nonempty Sketch Plugin API code of at most 50000 characters')
  if (request.expectedRevision !== undefined && editor.state.version !== request.expectedRevision)
    return failure(editor, 'stale_revision', 'The document changed. Read it again before run_code.')
  if (editor.interactionActive) return failure(editor, 'interaction_active', 'Finish or cancel the current editor gesture before automation edits')
  if (hasPendingEdits(editor)) return failure(editor, 'pending_edits', 'Finish the current text or property input before automation edits; the input has been preserved')
  if (editor.state.busy) return failure(editor, 'busy', 'The editor has an operation in progress')
  let controller: PluginController | undefined
  try {
    const manifest = parseSketchManifest({
      name: 'run_code', identifier: 'futureox.mcp.run-code', version: '1.0.0',
      commands: [{ name: 'Run Code', identifier: 'run', script: 'script.js', handler: 'onRun' }],
    })
    const bundle = buildSketchPluginBundle(manifest, new Map([['script.js', sketchRunScriptSource(code)]]))
    controller = await openPlugin(editor, bundle, {
      signal: request.signal,
      storage: memoryPluginStorage(),
    })
    const revision = editor.state.version
    const closeMessage = controller.closeMessage
    const notifications = [...controller.notifications].slice(0, 20)
    const logs = [...controller.logs].slice(-100)
    return {
      ok: true as const, method: 'run_code', documentId: editor.state.doc.id, session: editor.sessionGeneration, revision,
      result: {
        revision, closeMessage, notifications, logs,
        modelText: closeMessage || `Ran Sketch Plugin API code against the open document. Revision ${revision}.`,
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Sketch plugin code failed'
    const reported = error instanceof PluginApiError ? error.code : 'plugin_failed'
    return failure(editor, reported, message)
  } finally {
    controller?.close()
  }
}
