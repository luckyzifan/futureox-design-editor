import { assertDocumentJson, assertDocumentSerializationBudget, documentStringLengthLimitError, isSerializationStringLengthError } from './document-capacity'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { validateDocument, type DesignDocument } from './model'
import { documentStage, DocumentStage } from './document-lifecycle-diagnostics'
import { initializeKernelModule, validateKernelDocument } from './kernel/module'

const admittedJsonByDocument = new WeakMap<DesignDocument, string>()
export function admittedDocumentJson(document: DesignDocument): string | undefined {
  return admittedJsonByDocument.get(document)
}

function serializeAdmittedWire(value: unknown): string {
  try {
    return serializeDocumentJson(value, projected => { assertDocumentSerializationBudget(projected) })
  } catch (error) {
    if (isSerializationStringLengthError(error)) throw documentStringLengthLimitError()
    throw error
  }
}

function snapshotWire(value: unknown) {
  validateDocument(value)
  const json = serializeAdmittedWire(value)
  assertDocumentJson(json)
  return json
}
function captureDocument(value: unknown) {
  const json = snapshotWire(value)
  // Use the exact serialized snapshot validated by Rust, never a caller-owned
  // object which can change while module initialization or storage is awaited.
  const document = validateDocument(parseDocumentJson(json))
  admittedJsonByDocument.set(document, json)
  return { json, document }
}

/** Overlap native source admission with hydration and editor validation of
 * the very same bytes. Layout cannot start until both have succeeded. */
export async function admitImportedFig(value: unknown): Promise<DesignDocument> {
  const json = snapshotWire(value)
  const { checkFigWire } = await import('./fig-admission')
  const ticket = checkFigWire(json)
  try {
    const document = validateDocument(parseDocumentJson(json))
    if (!ticket || !await ticket.ready) validateKernelDocument(json)
    admittedJsonByDocument.set(document, json)
    return document
  } finally { ticket?.close() }
}

export async function admitDocument(value: unknown): Promise<DesignDocument> {
  const snapshot = captureDocument(value)
  await initializeKernelModule()
  validateKernelDocument(snapshot.json)
  return snapshot.document
}

/** Admit a document and return the exact validated JSON string so callers
 * (e.g. autosave) can encode without re-running JSON.stringify on the main thread. */
export async function admitDocumentWithJson(value: unknown): Promise<{ document: DesignDocument; json: string }> {
  const snapshot = captureDocument(value)
  await initializeKernelModule()
  validateKernelDocument(snapshot.json)
  return snapshot
}

/** Editing adoption remains synchronous and fails explicitly before module readiness. */
export function admitDocumentSync(value: unknown): DesignDocument {
  const snapshot = captureDocument(value)
  validateKernelDocument(snapshot.json)
  return snapshot.document
}

/** Prove from JSON source tokens that parse cannot yield -0 or non-finite
 * numbers. Any uncertain token keeps the complete graph check below. */
function sourceRoundtripStable(source: string): boolean {
  const length = source.length
  for (let index = 0; index < length;) {
    const code = source.charCodeAt(index)
    if (code === 34) { // string
      index++
      while (index < length) {
        const next = source.charCodeAt(index++)
        if (next === 92) index++
        else if (next === 34) break
      }
      continue
    }
    if (code !== 45 && (code < 48 || code > 57)) { index++; continue }
    const start = index
    if (code === 45) {
      index++
      if (index >= length || source.charCodeAt(index) < 48 || source.charCodeAt(index) > 57) return false
    }
    let integerDigits = 0
    while (index < length) {
      const digit = source.charCodeAt(index)
      if (digit < 48 || digit > 57) break
      integerDigits++
      index++
    }
    let decimalDigits = 0, leadingZeros = 0, firstSignificant = -1
    if (source.charCodeAt(index) === 46) {
      index++
      while (index < length) {
        const digit = source.charCodeAt(index)
        if (digit < 48 || digit > 57) break
        decimalDigits++
        if (firstSignificant < 0) {
          if (digit === 48) leadingZeros++
          else firstSignificant = decimalDigits
        }
        index++
      }
    }
    const exponent = source.charCodeAt(index) === 101 || source.charCodeAt(index) === 69
    if (exponent) return false
    const negative = source.charCodeAt(start) === 45
    if (integerDigits >= 309) return false
    if (negative) {
      if (integerDigits === 1 && source.charCodeAt(start + 1) === 48) {
        if (firstSignificant < 0 || leadingZeros >= 323) return false
      }
    }
  }
  return true
}

/** Only JSON.parse-created private graphs qualify. Check every JSON value,
 * including unknown schema fields: stringify normalizes -0 and overflowed
 * numbers, and the old snapshot path must remain authoritative in those cases. */
function isJsonRoundtripStable(value: unknown): boolean {
  const pending: unknown[] = [value]
  while (pending.length) {
    const current = pending.pop()
    if (typeof current === 'number') {
      if (!Number.isFinite(current) || Object.is(current, -0)) return false
    } else if (current !== null && typeof current === 'object') {
      if (Array.isArray(current)) {
        for (let i = 0; i < current.length; i++) {
          const child = current[i]
          if (typeof child === 'number') {
            if (!Number.isFinite(child) || Object.is(child, -0)) return false
          } else if (child !== null && typeof child === 'object') pending.push(child)
        }
        continue
      }
      for (const key in current) if (Object.hasOwn(current, key)) {
        const child = (current as Record<string, unknown>)[key]
        if (typeof child === 'number') {
          if (!Number.isFinite(child) || Object.is(child, -0)) return false
        } else if (child !== null && typeof child === 'object') pending.push(child)
      }
    }
  }
  return true
}

// The caller owns a fresh, private attempt token. A historical parse error
// rethrown by a later host hook cannot authorize another attempt's transport.
const jsonSyntaxFailures = new WeakMap<object, object>()
export function consumeDocumentJsonSyntaxFailure(error: unknown, attempt: object): boolean {
  if (!error || typeof error !== 'object' || jsonSyntaxFailures.get(error) !== attempt) return false
  jsonSyntaxFailures.delete(error)
  return true
}

/** A primitive source string is the ownership boundary, never a caller-owned
 * object or a claimed certificate. Validation remains synchronous and complete.
 * Avoid only the redundant snapshot clone for a private JSON-stable graph. */
export function admitDocumentJsonSync(source: string, syntaxFailureAttempt?: object): DesignDocument {
  if (typeof source !== 'string') throw new TypeError('设计文档 JSON 必须为字符串')
  assertDocumentJson(source)
  const parsed: unknown = documentStage(DocumentStage.decode, () => {
    try { return parseDocumentJson(source) }
    catch (error) {
      if (syntaxFailureAttempt && error instanceof SyntaxError) jsonSyntaxFailures.set(error, syntaxFailureAttempt)
      throw error
    }
  })
  return documentStage(DocumentStage.admission, () => {
    // Check before validation/stringify: a host hook could remove itself while
    // running. Preserve the original capture path for altered JSON prototypes.
    if ('toJSON' in Object.prototype || 'toJSON' in Array.prototype ||
        Object.getPrototypeOf(Array.prototype) !== Object.prototype) return admitDocumentSync(parsed)
    const document = validateDocument(parsed)
    const json = serializeAdmittedWire(parsed)
    assertDocumentJson(json)
    const snapshot = sourceRoundtripStable(source) || isJsonRoundtripStable(parsed)
      ? document : validateDocument(parseDocumentJson(json))
    admittedJsonByDocument.set(snapshot, json)
    validateKernelDocument(json)
    return snapshot
  })
}
