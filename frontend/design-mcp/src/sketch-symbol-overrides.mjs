import { isRecord } from './framing.mjs'

const name = 'get_symbol_overrides'
const scope = 'direct-source-text-only'
const maxChildren = 12
const maxOutputBytes = 48 * 1024
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512
const counter = value => Number.isSafeInteger(value) && value >= 0
const failure = (code, message) => ({ ok: false, method: name, error: { code, message } })
const invalidSnapshot = () => failure('invalid_override_snapshot', 'The native instance or template receipt is missing, inconsistent, or not bound to the requested snapshot.')
const overLimit = () => failure('override_limit', 'The local override inspection exceeds the size or read budget; no partial output was returned.')
const requiredTools = ['design_document_get', 'design_node_get', 'design_component_get']

export const symbolOverrides = {
  name,
  description: 'Read source eligibility and saved literal text overrides for direct text children of one attached Futureox component instance. Partial local schema; not effective text, nested overrides, or an edit permission.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['targetDocumentID', 'instanceID', 'expectedSession', 'expectedRevision'],
    properties: {
      targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
      instanceID: { type: 'string', minLength: 1, maxLength: 512 },
      expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

export const canReadSymbolOverrides = nativeNames => requiredTools.every(name => nativeNames.has(name))

export async function readSymbolOverrides(operation, available, args, context, terminalSignal) {
  if (!isRecord(args) || Object.keys(args).some(key => !Object.hasOwn(symbolOverrides.inputSchema.properties, key)) ||
      !validId(args.targetDocumentID) || !validId(args.instanceID) ||
      !counter(args.expectedSession) || !counter(args.expectedRevision)) {
    return failure('invalid_params', 'Supply an instanceID and a document ID, session and revision from the current overview.')
  }
  if (!available) return failure('unsupported_method', 'The current bridge grant does not expose local instance and component reads.')
  const { documentId, session } = operation.target
  if (args.targetDocumentID !== documentId) return failure('document_mismatch', 'The requested document is not granted.')
  if (args.expectedSession !== session) return failure('session_mismatch', 'The requested editor session is not granted.')
  const revision = args.expectedRevision
  const read = async (method, params) => {
    const reply = await operation.callTool(method, { params, documentId, session, expectedRevision: revision }, context)
    context?.signal?.throwIfAborted()
    terminalSignal?.throwIfAborted()
    if (reply?.ok !== true) {
      return { error: failure('overrides_unavailable', 'The fenced native read did not complete; refresh the overview before retrying.') }
    }
    if (reply.documentId !== documentId || reply.session !== session || reply.revision !== revision || !isRecord(reply.result)) {
      return { error: invalidSnapshot() }
    }
    return { value: reply.result }
  }
  const instance = await read('design_node_get', { id: args.instanceID })
  if (instance.error) return instance.error
  const node = instance.value.node
  if (!isRecord(node) || node.id !== args.instanceID) return invalidSnapshot()
  if (!isRecord(node.instance) || node.instanceOrigin != null) {
    return failure('not_supported_instance', 'Choose a directly attached component instance, not a source, ordinary layer or inherited nested instance.')
  }
  const { componentId, overrides } = node.instance
  if (!validId(componentId) || !isRecord(overrides)) return invalidSnapshot()
  const component = await read('design_component_get', { componentId })
  if (component.error) return component.error
  const source = component.value
  if (source.id !== componentId || !isRecord(source.component) || !Array.isArray(source.children) || !isRecord(source.template)) {
    return invalidSnapshot()
  }
  if (source.children.length > maxChildren) return overLimit()
  const blocked = source.component.disabledOverrides ?? []
  if (!Array.isArray(blocked) || !blocked.every(validId)) return invalidSnapshot()
  const rows = []
  const seen = new Set()
  for (const id of source.children) {
    if (!validId(id) || seen.has(id)) return invalidSnapshot()
    seen.add(id)
    const child = await read('design_node_get', { id })
    if (child.error) return child.error
    const field = child.value.node
    if (!isRecord(field) || field.id !== id || child.value.parentId !== componentId || typeof field.kind !== 'string') return invalidSnapshot()
    if (field.kind !== 'text' || field.instance != null) continue
    const templateKey = field.componentKey ?? id
    if (!validId(templateKey) || !Object.hasOwn(source.template, templateKey) || source.template[templateKey] !== id ||
        typeof field.name !== 'string' || typeof field.text !== 'string') return invalidSnapshot()
    const saved = Object.hasOwn(overrides, templateKey) ? overrides[templateKey] : {}
    if (!isRecord(saved)) return invalidSnapshot()
    const hasStoredText = Object.hasOwn(saved, 'text')
    if (hasStoredText && typeof saved.text !== 'string') return invalidSnapshot()
    rows.push({ sourceLayerID: id, templateKey, name: field.name, sourceText: field.text,
      editableInSource: !blocked.includes(templateKey),
      storedText: hasStoredText ? saved.text : null })
    if (Buffer.byteLength(JSON.stringify(rows)) > maxOutputBytes) return overLimit()
  }
  const result = { format: 'futureox.sketch-local.symbol-overrides.v1', compatibility: 'partial-local', scope,
    instanceID: args.instanceID, sourceComponentID: componentId, rows }
  if (Buffer.byteLength(JSON.stringify(result)) > maxOutputBytes) return overLimit()
  return { ok: true, method: name, documentId, session, revision, result }
}
