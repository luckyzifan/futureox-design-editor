import type { Editor } from '../engine'
import { hasPendingEdits } from '../pending-edits'
import { memoryPluginStorage } from './rich-host/client-storage'
import { PluginApiError } from './rich-host/errors'
import { parsePluginManifest, type PluginBundle } from './rich-host/manifest'
import type { PluginController } from './rich-host/runtime'

const REJECT_OPS = new Set(['pluginDataSet', 'sharedPluginDataSet', 'relaunchDataSet', 'loadAllPages'])
const GUARD = `figma.loadAllPagesAsync = function () { return Promise.reject(new Error('unsupported_api: loadAllPagesAsync is not supported by use_figma')) }
figma.createImageAsync = function () { return Promise.reject(new Error('unsupported_api: createImageAsync is not supported by use_figma')) }
`

type PluginRunRequest = {
  params?: Record<string, unknown>
  documentId?: string
  session?: number
  expectedRevision?: number
  signal?: AbortSignal
}

function failure(editor: Editor, code: string, message: string) {
  return {
    ok: false as const, method: 'use_figma', documentId: editor.state.doc.id, session: editor.sessionGeneration, revision: editor.state.version,
    error: { code, message: message.slice(0, 500) },
  }
}

/** Run one use_figma script on the open editor through the QuickJS Plugin API host. */
export async function runUseFigmaCode(editor: Editor, request: PluginRunRequest = {}) {
  const params = request.params ?? {}
  const code = typeof params.code === 'string' ? params.code : ''
  const description = typeof params.description === 'string' ? params.description : ''
  const fileKey = typeof params.fileKey === 'string' ? params.fileKey : null
  if (request.expectedRevision !== undefined && editor.state.version !== request.expectedRevision)
    return failure(editor, 'stale_revision', 'The document changed. Read it again before use_figma.')
  if (editor.interactionActive) return failure(editor, 'interaction_active', 'Finish or cancel the current editor gesture before automation edits')
  if (hasPendingEdits(editor)) return failure(editor, 'pending_edits', 'Finish the current text or property input before automation edits; the input has been preserved')
  if (editor.state.busy) return failure(editor, 'busy', 'The editor has an operation in progress')
  const name = description.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) || 'use_figma'
  const bundle: PluginBundle = {
    manifest: parsePluginManifest({
      name, id: 'futureox.mcp.use-figma', api: '1.0.0', main: 'code.js', editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main: GUARD + code,
    ui: null,
  }
  let controller: PluginController | undefined
  try {
    const { openPlugin } = await import('./rich-host/runtime')
    controller = await openPlugin(editor, bundle, { signal: request.signal, fileKey, rejectOps: REJECT_OPS, storage: memoryPluginStorage() })
    const revision = editor.state.version
    const closeMessage = controller.closeMessage
    const notifications = [...controller.notifications].slice(0, 20)
    return {
      ok: true as const, method: 'use_figma', documentId: editor.state.doc.id, session: editor.sessionGeneration, revision,
      result: {
        description, fileKey, revision, closeMessage, notifications,
        modelText: closeMessage || `Ran Plugin API code against the open document. Revision ${revision}.`,
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Plugin code failed'
    const reported = error instanceof PluginApiError ? error.code : 'plugin_failed'
    const codeName = reported === 'unsupported_api' || message.includes('unsupported_api') ? 'unsupported_api' : reported
    return failure(editor, codeName, message)
  } finally {
    controller?.close()
  }
}
