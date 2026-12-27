import { loadBundledTypeface, selectBundledImportFace } from './bundled-import-fonts'
import { withIsolatedTextMetrics } from './kernel/picking'
import { loadBundledKernelFont } from './kernel/kernel-resources'
import type { DesignDocument, DesignNode } from './model'

// A uniform Sketch label has a known source line box.
// Keep paragraphs, custom faces, variable typography and constrained layouts
// on the ordinary editable substitution path.
export function portableLabelFace(n: DesignNode, style?: string, runFace?: string) {
  const t = n.textStyle, r = n.textRuns?.[0], size = n.sizing
  // A centered single word in a box shorter than a line cannot fit a
  // second line. Only shrink it if the substitute would actually wrap.
  const caption = !size && t?.wrap && t.verticalAlign === 'center' && t.lineHeightPixels &&
    n.height < t.lineHeightPixels && /^[A-Za-z]{2,32}$/.test(n.text)
  const auto = size && size.width === 'hug' && size.height === 'hug' &&
    n.width >= size.minWidth && n.width <= size.maxWidth && n.height >= size.minHeight && n.height <= size.maxHeight &&
    !t?.wrap && t?.lineHeightPixels && Math.abs(n.height - t.lineHeightPixels) <= 1
  if ((!caption && !auto) || !style || !/^(Inter|Noto Sans SC)-(Regular|Medium|Bold|Black)$/.test(style) ||
      !t || t.fontId !== 'default' || t.writingMode === 'vertical' || t.paragraphIndent ||
      t.fallbacks.length ||
      !['sketch-font-leading', 'sketch-fixed-advance'].includes(t.lineBoxBaseline ?? '') ||
      n.text.length > 256 || !/^[\x20-\x7e\u4e00-\u9fff]+$/u.test(n.text) ||
      !r || n.textRuns?.length !== 1 || r.start !== 0 || r.end !== n.text.length ||
      (r.fontSize ?? n.fontSize) !== n.fontSize || (r.fontId ?? t.fontId) !== 'default' ||
      r.baselineOffset || r.lineHeight || r.letterSpacing != null || r.paragraph?.indent ||
      (runFace ?? style) !== style || t.letterSpacing < 0) return
  return style
}

async function metricFont(face: string, signal: AbortSignal) {
  if (face.startsWith('Noto Sans SC-')) return loadBundledKernelFont()
  const local = selectBundledImportFace(face)
  if (!local || local.postscript !== face) throw new Error('无法加载兼容字体 / Substitute font unavailable')
  const font = await loadBundledTypeface(local.sha + '-0', signal)
  return Uint8Array.from(atob(font.data), c => c.charCodeAt(0))
}

/** Only operate on an explicitly requested copy. Never install a font into
 * the active document or change the shared layout engine's resident face. */
export async function preserveFigLabelBoxes(doc: DesignDocument, labels: ReadonlyMap<string, string>, signal: AbortSignal) {
  const nodes = { ...doc.nodes }
  for (const face of new Set(labels.values())) {
    signal.throwIfAborted()
    const bytes = await metricFont(face, signal)
    signal.throwIfAborted()
    withIsolatedTextMetrics(bytes, measure => {
      for (const [id, key] of labels) {
        if (key !== face) continue
        const n = doc.nodes[id], s = n?.textStyle
        if (!s) continue
        // Inter delegates Han to a full-em fallback. Measure the Latin
        // segments independently to avoid including .notdef advances.
        let advance = 0
        for (const part of n.text.match(/[\u4e00-\u9fff]+|[\x20-\x7e]+/gu) ?? []) {
          if (part.charCodeAt(0) >= 0x4e00) { advance += n.fontSize * part.length; continue }
          const probe = { ...n, text: part, textStyle: { ...s, wrap: false, letterSpacing: 0, align: 'start' as const }, textRuns: [] }
          advance += measure(probe)
        }
        if (!Number.isFinite(advance) || advance <= 0) continue
        // Keep fixed captions within one pixel of their advance. A small
        // side bearing can sit outside the frame without a second line.
        if (!n.sizing && advance + n.text.length * s.letterSpacing <= n.width + 1) continue
        // Leave room for differences in kerning and variable weights
        // between local and destination fonts. Prefer reducing added tracking.
        const target = /^[\u4e00-\u9fff]+$/u.test(n.text) ? n.width : n.width * 0.96
        const letterSpacing = Math.max(0, Math.min(s.letterSpacing, (target - advance) / n.text.length))
        const fontSize = advance > target ? Math.floor(100 * n.fontSize * target / advance) / 100 : n.fontSize
        if (fontSize < 1 || fontSize < n.fontSize * 0.7) continue
        nodes[id] = { ...n, fontSize, textRuns: n.textRuns?.map(run => ({ ...run, fontSize })),
          textStyle: { ...s, letterSpacing, wrap: true },
          ...(n.sizing && { sizing: { ...n.sizing, width: 'fixed' as const, height: 'fixed' as const } }) }
      }
    })
  }
  return { ...doc, nodes }
}
