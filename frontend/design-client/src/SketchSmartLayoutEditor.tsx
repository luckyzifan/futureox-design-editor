import { buildSmartLayoutModelJson } from './sketch-smart-layout-baseline'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
export { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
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

/** Rebuild measurements after rebasing a group without rewriting its source direction or limits. */
export function rebaseSketchSmartLayout(document: DesignDocument, node: DesignNode) {
  const direction = readSketchSmartLayoutDirection(document, node)
  const spec = smartLayoutDirections.find(entry => entry.id === direction)
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw || spec?.axis === undefined || spec.anchor === undefined) return
  const archived = JSON.parse(raw) as RawInferred
  const limit = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  setSketchNodeBinding(document, node, 'sketchSmartLayout',
    buildSmartLayoutModelJson(document, node, spec.axis, spec.anchor, limit(archived.minSize), limit(archived.maxSize)))
}
export function readSketchSmartLayoutLimits(
  document: DesignDocument,
  node: DesignNode,
): { minSize: number; maxSize: number } {
  const raw = readSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
  if (!raw) return { minSize: 0, maxSize: 0 }
  try {
    const parsed = JSON.parse(raw) as RawInferred | null
    const sanitize = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
    return {
      minSize: sanitize(parsed?.minSize),
      maxSize: sanitize(parsed?.maxSize),
    }
  } catch {
    return { minSize: 0, maxSize: 0 }
  }
}

export function applySketchSmartLayoutDirection(
  document: DesignDocument,
  node: DesignNode,
  direction: SketchSmartLayoutDirection,
  limits?: { minSize?: number; maxSize?: number },
) {
  if (direction === 'none') {
    deleteSketchNodeBinding(document, node, 'sketchInferredGroupLayout')
    deleteSketchNodeBinding(document, node, 'sketchSmartLayout')
    return
  }
  const spec = smartLayoutDirections.find(entry => entry.id === direction)
  if (!spec || spec.axis === undefined || spec.anchor === undefined) return
  const existingLimits = readSketchSmartLayoutLimits(document, node)
  const sanitize = (value: unknown, fallback: number) =>
    value === undefined ? fallback : (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  const minSize = sanitize(limits?.minSize, existingLimits.minSize)
  const maxSize = sanitize(limits?.maxSize, existingLimits.maxSize)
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
  const limits = readSketchSmartLayoutLimits(doc, node)
  const label = en ? 'Smart Layout' : '智能布局'
  const minLabel = en ? 'Min Size' : '最小尺寸'
  const maxLabel = en ? 'Max Size' : '最大尺寸'
  const parseLimit = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return 0
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }
  return (
    <div className="sketch-smart-layout-editor" data-testid="sketch-smart-layout-editor">
      <label className="labeled-select">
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
      {current !== 'none' && (
        <div className="field-grid sketch-smart-layout-limits">
          <label>
            {minLabel}
            <input
              type="number"
              min={0}
              step="any"
              aria-label={minLabel}
              data-testid="sketch-smart-layout-min-size"
              placeholder={en ? 'Auto' : '自动'}
              disabled={node.locked}
              value={limits.minSize > 0 ? String(limits.minSize) : ''}
              onChange={event => {
                const nextMin = parseLimit(event.currentTarget.value)
                editor.update(ids, (target, draft) => {
                  applySketchSmartLayoutDirection(draft, target, current, { minSize: nextMin })
                }, '修改智能布局')
              }}
            />
          </label>
          <label>
            {maxLabel}
            <input
              type="number"
              min={0}
              step="any"
              aria-label={maxLabel}
              data-testid="sketch-smart-layout-max-size"
              placeholder={en ? 'Auto' : '自动'}
              disabled={node.locked}
              value={limits.maxSize > 0 ? String(limits.maxSize) : ''}
              onChange={event => {
                const nextMax = parseLimit(event.currentTarget.value)
                editor.update(ids, (target, draft) => {
                  applySketchSmartLayoutDirection(draft, target, current, { maxSize: nextMax })
                }, '修改智能布局')
              }}
            />
          </label>
        </div>
      )}
    </div>
  )
}
