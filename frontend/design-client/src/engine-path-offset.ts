import { clearReplacedVectorBindings } from './vector-geometry-bindings'
import { cloneValue } from './draft'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { kernelPrepareVectorOffset } from './kernel/picking'
import { copyName, uid, type DesignDocument } from './model'
import { interactivePath } from './selection-hierarchy'
import { withEditableCornerSource } from './vector-point-corners'

export type PathOffsetBakeOutcome =
  | { ok: true }
  | { ok: false; notice?: string }

const offsetLabels = {
  en: { label: 'Bake path offset', suffix: ' / Offset' },
  'zh-CN': { label: '烘焙路径偏移', suffix: ' / 偏移' },
} as const

export function executeBakePathOffset(
  context: {
    disposed: boolean
    busy: boolean
    interactionActive: boolean
    doc: DesignDocument
    page: string
    selection: readonly string[]
    parentMap: (doc: DesignDocument) => ReadonlyMap<string, string>
    change: (label: string, fn: (draft: DesignDocument) => void, selection?: string[]) => { status: string }
    setSelectTool: () => void
  },
  id: string,
  offset: number,
  createNewLayer: boolean,
): PathOffsetBakeOutcome {
  const { doc, page, selection } = context
  if (context.disposed || context.busy || context.interactionActive ||
      selection.length !== 1 || selection[0] !== id) return { ok: false }
  if (!Number.isFinite(offset) || Math.abs(offset) > 10000) {
    return { ok: false, notice: '路径偏移距离无效' }
  }
  const source = doc.nodes[id], parents = context.parentMap(doc)
  const parent = parents.get(id)
  if (!source || !parent || !interactivePath(doc, page, id, false, parents).length ||
      source.instanceOrigin || source.instance || source.component || source.componentSet ||
      !['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(source.kind)) {
    return { ok: false, notice: '请选择可偏移的矢量图层' }
  }
  const copy = offsetLabels[interfacePreference.getSnapshot().locale]
  try {
    if (!offset) {
      const result = context.change(copy.label, draft => { delete draft.nodes[id].pathOffset }, [id])
      if (result.status !== 'committed' && result.status !== 'unchanged') return { ok: false }
      context.setSelectTool()
      return { ok: true }
    }
    if (source.repeat || source.strokeWeights || source.strokes.some(stroke => stroke.sideWeights) ||
        createNewLayer && (source.mask || source.maskChain)) return { ok: false }
    const { bounds: box, geometry } = kernelPrepareVectorOffset(source, offset, 'round')
    const baked = cloneValue(source)
    baked.kind = 'vector'
    clearReplacedVectorBindings(baked, { extent: true, primitive: true })
    // A horizontal or vertical line offsets to a zero-extent axis; the
    // document validator requires strictly positive frame extents.
    baked.width = Math.max(box.width, 1e-6)
    baked.height = Math.max(box.height, 1e-6)
    baked.transform = multiply(source.transform, translate(box.x, box.y))
    baked.vectorGeometry = withEditableCornerSource(geometry) // #5833 keep the contour point-editable
    baked.radii = [0, 0, 0, 0]
    baked.smoothing = 0
    delete baked.arc
    delete baked.cornerRadius
    delete baked.cornerStyle
    delete baked.cornerStyles
    delete baked.autoCorners
    delete baked.network
    delete baked.pathOffset
    if (createNewLayer) {
      baked.id = uid()
      baked.name = copyName(source.name, copy.suffix)
    }
    const result = context.change(copy.label, draft => {
      draft.nodes[baked.id] = baked
      if (createNewLayer) {
        delete draft.nodes[id].pathOffset
        const children = draft.nodes[parent]?.children ?? draft.pages.find(item => item.id === parent)?.children
        if (!children || !children.includes(id)) throw new Error('原图层已移动')
        children.splice(children.indexOf(id) + 1, 0, baked.id)
      }
    }, [baked.id])
    if (result.status !== 'committed') return { ok: false }
    context.setSelectTool()
    return { ok: true }
  } catch (error) {
    return { ok: false, notice: error instanceof Error ? error.message : String(error) }
  }
}
