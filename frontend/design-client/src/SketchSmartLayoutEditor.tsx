import { buildSmartLayoutModelJson, readSketchNodeBinding, setSketchNodeBinding } from './sketch-smart-layout-baseline'
export { readSketchNodeBinding } from './sketch-smart-layout-baseline'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'

export type SketchSmartLayoutDirection =
  | 'none'
  | 'ltr'
  | 'h-center'
  | 'rtl'
  | 'ttb'
  | 'v-center'
  | 'btt'

export const smartLayoutDirections: readonly {
  id: SketchSmartLayoutDirection
  axis?: 0 | 1
  anchor?: 0 | 1 | 2
  zh: string
  en: string
}[] = [
  { id: 'none', zh: '无', en: 'None' },
  { id: 'ltr', axis: 0, anchor: 0, zh: '从左到右', en: 'Left to Right' },
  { id: 'h-center', axis: 0, anchor: 1, zh: '水平居中', en: 'Horizontally Centered' },
  { id: 'rtl', axis: 0, anchor: 2, zh: '从右到左', en: 'Right to Left' },
  { id: 'ttb', axis: 1, anchor: 0, zh: '从上到下', en: 'Top to Bottom' },
  { id: 'v-center', axis: 1, anchor: 1, zh: '垂直居中', en: 'Vertically Centered' },
  { id: 'btt', axis: 1, anchor: 2, zh: '从下到上', en: 'Bottom to Top' },
]

type RawInferred = {
  _class?: unknown
  axis?: unknown
  layoutAnchor?: unknown
  minSize?: unknown
  maxSize?: unknown
}

function deleteSketchNodeBinding(document: DesignDocument, node: DesignNode, key: string) {
  if (node.bindings) {
    delete node.bindings[key]
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  if (metadata?.[node.id]?.bindings) {
    delete metadata[node.id].bindings![key]
    if (!Object.keys(metadata[node.id].bindings!).length) delete metadata[node.id].bindings
    if (!Object.keys(metadata[node.id]).length) delete metadata[node.id]
  }
}

export function readSketchSmartLayoutDirection(
  document: DesignDocument,
  node: DesignNode,
): SketchSmartLayoutDirection {
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw) return 'none'
  try {
    const parsed = JSON.parse(raw) as RawInferred | null
    if (!parsed || (parsed._class !== 'MSImmutableInferredGroupLayout' && parsed._class !== 'MSInferredGroupLayout'))
      return 'none'
    const axis = parsed.axis
    const anchor = parsed.layoutAnchor === undefined ? 0 : parsed.layoutAnchor
    const match = smartLayoutDirections.find(entry => entry.axis === axis && entry.anchor === anchor)
    return match ? match.id : 'none'
  } catch {
    return 'none'
  }
}

export function applySketchSmartLayoutDirection(
  document: DesignDocument,
  node: DesignNode,
  direction: SketchSmartLayoutDirection,
) {
  if (direction === 'none') {
    deleteSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
    deleteSketchNodeBinding(document, node, 'sketchSmartLayout')
    return
  }
  const spec = smartLayoutDirections.find(entry => entry.id === direction)
  if (!spec || spec.axis === undefined || spec.anchor === undefined) return
  let minSize = 0
  let maxSize = 0
  const existing = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as RawInferred | null
      if (typeof parsed?.minSize === 'number' && Number.isFinite(parsed.minSize) && parsed.minSize > 0) minSize = parsed.minSize
      if (typeof parsed?.maxSize === 'number' && Number.isFinite(parsed.maxSize) && parsed.maxSize > 0) maxSize = parsed.maxSize
    } catch {}
  }
  deleteSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  deleteSketchNodeBinding(document, node, 'sketchSmartLayout')
  const archivePayload = JSON.stringify({
    _class: 'MSImmutableInferredGroupLayout',
    axis: spec.axis,
    layoutAnchor: spec.anchor,
    ...(minSize > 0 ? { minSize } : {}),
    ...(maxSize > 0 ? { maxSize } : {}),
  })
  setSketchNodeBinding(document, node, 'sketchInferredGroupLayout', archivePayload)
  setSketchNodeBinding(
    document,
    node,
    'sketchSmartLayout',
    buildSmartLayoutModelJson(document, node, spec.axis, spec.anchor, minSize, maxSize),
  )
}

export function supportsSketchSmartLayout(node: DesignNode): boolean {
  return !node.graphic && (node.kind === 'group' || node.kind === 'frame' || !!node.component || !!node.instance)
}

export function SketchSmartLayoutEditor({
  editor,
  doc,
  node,
  ids,
}: {
  editor: Editor
  doc: DesignDocument
  node: DesignNode
  ids: string[]
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  if (!supportsSketchSmartLayout(node)) return null
  const current = readSketchSmartLayoutDirection(doc, node)
  const label = en ? 'Smart Layout' : '智能布局'
  return (
    <label className="labeled-select sketch-smart-layout-editor" data-testid="sketch-smart-layout-editor">
      {label}
      <select
        aria-label={label}
        value={current}
        disabled={node.locked}
        onChange={event => {
          const next = event.currentTarget.value as SketchSmartLayoutDirection
          editor.update(ids, (target, draft) => {
            applySketchSmartLayoutDirection(draft, target, next)
          }, '修改智能布局')
        }}
      >
        {smartLayoutDirections.map(option => (
          <option key={option.id} value={option.id}>{en ? option.en : option.zh}</option>
        ))}
      </select>
    </label>
  )
}
