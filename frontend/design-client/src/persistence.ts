import { assertImportInputBytes } from './import-input-policy'
import { ImportStage, type ImportDiagnostic } from './import-diagnostics'
import { assertDocumentBytes } from './document-capacity'
import { forma_encode_json } from './generated/design-kernel/design_kernel'
import { exportFdInWorker, importFileInWorker } from './import-file-worker'
import type { StructuredImportFormat } from './import-design-bytes'
import { serializeDocumentJson } from './document-compact-json'
import type { DesignDocument } from './model'
import type { Editor } from './engine'
import { filename } from './export-names'
import { interfacePreference } from './interface-preference'
import { exportReviewsToCsv, loadReviewEditedMap } from './review-export'
import { sketchLayerPreference } from './sketch-layer-preference'
export { localSave } from './local-store'
export const download = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
/** Browser download names cannot contain path/OS-reserved characters and a
 * document already ending in `.fd` must not become `.fd.fd`. */
export function documentDownloadName(name: string) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '')
  const base = safe || 'design'
  return /\.fd$/i.test(base) ? base : `${base}.fd`
}
export function exportDocument(doc: DesignDocument) {
  download(documentDownloadName(doc.name), new Blob([new Uint8Array(forma_encode_json(serializeDocumentJson(doc))).buffer], { type: 'application/vnd.futureox-desgin' }))
}
export async function exportDocumentAsync(doc: DesignDocument, signal?: AbortSignal) {
  const bytes = typeof Worker === 'function'
    ? await exportFdInWorker(doc, signal)
    : new Uint8Array(forma_encode_json(serializeDocumentJson(doc)))
  download(documentDownloadName(doc.name), new Blob([bytes.buffer as ArrayBuffer], { type: 'application/vnd.futureox-desgin' }))
}
export async function readDocument(file: File) {
  return (await readDesignFile(file)).document
}
export async function readDesignFile(file:File, signal?:AbortSignal, diagnostic?:ImportDiagnostic):Promise<import('./import-svg').ImportedDesign> {
  diagnostic?.stage(ImportStage.admission)
  signal?.throwIfAborted()
  assertImportInputBytes(file.size)
  const nativeFile = /\.(fd|json)$/i.test(file.name)
  if (nativeFile) assertDocumentBytes(file.size)
  if (/\.pdf$/i.test(file.name) && !sketchLayerPreference.getSnapshot().importPdfAsVector) {
    const bytes = new Uint8Array(await (diagnostic ? diagnostic.wait(ImportStage.read, () => file.arrayBuffer()) : file.arrayBuffer()))
    signal?.throwIfAborted()
    const { rasterizedPdfDocument } = await import('./pdf-import-preference')
    diagnostic?.stage(ImportStage.validate)
    return rasterizedPdfDocument(bytes, file.name.replace(/\.pdf$/i, ''))
  }
  if (/\.ai$/i.test(file.name)) {
    const bytes = new Uint8Array(await (diagnostic ? diagnostic.wait(ImportStage.read, () => file.arrayBuffer()) : file.arrayBuffer()))
    diagnostic?.stage(ImportStage.decode)
    if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-')
      throw new Error('仅支持 PDF 兼容的 Illustrator（.ai）文件')
    const { importDesignBytes } = await import('./import-design-bytes')
    const result = await importDesignBytes(bytes, 'pdf', file.name.replace(/\.[^.]+$/, ''), 'application/pdf', signal)
    diagnostic?.stage(ImportStage.validate)
    return result
  }
  if (/\.(fig|jam|deck|sketch|pdf)$/i.test(file.name)) {
    const format = /\.sketch$/i.test(file.name) ? 'sketch' : /\.pdf$/i.test(file.name) ? 'pdf' : 'fig'
    return importFileInWorker(file, file.name.replace(/\.(fig|jam|deck|sketch|pdf)$/i, ''), format, signal, diagnostic)
  }
  if (!/\.(fd|json|svg|svgz)$/i.test(file.name)) throw new Error('请选择 .fd、Sketch、JSON、SVG、FIG 或 PDF 文件')
  const bytes=new Uint8Array(await (diagnostic ? diagnostic.wait(ImportStage.read, () => file.arrayBuffer()) : file.arrayBuffer()))
  diagnostic?.stage(ImportStage.decode)
  const format = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase() as StructuredImportFormat
  const { importDesignBytes } = await import('./import-design-bytes')
  const result = await importDesignBytes(bytes, format, file.name.replace(/\.[^.]+$/, ''), file.type, signal)
  diagnostic?.stage(ImportStage.validate)
  return result
}
export { imageData } from './image-import'

/** File > Export > Comments to CSV. Exports every review thread of the live
 * document allowed by the active layout mode, independent of the Reviews
 * panel's current page/filter view. */
export function exportDocumentCommentsCsv(editor: Editor): void {
  const doc = editor.state.doc
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const reviews = (doc.reviews ?? []).filter(review => !sketch || review.kind === 'comment')
  if (!reviews.length) {
    editor.notify('没有可导出的评论', { key: 'noCommentsToExport' })
    return
  }
  const csv = exportReviewsToCsv(doc, reviews, loadReviewEditedMap())
  download(`${filename(doc.name)}-comments.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }))
}
