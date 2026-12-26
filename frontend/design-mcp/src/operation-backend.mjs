import { isRecord } from './framing.mjs'
import {
  isUnsupportedBranchingMergeTool,
  unsupportedBranchingMergeFailure,
} from './collaboration-scope.mjs'

/** Closed, frozen adapter limits shared across capability registration and
 * optional local instrumentation. */
export const OPERATION_BACKEND_LIMITS = Object.freeze({
  maxMethods: 512,
  maxAuditEntries: 512,
  maxIdentifierLength: 128,
})

const requiresFence = method => method.mutates || method.name === 'clipboard.export' || method.name === 'document.exportFiles'

const GUARDS = {
  documentId: { type: 'string', minLength: 1, description: 'Document ID returned by the preceding read operation.' },
  session: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Editor session generation returned by the preceding read operation.' },
  expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Document revision returned by the preceding read operation.' },
}

/** Decide only whether {} satisfies the current trusted input-schema subset.
 * Unknown assertions fail closed: requiring params is safer than silently
 * claiming an unknown schema accepts omitted arguments. Not a general validator. */
const EMPTY_OBJECT_KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties',
  'minProperties', 'maxProperties', 'enum', 'anyOf', 'description', 'title', '$comment', 'default', 'examples'])
function schemaAcceptsEmptyObject(spec, depth = 0) {
  if (depth > 32 || !isRecord(spec) || Object.keys(spec).some(key => !EMPTY_OBJECT_KEYWORDS.has(key))) return false
  if (spec.properties !== undefined && !isRecord(spec.properties)) return false
  if (spec.additionalProperties !== undefined && typeof spec.additionalProperties !== 'boolean' && !isRecord(spec.additionalProperties)) return false
  if (spec.type !== undefined && spec.type !== 'object') return false
  if (spec.required !== undefined && (!Array.isArray(spec.required) || spec.required.length !== 0)) return false
  if (spec.minProperties !== undefined && (!Number.isSafeInteger(spec.minProperties) || spec.minProperties !== 0)) return false
  if (spec.maxProperties !== undefined && (!Number.isSafeInteger(spec.maxProperties) || spec.maxProperties < 0)) return false
  if (spec.enum !== undefined && (!Array.isArray(spec.enum) || !spec.enum.some(value => isRecord(value) && Object.keys(value).length === 0))) return false
  if (spec.anyOf !== undefined && (!Array.isArray(spec.anyOf) || !spec.anyOf.some(branch => schemaAcceptsEmptyObject(branch, depth + 1)))) return false
  return true
}

/** Converts the real shared API capabilities to MCP tools; never implements design operations. */
export class OperationBackend {
  constructor({ capabilities, execute, close, scope = 'write', grants = {}, target }) {
    if (!isRecord(capabilities) || capabilities.version !== 1 || !Array.isArray(capabilities.methods) || capabilities.methods.length > OPERATION_BACKEND_LIMITS.maxMethods || typeof execute !== 'function') {
      throw new TypeError('Invalid shared design operation backend')
    }
    if (scope !== 'write' && scope !== 'read') throw new TypeError('Invalid operation scope')
    if (!isRecord(grants) || Object.keys(grants).some(key => !['workspace', 'settings'].includes(key)) || Object.values(grants).some(value => !['read', 'write'].includes(value))) throw new TypeError('Invalid operation grants')
    this.execute = execute
    this.closeBackend = close
    this.capabilities = capabilities
    this.scope = scope
    if (target !== undefined) {
      if (!isRecord(target) ||
        (target.documentId !== undefined && (typeof target.documentId !== 'string' || !target.documentId)) ||
        (target.session !== undefined && (!Number.isSafeInteger(target.session) || target.session < 0))) {
        throw new TypeError('Invalid operation target')
      }
      this.target = Object.freeze({
        ...(target.documentId !== undefined ? { documentId: target.documentId } : {}),
        ...(target.session !== undefined ? { session: target.session } : {}),
      })
    } else {
      this.target = undefined
    }
    this.methods = new Map()
    this.acceptsEmpty = new Set()
    this.tools = []
    for (let i = 0; i < capabilities.methods.length; i++) {
      if (!Object.hasOwn(capabilities.methods, i)) throw new TypeError('Invalid shared design method descriptor')
      const method = capabilities.methods[i]
      if (!isRecord(method) || typeof method.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,110}$/.test(method.name) ||
        typeof method.description !== 'string' || typeof method.mutates !== 'boolean' || !isRecord(method.inputSchema) || method.inputSchema.type !== 'object') {
        throw new TypeError('Invalid shared design method descriptor')
      }
      if (method.grant !== undefined && !['workspace', 'settings'].includes(method.grant)) throw new TypeError('Invalid operation grant domain')
      const effectiveScope = method.grant ? grants[method.grant] : scope
      if (!['read', 'write'].includes(effectiveScope) || (effectiveScope === 'read' && method.mutates)) continue
      const name = `design_${method.name.replaceAll('.', '_').replaceAll('-', '_')}`
      if (this.methods.has(name)) throw new TypeError('Design method names collide after MCP normalization')
      this.methods.set(name, method)
      const acceptsEmpty = schemaAcceptsEmptyObject(method.inputSchema)
      if (acceptsEmpty) this.acceptsEmpty.add(name)
      this.tools.push({
        name,
        description: `${method.description}${requiresFence(method) ? ' Requires current documentId, session and expectedRevision. Read state first.' : ''}${method.mutates ? ' Cancellation cannot undo a committed operation.' : ''}`,
        inputSchema: {
          type: 'object',
          properties: { params: method.inputSchema, ...GUARDS },
          required: [...(requiresFence(method) ? ['documentId', 'session', 'expectedRevision'] : []),
            ...(acceptsEmpty ? [] : ['params'])],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: !method.mutates, destructiveHint: method.mutates, idempotentHint: !method.mutates, openWorldHint: false },
      })
    }
  }

  /** Capabilities are immutable for this backend's lifetime; callers may cache the catalog. */
  get toolCatalogStatic() { return true }

  listTools() { return this.tools.slice() }

  async callTool(name, args, context = {}) {
    const method = this.methods.get(name)
    if (!method) {
      if (isUnsupportedBranchingMergeTool(name)) {
        const failure = unsupportedBranchingMergeFailure(name)
        throw Object.assign(new Error(failure.error.message), {
          code: failure.error.code,
          feature: failure.error.feature,
          details: failure.error,
        })
      }
      throw Object.assign(new Error('Unknown design tool'), { code: 'unsupported_method' })
    }
    const invalid = message => ({ ok: false, method: method.name, error: { code: 'invalid_params', message } })
    if (!isRecord(context)) return invalid('Operation context must be an object')
    if (!isRecord(args) || Object.keys(args).some(key => !['params', 'documentId', 'session', 'expectedRevision'].includes(key))) return invalid('Use params and optional documentId/session/expectedRevision guards only')
    if (args.params === undefined && !this.acceptsEmpty.has(name)) return invalid('This tool requires params')
    if (args.params !== undefined && !isRecord(args.params)) return invalid('params must be an object')
    if (args.documentId !== undefined && (typeof args.documentId !== 'string' || !args.documentId)) return invalid('documentId must be a nonempty string')
    for (const key of ['session', 'expectedRevision']) {
      if (args[key] !== undefined && (!Number.isSafeInteger(args[key]) || args[key] < 0)) return invalid(`${key} must be a nonnegative safe integer`)
    }
    if (requiresFence(method) && ['documentId', 'session', 'expectedRevision'].some(key => args[key] === undefined)) {
      return invalid('This tool requires documentId, session and expectedRevision from a current read')
    }
    if (this.target) {
      if (args.documentId !== undefined && this.target.documentId !== undefined && args.documentId !== this.target.documentId) {
        return { ok: false, method: method.name, error: { code: 'target_mismatch', message: 'documentId does not match the pinned session target' } }
      }
      if (args.session !== undefined && this.target.session !== undefined && args.session !== this.target.session) {
        return { ok: false, method: method.name, error: { code: 'target_mismatch', message: 'session does not match the pinned session target' } }
      }
    }
    if (context.signal?.aborted) throw context.signal.reason
    const pending = this.execute({
      ...(context.requestId === undefined ? {} : { id: context.requestId }),
      method: method.name,
      params: args.params ?? {},
      ...Object.fromEntries(['documentId', 'session', 'expectedRevision'].filter(key => args[key] !== undefined).map(key => [key, args[key]])),
      ...(this.target ? {
        ...(this.target.documentId !== undefined ? { documentId: this.target.documentId } : {}),
        ...(this.target.session !== undefined ? { session: this.target.session } : {}),
      } : {}),
    }, context)
    if (method.name !== 'document.exportFiles') return pending
    const response = await pending
    if (response?.ok === true) {
      const files = response.result?.files, requested = args.params?.formats
      if (response.method !== method.name || response.documentId !== args.documentId ||
          response.session !== args.session || response.revision !== args.expectedRevision ||
          !Array.isArray(files) || !Array.isArray(requested) || files.length !== requested.length ||
          !requested.every((format, index) => files[index]?.format === format)) {
        return { ok: false, method: method.name, error: { code: 'artifact_unavailable', message: 'The file set does not match the requested snapshot and formats. No files were published.' } }
      }
    }
    return response
  }

  close() { return this.closeBackend?.() }
}
