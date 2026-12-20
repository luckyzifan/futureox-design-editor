import { activateDocumentFonts, kernelTextLayout } from '../../kernel/picking'
import type { DesignDocument } from '../../model'
import { PluginApiError } from './errors'

export function sketchTextFragments(document: DesignDocument, id: string) {
  const node = document.nodes[id]
  if (!node || node.kind !== 'text') throw new PluginApiError('invalid_value', 'Text fragments require a text layer')
  if (node.textPath || node.textStyle?.writingMode === 'vertical')
    throw new PluginApiError('unsupported_api', 'Line fragment boxes are not available for vertical or path text')
  const text = node.text ?? ''
  if (!text) return []
  activateDocumentFonts(document)
  const lines = kernelTextLayout(node).lines
  if (lines.length > 1000) throw new PluginApiError('plugin_limit', 'Text layout exceeds 1000 plugin line fragments')
  return lines.map(line => {
    const {inlineStart, baselineOffset} = line
    if (inlineStart === undefined || baselineOffset === undefined)
      throw new PluginApiError('unsupported_api', 'Line metrics are not available from the installed kernel')
    return { rect: { x: inlineStart, y: line.y, width: line.width, height: line.height }, baselineOffset,
      range: { location: line.start, length: line.end - line.start }, text: text.slice(line.start, line.end) }
  })
}
