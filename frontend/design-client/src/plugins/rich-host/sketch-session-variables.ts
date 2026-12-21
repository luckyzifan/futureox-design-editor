import { PluginApiError } from './errors'
import { utf8ByteLength } from '../../shared/encoding'

/** Bounded in-memory Sketch session variables (never persisted to storage or documents). */
export const SKETCH_SESSION_VARIABLE_LIMITS = {
  keyChars: 200,
  keysPerPlugin: 64,
  valueBytes: 64 * 1024,
  bytesPerPlugin: 256 * 1024,
  bytesPerDocument: 512 * 1024,
  scopesPerDocument: 32,
} as const

type StoredVariable = { json: string; bytes: number }
type ScopeStore = { values: Map<string, StoredVariable>; bytes: number }
type DocumentStore = { scopes: Map<string, ScopeStore>; bytes: number }

const documents = new WeakMap<object, DocumentStore>()

function keyOf(raw: unknown): string {
  const key = typeof raw === 'string' ? raw : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : ''
  if (
    !key ||
    key.length > SKETCH_SESSION_VARIABLE_LIMITS.keyChars ||
    /[\u0000-\u001f]/.test(key) ||
    key === '__proto__' || key === 'constructor' || key === 'prototype'
  ) {
    throw new PluginApiError('invalid_value', 'Sketch session variable key is invalid')
  }
  return key
}

function documentStore(editor: object): DocumentStore {
  let store = documents.get(editor)
  if (!store) {
    store = { scopes: new Map(), bytes: 0 }
    documents.set(editor, store)
  }
  return store
}

function scopeStore(editor: object, scope: string): { document: DocumentStore; plugin: ScopeStore } {
  const document = documentStore(editor)
  let plugin = document.scopes.get(scope)
  if (!plugin) {
    if (document.scopes.size >= SKETCH_SESSION_VARIABLE_LIMITS.scopesPerDocument) {
      throw new PluginApiError('plugin_limit', 'Too many Sketch plugin sessions in this document')
    }
    plugin = { values: new Map(), bytes: 0 }
    document.scopes.set(scope, plugin)
  }
  return { document, plugin }
}

function removeKey(document: DocumentStore, plugin: ScopeStore, key: string) {
  const previous = plugin.values.get(key)
  if (!previous) return
  plugin.values.delete(key)
  plugin.bytes -= previous.bytes
  document.bytes -= previous.bytes
}

/**
 * Handle a host RPC for `sketch/settings` session variables. Storage is scoped
 * to the editor (document session) and the plugin's host-derived package scope.
 */
export function handleSketchSessionVariable(
  editor: object,
  scope: string,
  op: string,
  body: Record<string, unknown>,
  sketchCompatibility: boolean,
): unknown {
  if (!sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Sketch session variables require the local Sketch plugin adapter')
  }
  if (op === 'sketchSessionVariableGet') {
    const existing = documents.get(editor)?.scopes.get(scope)?.values.get(keyOf(body.key))
    return existing ? { found: true, value: JSON.parse(existing.json) as unknown } : { found: false }
  }
  const key = keyOf(body.key)
  if (op === 'sketchSessionVariableDelete' || (op === 'sketchSessionVariableSet' && body.value === undefined)) {
    const existing = documents.get(editor)
    const plugin = existing?.scopes.get(scope)
    if (existing && plugin) removeKey(existing, plugin, key)
    return null
  }
  if (op !== 'sketchSessionVariableSet') {
    throw new PluginApiError('unsupported_api', `${op} is not available on this plugin host`)
  }
  let json: string | undefined
  try { json = JSON.stringify(body.value) } catch {
    throw new PluginApiError('invalid_value', 'Sketch session variable could not be serialized')
  }
  if (json === undefined) throw new PluginApiError('invalid_value', 'Sketch session variable could not be serialized')
  const bytes = utf8ByteLength(json)
  if (bytes > SKETCH_SESSION_VARIABLE_LIMITS.valueBytes) {
    throw new PluginApiError('plugin_limit', 'Sketch session variable exceeds the local session memory limit')
  }
  const { document, plugin } = scopeStore(editor, scope)
  const previous = plugin.values.get(key)
  if (!previous && plugin.values.size >= SKETCH_SESSION_VARIABLE_LIMITS.keysPerPlugin) {
    throw new PluginApiError('plugin_limit', 'Too many Sketch session variables')
  }
  const nextPluginBytes = plugin.bytes - (previous?.bytes ?? 0) + bytes
  const nextDocumentBytes = document.bytes - (previous?.bytes ?? 0) + bytes
  if (
    nextPluginBytes > SKETCH_SESSION_VARIABLE_LIMITS.bytesPerPlugin ||
    nextDocumentBytes > SKETCH_SESSION_VARIABLE_LIMITS.bytesPerDocument
  ) {
    throw new PluginApiError('plugin_limit', 'Sketch session variables exceed the local session memory limit')
  }
  plugin.values.set(key, { json, bytes })
  plugin.bytes = nextPluginBytes
  document.bytes = nextDocumentBytes
  return null
}
