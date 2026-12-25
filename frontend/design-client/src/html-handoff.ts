import { desktopBridge } from './desktop'
import { saveSingleExport } from './export-delivery'
import { exportDesignCode, type CodeExportOptions } from './automation/export'
import type { DesignDocument } from './model'
import { writeClipboardPlainText } from './clipboard-plain-text'
import {
  APPROXIMATE_HTML_NOTICE_EN,
  APPROXIMATE_HTML_NOTICE_ZH,
  HTML_PREVIEW_FALLBACK_WIDTH,
  HTML_PREVIEW_VIEWPORT_HEIGHT,
  codeExportZip,
  codeExportZipAsync,
  fitHtmlPreview,
  formatHtmlCssSnippet,
  sandboxedCodePreview,
  sanitizeHtmlZipName,
  type DesignCodeResult,
} from './html-handoff-utils'
import { resourceLimits } from './resource-budget'

export {
  APPROXIMATE_HTML_NOTICE_EN,
  APPROXIMATE_HTML_NOTICE_ZH,
  HTML_PREVIEW_FALLBACK_WIDTH,
  HTML_PREVIEW_VIEWPORT_HEIGHT,
  codeExportZip,
  codeExportZipAsync,
  fitHtmlPreview,
  formatHtmlCssSnippet,
  sandboxedCodePreview,
  sanitizeHtmlZipName,
  writeClipboardPlainText,
  type DesignCodeResult,
}

// Interactive code preview (Point and edit) and preview -> native layers
// (Copy as Design Layers) share the HTML handoff entry so callers can keep a
// single approximate-handoff boundary.
export {
  CODE_PREVIEW_CHANNEL,
  CODE_PREVIEW_LIMITS,
  INTERACTIVE_PREVIEW_SANDBOX,
  applyPreviewLayoutEdit,
  applyPreviewPromptEdit,
  applyPreviewStyleEdit,
  applyPreviewTextEdit,
  codePreviewSourceFromDesignCode,
  collectPreviewComponentNames,
  parsePreviewBridgeMessage,
  sandboxedInteractivePreview,
  snapshotFromPreviewSource,
  swapPreviewElementComponent,
  type CodePreviewSource,
  type PreviewElementSelection,
  type PreviewLayerSnapshot,
} from './code-preview-source'
export {
  copyPreviewAsDesignLayers,
  pastePreviewDesignLayers,
  previewSnapshotToDocument,
  previewSourceToDesignDocument,
  type PastePreviewDesignLayersReport,
  type PreviewLayerConversion,
} from './preview-design-layers'

export async function copyDesignHtml(
  doc: DesignDocument,
  options: CodeExportOptions = {},
): Promise<{ snippet: string; result: DesignCodeResult }> {
  const result = exportDesignCode(doc, { maxNodes: resourceLimits().maxHtmlExportNodes, ...options })
  const snippet = formatHtmlCssSnippet(result)
  await writeClipboardPlainText(snippet)
  return { snippet, result }
}

export async function exportDesignHtmlZip(
  doc: DesignDocument,
  filenameBase: string,
  options: CodeExportOptions = {},
): Promise<{
  status: 'ok' | 'cancelled'
  result: DesignCodeResult
  displayName?: string
  revealToken?: string
}> {
  const result = exportDesignCode(doc, { maxNodes: resourceLimits().maxHtmlExportNodes, ...options })
  const filename = sanitizeHtmlZipName(filenameBase)
  const bytes = await codeExportZipAsync(result)
  const desktop = desktopBridge()
  if (desktop?.exportProductFile) {
    const saved = await desktop.exportProductFile({ kind: 'html-zip', filename, bytes })
    if (saved.status === 'cancelled') return { status: 'cancelled', result }
    if (saved.status !== 'ok') throw new Error(saved.message)
    return { status: 'ok', result, displayName: filename }
  }
  const saved = await saveSingleExport(filename, new Blob([bytes as BlobPart], { type: 'application/zip' }), {
    title: '导出 HTML/CSS 组件包',
  })
  if (saved.status === 'cancelled') return { status: 'cancelled', result }
  if (saved.status !== 'ok') throw new Error(saved.message)
  return { status: 'ok', result, displayName: saved.displayName, revealToken: saved.revealToken }
}
