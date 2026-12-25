import { activeTextEditSession } from '../../active-text-edit'
import type { Editor } from '../../engine'
import { allParents } from '../../geometry'
import { activateDocumentFonts, kernelTextLayout } from '../../kernel/picking'
import type { DesignDocument } from '../../model'
import { PluginApiError } from './errors'
import { readSketchLegacyTextStyles } from './sketch-legacy-text-styles'
import { parseSketchSharedStyleWrite, readSketchBoundStyle, readSketchSharedStyles } from './sketch-shared-styles'
import { sketchTextFitDimensions } from './sketch-text-baseline'
import { sketchTextFragments } from './sketch-text-fragments'

export type SketchTextExportOpContext = {
  sketchCompatibility: boolean
  editor: Editor
  stagedDocument: (includeWorking?: boolean) => DesignDocument
  requireDesignWrite: () => void
  shortText: (value: unknown, field: string, max: number) => string
  batch: (ops: Array<{ method: string; params: Record<string, unknown> }>) => void
  write: (id: string, key: string, value: unknown) => void
  findNodesLimit: number
}

export function handleSketchTextExportHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: SketchTextExportOpContext,
): { handled: false } | { handled: true; value: unknown } {
  if (op === 'readSketchTextSharedStyle' || op === 'readSketchSharedStyle' || op === 'readSketchLegacyTextStyles' || op === 'readSketchSharedStyles') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const doc = ctx.stagedDocument()
    if (op === 'readSketchSharedStyles') return { handled: true, value: readSketchSharedStyles(doc) }
    if (op === 'readSketchLegacyTextStyles') return { handled: true, value: readSketchLegacyTextStyles(doc) }
    return { handled: true, value: readSketchBoundStyle(doc, ctx.shortText(body.id, 'id', 80)) }
  }
  if (op === 'writeSketchSharedStyleId') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    ctx.requireDesignWrite()
    const doc = ctx.stagedDocument(false)
    const target = parseSketchSharedStyleWrite(doc, body.id, body.styleId)
    if ((doc.nodes[target.id]?.styleRefs?.[target.field] ?? null) !== target.styleId)
      ctx.batch([{ method: 'plugin.sketch.sharedStyle', params: { id: target.id, styleId: target.styleId } }])
    return { handled: true, value: null }
  }
  if (op === 'readSketchTextFragments') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    return { handled: true, value: sketchTextFragments(ctx.stagedDocument(), ctx.shortText(body.id, 'id', 80)) }
  }
  if (op === 'fitSketchText') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    ctx.requireDesignWrite()
    const id = ctx.shortText(body.id, 'id', 80)
    const document = ctx.stagedDocument()
    const size = sketchTextFitDimensions(document, id)
    const node = document.nodes[id]
    if (size.width !== node.width) ctx.write(id, 'width', size.width)
    if (size.height !== node.height) ctx.write(id, 'height', size.height)
    return { handled: true, value: null }
  }
  if (op === 'sketchAdjustTextFrameToFit') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    ctx.requireDesignWrite()
    const id = ctx.shortText(body.id, 'id', 80)
    const document = ctx.stagedDocument()
    const node = document.nodes[id]
    if (!node || node.kind !== 'text') throw new PluginApiError('invalid_value', 'adjustFrameToFit requires a text layer')
    if (node.textPath || node.textStyle?.writingMode === 'vertical')
      throw new PluginApiError('unsupported_api', 'adjustFrameToFit is limited to horizontal non-path text')
    if (node.sizing?.height === 'fill' || node.sizing?.height === 'relative')
      throw new PluginApiError('unsupported_api', 'adjustFrameToFit cannot override a parent-controlled height')
    const parents = allParents(document)
    for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
      const ancestor = document.nodes[cursor]
      if (ancestor?.locked) throw new PluginApiError('locked_node', 'Text layer or ancestor is locked')
      if (ancestor?.instanceOrigin || (cursor !== id && ancestor?.instance))
        throw new PluginApiError('unsupported_api', 'adjustFrameToFit cannot mutate layers inside a Symbol instance')
    }
    activateDocumentFonts(document)
    const measured = kernelTextLayout(node)
    const clamp = (v: number, min = 0.01, max = 1e7) => Math.min(max, Math.max(min, v))
    const width = node.sizing?.width === 'hug' ? clamp(measured.width, node.sizing.minWidth, node.sizing.maxWidth) : node.width
    const height = clamp(measured.height, node.sizing?.minHeight, node.sizing?.maxHeight)
    if (!Number.isFinite(width) || !Number.isFinite(height))
      throw new PluginApiError('invalid_value', 'Text layout did not return finite geometry')
    const patch: Record<string, number> = {}
    if (Math.abs(width - node.width) > 1e-7) patch.width = width
    if (Math.abs(height - node.height) > 1e-7) patch.height = height
    if (Object.keys(patch).length) ctx.batch([{ method: 'node.update', params: { ids: [id], patch } }])
    return { handled: true, value: null }
  }
  if (op === 'sketchActiveTextRange') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const id = ctx.shortText(body.id, 'id', 80)
    if (ctx.editor.state.selection.length !== 1 || ctx.editor.state.selection[0] !== id || ctx.editor.state.doc.nodes[id]?.kind !== 'text') {
      return { handled: true, value: null }
    }
    const session = activeTextEditSession(ctx.editor, id)
    if (!session) return { handled: true, value: null }
    const [start, end] = session.selection()
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > 100_000)
      throw new PluginApiError('invalid_value', 'Active text range is invalid')
    return { handled: true, value: { location: start, length: end - start } }
  }
  if (op === 'readSketchExportableLayers') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const id = ctx.shortText(body.id, 'id', 80)
    const doc = ctx.stagedDocument()
    const page = doc.pages.find(p => p.id === id)
    if (!page) return { handled: true, value: [] }
    const checkBudget = (count: number) => {
      if (count > ctx.findNodesLimit) throw new PluginApiError('plugin_limit', 'Sketch exportable layer search exceeds the plugin node limit')
    }
    checkBudget(page.children.length)
    const stack = [...page.children].reverse()
    const ids: string[] = []
    let discovered = stack.length
    while (stack.length) {
      const key = stack.pop()
      if (key === undefined || !Object.hasOwn(doc.nodes, key)) continue
      const layer = doc.nodes[key]
      if (layer.kind === 'slice' || layer.exportSettings?.length) ids.push(key)
      discovered += layer.children.length
      checkBudget(discovered)
      for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i])
    }
    return { handled: true, value: ids }
  }
  return { handled: false }
}
