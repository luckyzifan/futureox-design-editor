import { initializeKernelModule, validateKernelDocument } from './kernel/module'
import { admissibleSharedKernelModule } from './kernel/module-sharing'
import { pinDocumentCapacity } from './document-capacity'

// A single private request, with the packaged runtime and the exact parent
// budget. No document, exception text or node identifiers in the reply.
self.onmessage = async ({data}) => {
  self.onmessage = null
  try {
    const share = admissibleSharedKernelModule(data?.share)
    if (!share || typeof data?.json !== 'string') { self.postMessage(false); return }
    pinDocumentCapacity(data.memoryBytes, 'trusted-worker-bootstrap')
    await initializeKernelModule(undefined, undefined, share)
    validateKernelDocument(data.json)
    self.postMessage(true)
  } catch { self.postMessage(false) }
}
