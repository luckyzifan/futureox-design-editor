import { resourceLimits } from './resource-budget'
import { crc32 } from './shared/checksums'
import { desktopPet } from './desktop-pet'
import { immutableDocument } from './immutable-document'
import { reclaimIdleExports, subscribeIdleExportReclaim, subscribeMemoryReclaim } from './kernel/memory-reclaim-bus'
import type { DesignDocument } from './model'
import type { OperationStatus } from './operation-status-messages'
import { commitPendingEdits } from './pending-edits.ts'

type ExportEditor = {
  readonly sessionGeneration: number
  readonly propertyPreviewActive?: boolean
  settleOwnedPropertyPreview?(boundary: 'export'): boolean
  readonly state: { doc: DesignDocument; page: string; selection: string[]; version: number; messageSerial?: number }
  subscribe(listener: () => void): () => void
}
type Identity = { session: number; doc: DesignDocument; id: string; page: string; selection: string; version: number }
export type ExportAsset = { url: string; name: string; pngPreview?: 'checking' | 'oversize' | 'unavailable' }
export type ExportOwnershipScope = 'selection' | 'document'
export type ExportRequest = {
  readonly document: DesignDocument
  readonly page: string
  readonly selection: readonly string[]
  readonly signal: AbortSignal
  isCurrent(): boolean
}
type ActiveRequest = ExportRequest & {
  key: string
  scope: ExportOwnershipScope
  captured: Identity
  controller: AbortController
  ownsGeneration(): boolean
}
export type ReusableExportSession = { dispose(): void }
const EXPORT_SESSION_IDLE_MS = 15_000

// CSS sizing does not bound Chromium's decoded surface. Inspect only the
// finished PNG's signature and IHDR, including for trimmed and 16-bit output.
async function pngPreviewStatus(blob: Blob): Promise<ExportAsset['pngPreview']> {
  try {
    const bytes = await blob.slice(0, 33).arrayBuffer()
    const view = new DataView(bytes)
    if (bytes.byteLength !== 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
        view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
        crc32(new Uint8Array(bytes, 12, 17)) !== view.getUint32(29)) return 'unavailable'
    const width = view.getUint32(16), height = view.getUint32(20)
    if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) return 'unavailable'
    if (width * height > resourceLimits().maxPreviewPixels) return 'oversize'
  } catch {
    return 'unavailable'
  }
}

function identity(editor: ExportEditor): Identity {
  return { session: editor.sessionGeneration, doc: editor.state.doc, id: editor.state.doc.id,
    page: editor.state.page, selection: JSON.stringify(editor.state.selection), version: editor.state.version }
}
function same(a: Identity, b: Identity): boolean {
  return a.session === b.session && a.doc === b.doc && a.id === b.id && a.page === b.page
    && a.selection === b.selection && a.version === b.version
}
function sameDocument(a: Identity, b: Identity): boolean {
  return a.session === b.session && a.doc === b.doc && a.id === b.id && a.version === b.version
}

/** Draft commits may advance document revision. Navigation during that commit,
 * including a page/selection ABA, must not silently change the export target. */
export function commitExportEdits(editor: ExportEditor & { notify(message: string, status?: OperationStatus): void }): boolean {
  const before = identity(editor)
  const beforeSerial = editor.state.messageSerial
  let navigated = false
  const check = () => {
    const now = identity(editor)
    if (now.session !== before.session || now.id !== before.id || now.page !== before.page || now.selection !== before.selection) navigated = true
  }
  const unsubscribe = editor.subscribe(check)
  try {
    const settled = editor.settleOwnedPropertyPreview?.('export')
    if (settled === false || !commitPendingEdits(editor)) {
      if (editor.state.messageSerial === beforeSerial)
        editor.notify('无法导出：请先完成或取消当前输入后重试', { key: 'exportBlocked' })
      return false
    }
    check()
    if (navigated) {
      editor.notify('导出已取消：提交输入时编辑会话或目标已切换，请重新导出')
      return false
    }
    return true
  } finally { unsubscribe() }
}

/** One shared menu/Color export owner. Editor notifications retire intervening
 * identity changes even when page/selection later return to the same values. */
export class ExportOwner {
  private urls: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void }
  constructor(urls: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void } = URL) { this.urls = urls }
  private active = false
  private generation = 0
  private current: ActiveRequest | null = null
  private preview: { asset: ExportAsset; ownsGeneration(): boolean } | null = null
  private observed: Identity | null = null
  private unsubscribe: (() => void) | null = null
  private stopMemoryReclaim: (() => void) | null = null
  private cachedSession: {
    identity: Identity
    key: string
    session: ReusableExportSession
    idle?: { timer: ReturnType<typeof setTimeout> }
    inUse: boolean
  } | null = null
  private listeners = new Set<() => void>()
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = (): ExportAsset | null => this.preview?.ownsGeneration() ? this.preview.asset : null
  private emit() { for (const listener of this.listeners) listener() }
  private releaseSession() {
    const previous = this.cachedSession
    this.cachedSession = null
    if (!previous) return
    if (previous.idle) clearTimeout(previous.idle.timer)
    previous.session.dispose()
  }
  private armSessionIdleTimer(entry: NonNullable<ExportOwner['cachedSession']>) {
    if (entry.idle) clearTimeout(entry.idle.timer)
    const timer = setTimeout(() => {
      if (this.cachedSession?.idle === idle) this.releaseSession()
    }, EXPORT_SESSION_IDLE_MS)
    const idle = { timer }
    entry.idle = idle
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
  }
  private observe(editor: ExportEditor) {
    const next = identity(editor)
    if (this.cachedSession && !sameDocument(this.cachedSession.identity, next)) this.releaseSession()
    const changed = this.observed && (
      this.current?.scope === 'document'
        ? !sameDocument(this.observed, next)
        : !same(this.observed, next)
    )
    if (changed) this.close()
    this.observed = next
  }
  activate(editor: ExportEditor) {
    this.unsubscribe?.()
    this.stopMemoryReclaim?.()
    this.active = true
    this.observe(editor)
    this.unsubscribe = editor.subscribe(() => this.observe(editor))
    const stopAll = subscribeMemoryReclaim(() => this.releaseSession())
    const stopIdle = subscribeIdleExportReclaim(editor, () => {
      if (this.cachedSession?.idle) this.releaseSession()
    })
    this.stopMemoryReclaim = () => { stopIdle(); stopAll() }
  }
  dispose() {
    this.active = false
    this.unsubscribe?.(); this.unsubscribe = null
    this.stopMemoryReclaim?.(); this.stopMemoryReclaim = null
    this.releaseSession()
    this.close()
  }
  private releasePreview() {
    const previous = this.preview
    this.preview = null
    if (previous) this.urls.revokeObjectURL(previous.asset.url)
  }
  close() {
    this.generation++
    this.current?.controller.abort()
    this.current = null
    this.releasePreview()
    this.emit()
  }
  cancel(request: ExportRequest) {
    if (this.current === request) this.close()
  }
  begin(editor: ExportEditor, key: string, options?: { scope?: ExportOwnershipScope }): ExportRequest | null {
    this.observe(editor)
    // Even a caller that missed the UI boundary cannot export a live preview.
    if (!this.active || editor.propertyPreviewActive) return null
    if (this.current?.key === key && this.current.isCurrent()) return null
    // Sequential menu PNGs reuse one worker. A different export can start
    // another worker with the entire document, including from a separate
    // panel or clipboard owner. Retire idle work before copying any bytes.
    if (this.cachedSession?.key !== key) reclaimIdleExports(editor)
    // Snapshot before asynchronous import/render. Privately frozen immutable
    // editor documents are already detached from future mutations, so avoid
    // cloning hundreds of MiB on every page export while preserving clone
    // isolation for mutable caller documents.
    const source = editor.state.doc
    const document = immutableDocument(source) ? source : structuredClone(source)
    const captured = identity(editor)
    const scope: ExportOwnershipScope = options?.scope ?? 'selection'
    this.close()
    const generation = this.generation
    const controller = new AbortController()
    const matchesIdentity = (now: Identity) => scope === 'document' ? sameDocument(captured, now) : same(captured, now)
    const ownsGeneration = () => this.active && generation === this.generation && matchesIdentity(identity(editor))
    const request: ActiveRequest = {
      key, scope, captured, controller, document, page: captured.page, selection: [...editor.state.selection], signal: controller.signal,
      ownsGeneration, isCurrent: () => this.current === request && !controller.signal.aborted && ownsGeneration(),
    }
    this.current = request
    return request
  }
  /** Reuse at most one export session across sequential page exports of the
   * exact same immutable document snapshot, while disposing deterministically
   * on document edits/switches, abort, error, memory reclaim, or idle timeout. */
  async runWithSession<TSession extends ReusableExportSession, TResult>(
    request: ExportRequest,
    createSession: (document: DesignDocument, signal?: AbortSignal) => TSession,
    run: (session: TSession) => Promise<TResult>,
  ): Promise<TResult> {
    if (request.signal.aborted) throw new Error('已取消导出')
    const current = this.current === request ? this.current : null
    if (!current || !this.active || !immutableDocument(request.document)) {
      const isolated = createSession(request.document, request.signal)
      try {
        return await run(isolated)
      } finally {
        isolated.dispose()
      }
    }
    const captured = current.captured
    if (this.cachedSession && !sameDocument(this.cachedSession.identity, captured)) {
      this.releaseSession()
    }
    if (this.cachedSession?.inUse) {
      const isolated = createSession(request.document, request.signal)
      try {
        return await run(isolated)
      } finally {
        isolated.dispose()
      }
    }
    let entry = this.cachedSession
    if (!entry) {
      entry = { identity: captured, key: current.key, session: createSession(request.document), inUse: false }
      this.cachedSession = entry
    }
    if (entry.idle) {
      clearTimeout(entry.idle.timer)
      entry.idle = undefined
    }
    entry.inUse = true
    const onAbort = () => {
      if (this.cachedSession === entry) this.releaseSession()
    }
    request.signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await run(entry.session as TSession)
    } catch (error) {
      if (this.cachedSession === entry) this.releaseSession()
      throw error
    } finally {
      request.signal.removeEventListener('abort', onAbort)
      if (this.cachedSession === entry) {
        entry.inUse = false
        if (this.active && !request.signal.aborted && (!this.observed || sameDocument(entry.identity, this.observed))) {
          this.armSessionIdleTimer(entry)
        } else {
          this.releaseSession()
        }
      }
    }
  }
  publish(request: ExportRequest, result: { blob: Blob; name: string }): boolean {
    if (this.current !== request || !request.isCurrent()) return false
    const current = this.current
    const url = this.urls.createObjectURL(result.blob)
    // Object URL creation is synchronous; retain the fence for reentrant hosts.
    if (!request.isCurrent()) { this.urls.revokeObjectURL(url); return false }
    this.releasePreview()
    desktopPet.event('export')
    const asset: ExportAsset = { url, name: result.name }
    const png = result.blob.type === 'image/png' || /\.png$/i.test(result.name)
    if (png) asset.pngPreview = 'checking'
    this.preview = { asset, ownsGeneration: current.ownsGeneration }
    this.current = null
    // A close or page switch can precede the header. Retire only this idle
    // interval, even if a later export has finished on the same worker.
    const idle = this.cachedSession?.idle
    if (png) void pngPreviewStatus(result.blob).then(status => {
      if (status === 'oversize' && idle && this.cachedSession?.idle === idle) this.releaseSession()
      const preview = this.preview
      if (preview?.asset !== asset || !preview.ownsGeneration()) return
      preview.asset = { ...asset, pngPreview: status }
      this.emit()
    })
    this.emit()
    return true
  }
  finish(request: ExportRequest) {
    if (this.current === request) this.current = null
  }
}
