import type { LocalSaveReply, LocalSaveRequest } from './background-local-save'
import { pinDocumentCapacity } from './document-capacity'
import { LocalConflictError, localSave } from './local-store'
import { offerKernelModuleShare } from './kernel/module'
import { KERNEL_MODULE_SHARE_COMMAND } from './kernel/module-sharing'

self.onmessage = async ({ data }: MessageEvent<LocalSaveRequest & { command?: string }>) => {
  // The host offers its committed module before the save request. An unproven
  // module is ignored and localSave keeps its own fetch/compile path.
  if (data?.command === KERNEL_MODULE_SHARE_COMMAND) { offerKernelModuleShare(data); return }
  try {
    pinDocumentCapacity(data.memoryBytes, 'browser-local-save')
    const result = await localSave(data.document, data.revision)
    self.postMessage({ documentId: result.document.id, revision: result.revision, updatedAt: result.updatedAt } satisfies LocalSaveReply)
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error),
      conflict: error instanceof LocalConflictError } satisfies LocalSaveReply)
  }
}
