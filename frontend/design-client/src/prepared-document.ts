import { activateDocumentFonts, prepareDocumentForEditing, prepareDocumentJsonForEditing, warmPreparedComponents } from './kernel/picking'
import { isDocumentUuid, type DesignDocument } from './model'
import { paperPageProjection, projectPreparedPageBackgrounds } from './paper-page-projection'
import { requestDocumentPreparation, type DocumentPreparationIdentity } from './document-preparation-worker-client'
import { documentPreparationRuntime, sameDocumentPreparationRuntime, type DocumentPreparationRuntime } from './document-preparation-identity'
import {freezeOwnedDocument,freezeTrustedJsonDocumentInTasks,immutableDocument,indexPreparedRows} from './immutable-document'
import { importPreparedDesignInWorker, type PreparedImportFormat } from './import-file-worker'
import { ImportStage, type ImportDiagnostic } from './import-diagnostics'
import { deferFigConversion } from './fig-conversion-cache'
import { replaceRootDocumentId } from './replace-root-document-id'

type Owner = { document?: DesignDocument; validatedJson?: string; freshlyPrepared: boolean; adopted?: boolean }
const owned = new WeakMap<object, Owner>()
const currentEncodings = new WeakMap<DesignDocument, { json: string; current: () => boolean }>()
const validPublications=new WeakSet<DesignDocument>()
const importedPublications = new WeakSet<DesignDocument>()
export function validatedPreparedPublication(document:DesignDocument){return validPublications.has(document)&&immutableDocument(document)}
export type PreparedDocument = Readonly<{ id: string; snapshot(): DesignDocument }>

export function isPreparedDocument(value: DesignDocument | PreparedDocument): value is PreparedDocument {
  return owned.has(value)
}

/** One-use ownership transfer across save/adoption. The admitted document is
 * never exposed before adoption; callers can only obtain independent copies.
 * A JSON property or structural TypeScript cast cannot manufacture this proof. */
export function prepareDocument(value: unknown): PreparedDocument {
  let validatedJson: string | undefined
  const document = prepareDocumentForEditing(value, json => { validatedJson = json })
  return ownDocument(document, validatedJson, true)
}

/** The source string, not a decoded caller object, is the private owner boundary. */
export function prepareDocumentJson(source: string, syntaxFailureAttempt?: object): PreparedDocument {
  let validatedJson: string | undefined
  const document = prepareDocumentJsonForEditing(source, json => { validatedJson = json }, syntaxFailureAttempt)
  return ownDocument(document, validatedJson, true)
}

/** Only this controlled worker request can reach the private ownership mint.
 * Recheck the exact source request's owner after the await and before minting;
 * cancellation/staleness never activates main-thread fonts or editing history. */
export async function prepareDocumentJsonInWorker(source: string, identity: DocumentPreparationIdentity,
  signal: AbortSignal, isCurrent: () => boolean, sourceAccepted?: () => void): Promise<PreparedDocument> {
  if (signal.aborted || !isCurrent()) throw new DOMException('文档准备已过期', 'AbortError')
  const runtime = documentPreparationRuntime()
  const pending = requestDocumentPreparation(source, identity, signal, sourceAccepted)
  source = '' // The suspended async frame must not retain the input through row transfer.
  const result = await pending
  if (signal.aborted || !isCurrent() || !sameDocumentPreparationRuntime(runtime, documentPreparationRuntime()))
    throw new DOMException('文档准备已过期', 'AbortError')
  // Mutable main document-font/geometry epochs are deliberately not reused as
  // preparation identity. The worker installs this source's own font map, and
  // takePreparedDocument restores it atomically before main-thread adoption.
  await freezeTrustedJsonDocumentInTasks(result.document,()=>!signal.aborted&&isCurrent()&&sameDocumentPreparationRuntime(runtime,documentPreparationRuntime()))
  return ownDocument(result.document, result.validatedJson, true)
}

export function importPreparationRuntime() {
  if (typeof Worker === 'undefined' || 'toJSON' in Object.prototype || 'toJSON' in Array.prototype ||
      Object.getPrototypeOf(Array.prototype) !== Object.prototype) return
  return documentPreparationRuntime()
}

/** Adopt only the result of the owned, resource-matched import worker. */
export async function prepareDesignInWorker(file: File, format: PreparedImportFormat, runtime: DocumentPreparationRuntime,
  signal: AbortSignal, isCurrent: () => boolean, diagnostic?: ImportDiagnostic,
  stageCanvas?: (wire: string, pageId: string) => void) {
  const current = () => !signal.aborted && isCurrent() && sameDocumentPreparationRuntime(runtime, importPreparationRuntime())
  if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
  const result = await importPreparedDesignInWorker(file, format, runtime, signal, diagnostic,
    stageCanvas && ((wire, pageId) => { if (current()) stageCanvas(wire, pageId) }))
  if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
  await freezeTrustedJsonDocumentInTasks(result.document, current)
  if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
  if (result.figCacheHit !== undefined) {
    diagnostic?.stage(ImportStage.conversionCache)
    diagnostic?.result(result.figCacheHit ? 1 : 0, 1)
  }
  const key = result.figCacheKey
  const saveConversion = key && !result.figCacheHit ? deferFigConversion(key, {
    json: result.validatedJson, warnings: result.warnings, droppedOccurrences: result.droppedOccurrences,
  }) : undefined
  importedPublications.add(result.document)
  return { prepared: ownDocument(result.document, result.validatedJson), warnings: result.warnings,
    ...(result.droppedOccurrences !== undefined ? { droppedOccurrences: result.droppedOccurrences } : {}), saveConversion }
}

/** Normalize every adoption path through the private ownership boundary.
 * An existing live token is already admitted; do not prepare it a second time. */
export function ensurePreparedDocument(value: unknown): PreparedDocument {
  if (value && typeof value === 'object') {
    const record = owned.get(value)
    if (record) {
      if (!record.document) throw Error('已准备的文档已被接收')
      return value as PreparedDocument
    }
  }
  return prepareDocument(value)
}

/** Owner proof is independent of optional encoded bytes (for example ID forks).
 * Capture before adoption, then also fence version/session changes at the call site. */
export function preparedDocumentAdoptionOwner(value: unknown) {
  if (!value || typeof value !== 'object') return
  const record = owned.get(value)
  if (!record?.document) return
  const document = record.document
  return (candidate: DesignDocument) => record.adopted === true && candidate === document
}

/** Borrow an admitted document for a separately fenced revision cache. Each
 * adoption still receives its own one-use token and binds a fresh session. */
export function retainPreparedDocument(value: PreparedDocument | DesignDocument) {
  const record = owned.get(value)
  const document = record?.document, json = record?.validatedJson
  if (!document || json === undefined || !validatedPreparedPublication(document)) return
  return { document, bytes: json.length * 2, validatedJson: json as string | undefined, restore: () => ownDocument(document, json) }
}

/** Retain an already-adopted immutable document (for example after incremental
 * delta commit or full workspace commit) so switching back to that tab via
 * `workspace.openCurrent` reuses the exact immutable object identity without
 * re-reading SQLite BLOBs or re-parsing JSON. */
export function retainImmutableDocument(document: DesignDocument, validatedJson?: string, estimatedBytes?: number) {
  if (!immutableDocument(document)) return
  const bytes = validatedJson !== undefined ? validatedJson.length * 2 : estimatedBytes
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes <= 0) return
  return { document, bytes, validatedJson, restore: () => ownDocument(document, validatedJson) }
}

function ownDocument(document: DesignDocument, validatedJson?: string, freshlyPrepared = false): PreparedDocument {
  if (freezeOwnedDocument(document)) {
    validPublications.add(document)
    indexPreparedRows(document)
  }
  const record: Owner = { document, validatedJson, freshlyPrepared }
  const token = Object.freeze({ id: document.id, snapshot() {
    if (!record.document) throw Error('已准备的文档已被接收')
    return structuredClone(record.document)
  } })
  owned.set(token, record)
  return token
}

export function takePreparedDocument(value: unknown): DesignDocument | undefined {
  if (!value || typeof value !== 'object') return
  const record = owned.get(value)
  if (!record) return
  if (!record.document) throw Error('已准备的文档已被接收')
  const document = record.document
  // Another export/import may have rebound the shared picking engine while
  // durable storage was awaited. Restore this owner's fonts before adoption.
  activateDocumentFonts(document)
  record.adopted = true
  record.document = undefined
  record.validatedJson = undefined
  return document
}

/** Fork only a proven, private admitted snapshot. The only change is a fresh
 * valid document ID; consume the old owner so it cannot later be adopted. */
export function forkPreparedDocument(value: PreparedDocument): PreparedDocument {
  const record = owned.get(value)
  if (!record?.document) throw Error('已准备的文档已被接收')
  return transferDocumentId(record, record.document, crypto.randomUUID())
}

/** Reloading a bound file keeps its working-copy UUID. Only a fresh admission
 * proves both the layout and the bytes. Cached tokens may carry caller-supplied
 * text, so they must go through normal validation before changing identity. */
export function restorePreparedDocumentId(value: PreparedDocument, id: string): PreparedDocument {
  const record = owned.get(value)
  if (!record?.document) throw Error('已准备的文档已被接收')
  if (typeof id !== 'string' || !isDocumentUuid(id)) throw Error('文档标识或名称无效')
  if (id === record.document.id) return value
  if (record.freshlyPrepared && validatedPreparedPublication(record.document) && record.validatedJson !== undefined)
    return transferDocumentId(record, record.document, id)
  const prepared = prepareDocument({ ...value.snapshot(), id })
  record.document = undefined
  record.validatedJson = undefined
  return prepared
}

function transferDocumentId(record: Owner, source: DesignDocument, id: string) {
  // UUIDs have the same encoded length. Neither the layout nor any nested ID
  // changes. Drop the encoding if the exact top-level token doesn't match.
  const json = record.validatedJson !== undefined
    ? replaceRootDocumentId(record.validatedJson, source.id, id, { canonical: true })
    : undefined
  const next = ownDocument({ ...source, id }, json)
  record.document = undefined
  record.validatedJson = undefined
  return next
}

/** Certificate of exact post-layout JSON.stringify bytes, not a structural flag.
 * The closure does not expose the private owner; it succeeds only after that
 * one-use token was consumed and the editor adopted that exact document.
 * Identity does not prove immutability: consumers must also fence editor
 * version/session and synchronous listeners around the adoption call. */
export function preparedDocumentEncoding(value: unknown) {
  if (!value || typeof value !== 'object') return
  const record = owned.get(value)
  if (!record?.document || record.validatedJson === undefined) return
  const document = record.document, json = record.validatedJson
  const adopted = (candidate: DesignDocument) => record.adopted === true && candidate === document
  return { format: 'json-stringify-v1' as const, json,
    adopted,
    bindCurrent(candidate: DesignDocument, current: () => boolean) {
      // Only this private one-use certificate can supply the bytes. The editor
      // also binds its exact version/session, including reentrant subscribers.
      if (adopted(candidate) && current()) {
        currentEncodings.set(candidate, { json, current })
        if (validatedPreparedPublication(candidate))
          warmPreparedComponents(candidate, () => currentPreparedDocumentJson(candidate), importedPublications.has(candidate))
      }
    } }
}

/** A renderer may reuse exact bytes only while the certifying editor still owns
 * that same version and session. Arbitrary objects and old history snapshots do
 * not gain a serialization cache by structural equality or document ID. */
export function currentPreparedDocumentJson(document: DesignDocument): string | undefined {
  const encoding = currentEncodings.get(document)
  if (encoding) {
    if (encoding.current()) return encoding.json
    currentEncodings.delete(document)
  }
  const projection = paperPageProjection(document)
  if (!projection || projection.nodesProjected) return
  const source = currentEncodings.get(projection.source)
  if (!source) return
  if (!source.current()) {
    currentEncodings.delete(projection.source)
    return
  }
  return projectPreparedPageBackgrounds(source.json, projection.source.pages, projection.pages)
}

/** Release retained wire bytes as soon as the editor changes or disposes, even
 * if an old document object remains alive in editing history. */
export function forgetPreparedDocumentEncoding(document: DesignDocument) {
  currentEncodings.delete(document)
}
