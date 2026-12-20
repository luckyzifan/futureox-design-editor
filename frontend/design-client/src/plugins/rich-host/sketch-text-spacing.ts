import type { AutomationExtension } from '../../automation'
import { allParents } from '../../geometry'
import type { DesignDocument, DesignNode } from '../../model'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { PluginApiError } from './errors'

type Spacing = 'variable' | 'constantBaseline'
const key = 'sketchLineSpacingBehaviour'

export function sketchTextSpacing(document: DesignDocument, layer: DesignNode): Spacing | null {
  if (layer.kind !== 'text') return null
  const raw = readSketchNodeBinding(document, layer, key)
  if (raw === '1' || raw === '0') return 'variable'
  if (raw === '2') return 'constantBaseline'
  if (raw !== undefined) return null
  return layer.textStyle?.lineBoxBaseline === 'sketch-font-leading' ? 'variable' : 'constantBaseline'
}

export function sketchTextSpacingStyle(source: { textStyle?: DesignNode['textStyle'] | null; textRuns?: DesignNode['textRuns'] }, mode: Spacing) {
  const style = source.textStyle
  // Preserve non-Sketch text policies and automatic leading. These explicit
  // paragraph boxes follow the same mode mapping as the native Sketch importer.
  if (!style || !source.textRuns?.some(({ paragraph: p }) => p && p.minimumLineHeight > 0 && p.minimumLineHeight === p.maximumLineHeight)) return style
  return { ...style, lineBoxBaseline: mode === 'variable' ? 'sketch-font-leading' as const : 'nearest-point' as const }
}

export function requireSketchTextSpacing(value: unknown): Spacing {
  if (value === 'variable' || value === 'constantBaseline') return value
  throw new PluginApiError('unsupported_api', 'Sketch line spacing requires variable or constantBaseline')
}

export const sketchTextSpacingExtension: AutomationExtension = {
  name: 'plugin.sketch.textSpacing',
  description: 'Set a supported Sketch typesetter on the authored text layer.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 80 }, mode: { enum: ['variable', 'constantBaseline'] } },
    required: ['id', 'mode'],
    additionalProperties: false,
  },
  execute(document, params) {
    const id = String(params.id)
    const layer = document.nodes[id]
    if (!layer || layer.kind !== 'text') throw new PluginApiError('invalid_kind', 'Sketch typesetter requires an authored text layer')
    const parents = allParents(document)
    for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
      if (document.nodes[cursor]?.locked) throw new PluginApiError('locked', 'Text layer or parent is locked')
      if (document.nodes[cursor]?.instance) throw new PluginApiError('unsupported_api', 'Sketch typesetter overrides on instances are not supported')
    }
    const mode = requireSketchTextSpacing(params.mode)
    const style = sketchTextSpacingStyle(layer, mode)
    if (style) layer.textStyle = style
    setSketchNodeBinding(document, layer, key, mode === 'variable' ? '1' : '2')
    return { id, mode }
  },
}
