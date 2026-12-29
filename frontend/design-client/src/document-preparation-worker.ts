import { receiveDocumentText } from './document-text-transfer'
import { assertDocumentJson, pinDocumentCapacity } from './document-capacity'
import { postPrepared } from './prepared-node-transfer'
import { consumeDocumentJsonSyntaxFailure } from './document-admission'
import { ensureKernelLayoutEngine, prepareDocumentJsonForEditing } from './kernel/picking'
import { offerKernelModuleShare } from './kernel/module'
import { KERNEL_MODULE_SHARE_COMMAND } from './kernel/module-sharing'
import { documentPreparationBuild, documentPreparationRuntime, sameDocumentPreparationBuild, sameDocumentPreparationRuntime, type DocumentPreparationRuntime } from './document-preparation-identity'
import type { DocumentPreparationRequest, DocumentPreparationReply } from './document-preparation-worker-client'

// This worker has exactly one request and no editor, history or rendering lane.
// Its parent terminates it on completion, cancellation, error or disposal.
let accepted = false
self.onmessage = async event => {
  // The host's committed module may arrive before the single job. An unproven
  // module is ignored; document preparation then compiles its own bytes.
  if (event.data?.command === KERNEL_MODULE_SHARE_COMMAND) { offerKernelModuleShare(event.data); return }
  if (accepted) return
  accepted = true
  const request = event.data as DocumentPreparationRequest
  const identity = request?.identity
  const envelope = { protocol: 1 as const, id: request?.id, identity }
  const attempt = {}
  let rawSizeFailure = false
  let runtime: DocumentPreparationRuntime | undefined
  try {
    if (request?.protocol !== 1 || typeof request.id !== 'string' || typeof request.source !== 'string' ||
        !identity || typeof identity.documentId !== 'string' ||
        !Number.isSafeInteger(identity.version) || !Number.isSafeInteger(identity.generation) ||
        (identity.session !== null && !Number.isSafeInteger(identity.session)))
      throw new Error('文档准备请求无效')
    if (!sameDocumentPreparationBuild(documentPreparationBuild(), request.runtime?.build))
      throw new Error('文档准备构建身份不匹配')
    // Policy is pinned before either module or layout initialization. No source
    // document field, custom codec or render request can choose this capacity.
    pinDocumentCapacity(request.memoryBytes, 'trusted-document-preparation-bootstrap')
    let source = request.source
    request.source = ''
    if (request.sourceStream !== undefined) {
      if (source || !(request.sourceStream?.port instanceof MessagePort)) throw new Error('文档准备请求无效')
      const { port, length } = request.sourceStream
      try {
        source = await new Promise<string>((resolve, reject) =>
          receiveDocumentText(port, { length }, ([text]) => resolve(text), (error, overBudget) => {
            rawSizeFailure = overBudget === true
            reject(error)
          }))
      } finally { port.close() }
    }
    try { assertDocumentJson(source) } catch (error) { rawSizeFailure = true; throw error }
    await ensureKernelLayoutEngine()
    runtime = documentPreparationRuntime()
    if (!sameDocumentPreparationRuntime(runtime, request.runtime))
      throw new Error('文档准备内核资源身份不匹配')
    let validatedJson: string | undefined
    const document = prepareDocumentJsonForEditing(source, json => { validatedJson = json }, attempt)
    source = ''
    if (validatedJson === undefined) throw new Error('文档准备缺少校验证书')
    postPrepared({ ...envelope, runtime, document, validatedJson } satisfies DocumentPreparationReply, value => value)
  } catch (error) {
    self.postMessage({ ...envelope, runtime, error: (error instanceof Error ? error.message : String(error)).slice(0, 4096),
      errorName: error instanceof Error ? error.name : 'Error',
      sourceFailure: rawSizeFailure || consumeDocumentJsonSyntaxFailure(error, attempt) } satisfies DocumentPreparationReply)
  }
}
