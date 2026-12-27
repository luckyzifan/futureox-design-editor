import { useState, type ReactNode } from 'react'
import { Eye, EyeOff, Minus } from 'lucide-react'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { projectedNode } from './immutable-document'
import {
  figmaDefaultStroke,
  paint,
  type DesignDocument,
  type DesignNode,
  type Paint,
  type Stroke,
} from './model'
import { editableFillRows } from './sketch-tint-fills'
import { clearWholeTextRunColor } from './text'
import { commonValue } from './selection-properties'
import { usePropertyText } from './property-interface-messages'
import { useInterfacePreferences } from './interface-preference'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { commitPaintEntry, normalizePaintEntry, paintReadout, parseColorInput } from './color-field'
import { validColor } from './color'
import { ColorInput } from './ColorInput'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { MixedNumberField } from './MixedNumberField'
import { UnitNumberField } from './UnitNumberField'
import { formatPercent, propertyExpression } from './numeric-expression'
import { InputFamily } from './input-diagnostics'
import { radiiAreUniform, uniformRadii } from './corner-radius-fields'
import { VectorCornerFields } from './VectorCornerFields'
import { editablePointCorners, setEditablePointCorners } from './vector-point-corners'

const ROUNDED_CORNER_KINDS = new Set<DesignNode['kind']>(['rectangle', 'frame', 'section'])
const CORNER_LABELS = ['左上', '右上', '右下', '左下'] as const
const CORNER_CAPTIONS = ['⌜', '⌝', '⌟', '⌞'] as const
const DECIMAL_OPACITY = /^(?:\d+(?:\.\d*)?|\.\d+)$/

function isEnglishLocale(locale: string | undefined): boolean {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en')
}

export function isPlainFigmaGroup(node: DesignNode): boolean {
  return node.kind === 'group' && !node.graphic && !node.booleanOperation && !node.instance
}

/** Collects paintable / corner-bearing descendants of a plain Figma group,
 * recursing through nested plain groups while treating frames & leaf shapes as members. */
export function figmaGroupEditableDescendants(doc: DesignDocument, group: DesignNode): DesignNode[] {
  if (!isPlainFigmaGroup(group)) return []
  const result: DesignNode[] = []
  const visited = new Set<string>([group.id])
  const visit = (children: readonly string[]) => {
    for (const childId of children) {
      if (visited.has(childId)) continue
      visited.add(childId)
      const child = projectedNode(doc, childId)
      if (!child) continue
      if (isPlainFigmaGroup(child)) {
        visit(child.children)
      } else if (child.kind !== 'slice') {
        result.push(child)
      }
    }
  }
  visit(group.children)
  return result
}

function editableGroupTargetIds(
  doc: DesignDocument,
  pageId: string,
  targets: readonly DesignNode[],
  parents: ReadonlyMap<string, string>,
): string[] {
  if (isProtectedPage(doc, pageId)) return []
  const scope = createProtectedNodeScope(doc, parents)
  return targets
    .filter(target =>
      !isEffectivelyLocked(doc, target.id, parents) &&
      protectedNodeReason(doc, target.id, scope) === null)
    .map(target => target.id)
}

function normalizeColorKey(color: string): string {
  return color.trim().toLowerCase()
}

function sameSolidPaint(a: Paint, b: Paint): boolean {
  return a.kind === 'solid' &&
    b.kind === 'solid' &&
    normalizeColorKey(a.color) === normalizeColorKey(b.color) &&
    Math.abs(a.opacity - b.opacity) < 1e-4 &&
    a.visible === b.visible &&
    a.blend === b.blend
}

export function analyzeFigmaGroupFills(descendants: readonly DesignNode[]) {
  const targets = descendants.filter(node => node.kind !== 'line' && node.kind !== 'slice')
  if (!targets.length) return { kind: 'empty' as const, targets, sharedFills: [] as Paint[] }
  const lists = targets.map(node => editableFillRows(node.fills).map(row => row.paint))
  if (lists.every(list => list.length === 0)) {
    return { kind: 'empty' as const, targets, sharedFills: [] as Paint[] }
  }
  const first = lists[0]
  const allIdentical = first.length > 0 &&
    lists.every(list => list.length === first.length && list.every((item, idx) => sameSolidPaint(item, first[idx])))
  if (allIdentical) {
    return { kind: 'shared' as const, targets, sharedFills: first }
  }
  return { kind: 'mixed' as const, targets, sharedFills: [] as Paint[] }
}

export function analyzeFigmaGroupStrokes(descendants: readonly DesignNode[]) {
  const targets = descendants.filter(node => node.kind !== 'slice')
  if (!targets.length) return { kind: 'empty' as const, targets, strokedTargets: [] as DesignNode[], sharedStrokes: [] as Stroke[] }
  const strokedTargets = targets.filter(node => node.strokes.length > 0)
  if (!strokedTargets.length) {
    return { kind: 'empty' as const, targets, strokedTargets, sharedStrokes: [] as Stroke[] }
  }
  const firstStrokes = strokedTargets[0].strokes
  const allSameCountAndPaint = firstStrokes.length > 0 && strokedTargets.every(target =>
    target.strokes.length === firstStrokes.length &&
    target.strokes.every((st, idx) => sameSolidPaint(st.paint, firstStrokes[idx].paint)),
  )
  if (allSameCountAndPaint) {
    return { kind: 'shared' as const, targets, strokedTargets, sharedStrokes: firstStrokes }
  }
  return { kind: 'mixed' as const, targets, strokedTargets, sharedStrokes: [] as Stroke[] }
}

export function figmaGroupAddOrReplaceFill(
  editor: Editor,
  doc: DesignDocument,
  pageId: string,
  descendants: readonly DesignNode[],
  editTargets: (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) => void,
): boolean {
  const analysis = analyzeFigmaGroupFills(descendants)
  if (!analysis.targets.length) return false
  const parents = allParents(doc)
  const targetIds = editableGroupTargetIds(doc, pageId, analysis.targets, parents)
  if (!targetIds.length) return false
  const replace = analysis.kind === 'mixed'
  editTargets(targetIds, target => {
    const fresh = paint()
    if (replace) target.fills = [fresh]
    else target.fills.push(fresh)
    clearWholeTextRunColor(target)
  }, replace ? '替换填充' : '添加填充')
  return true
}

export function figmaGroupAddOrReplaceStroke(
  editor: Editor,
  doc: DesignDocument,
  pageId: string,
  descendants: readonly DesignNode[],
  editTargets: (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) => void,
): boolean {
  const analysis = analyzeFigmaGroupStrokes(descendants)
  if (!analysis.targets.length) return false
  const parents = allParents(doc)
  const targetIds = editableGroupTargetIds(doc, pageId, analysis.targets, parents)
  if (!targetIds.length) return false
  const replace = analysis.kind === 'mixed'
  editTargets(targetIds, target => {
    const fresh = figmaDefaultStroke()
    if (replace) target.strokes = [fresh]
    else target.strokes.push(fresh)
  }, replace ? '替换描边' : '添加描边')
  return true
}

function GroupSolidColorRow({
  editor,
  channel,
  color,
  opacity,
  visible,
  disabled,
  onColor,
  onOpacity,
  onToggleVisible,
  onRemove,
}: {
  editor: Editor
  channel: 'fill' | 'stroke'
  color: string
  opacity: number
  visible: boolean
  disabled: boolean
  onColor: (next: string, nextOpacity?: number) => void
  onOpacity: (next: number) => void
  onToggleVisible: () => void
  onRemove: () => void
}) {
  const { tr } = usePropertyText()
  const hex = paintReadout(color)
  const compact = !/\s/.test(hex) && hex.length <= 8
  const docSpace = editor.state.doc.colorManagement?.documentSpace
  const colorLabel = channel === 'stroke' ? tr('描边颜色') : tr('填充颜色')
  const opacityLabel = channel === 'stroke' ? tr('描边不透明度') : tr('填充不透明度')
  return (
    <div className="property-card figma-paint-item">
      <div className="paint-editor">
        <div className="paint-color-row" data-inline-solid="" data-compact-readout={compact ? '' : undefined}>
          <ColorInput
            label={tr('颜色')}
            value={color}
            opacity={opacity}
            disabled={disabled}
            onChange={(nextColor, nextOpacity) => onColor(nextColor, nextOpacity)}
          />
          <DraftInput
            className="paint-inline-color"
            aria-label={colorLabel}
            diagnosticFamily={InputFamily.color}
            disabled={disabled}
            value={hex}
            spellCheck={false}
            onFocus={event => event.currentTarget.select()}
            normalize={value => {
              if (parseColorInput(value)?.opacity !== undefined) return normalizePaintEntry(value)
              return value.trim().toUpperCase()
            }}
            validate={value => !!parseColorInput(value.trim()) || validColor(value, !!editor.authoredDocument.colorManagement)}
            onCommit={value => {
              const entry = commitPaintEntry(value, color, docSpace)
              if (entry) onColor(entry.color, entry.opacity)
              else onColor(value)
            }}
          />
          <span className="paint-inline-alpha">
            <DraftInput
              aria-label={opacityLabel}
              diagnosticFamily={11}
              disabled={disabled}
              value={formatPercent(opacity * 100)}
              inputMode="decimal"
              onFocus={event => event.currentTarget.select()}
              normalize={value => {
                const raw = value.trim().replace(/%$/, '').trim()
                return DECIMAL_OPACITY.test(raw) ? String(Number(raw)) : raw
              }}
              validate={value => DECIMAL_OPACITY.test(value) && Number(value) >= 0 && Number(value) <= 100}
              onCommit={value => onOpacity(Number(value) / 100)}
            />
            <span aria-hidden="true">%</span>
          </span>
        </div>
      </div>
      <div className="figma-paint-row-actions">
        <div className="mini-actions">
          <button type="button" title={tr('切换可见性')} disabled={disabled} onClick={onToggleVisible}>
            {visible ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button type="button" title={tr('删除')} disabled={disabled} onClick={onRemove}>
            <Minus size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}

export function FigmaGroupFillsBody({
  editor,
  doc,
  pageId,
  descendants,
  disabled,
  editTargets,
}: {
  editor: Editor
  doc: DesignDocument
  pageId: string
  descendants: readonly DesignNode[]
  disabled: boolean
  editTargets: (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) => void
}) {
  const { locale } = usePropertyText()
  const en = isEnglishLocale(locale)
  const analysis = analyzeFigmaGroupFills(descendants)
  if (analysis.kind === 'empty') return null
  if (analysis.kind === 'mixed') {
    return (
      <p className="figma-mixed-content-note" data-testid="figma-group-mixed-fills">
        {en ? 'Click + to replace mixed content' : '点击 + 以替换混合内容'}
      </p>
    )
  }
  const parents = allParents(doc)
  const targetIds = editableGroupTargetIds(doc, pageId, analysis.targets, parents)
  const editDisabled = disabled || targetIds.length === 0
  return (
    <>
      {analysis.sharedFills.map((fill, index) => (
        <div key={fill.id || index} data-paint-row="" data-paint-field="fills" data-paint-index={index}>
          <GroupSolidColorRow
            editor={editor}
            channel="fill"
            color={fill.color}
            opacity={fill.opacity}
            visible={fill.visible}
            disabled={editDisabled}
            onColor={(nextColor, nextOpacity) => {
              editTargets(targetIds, target => {
                const row = editableFillRows(target.fills)[index]
                if (!row) return
                target.fills[row.index].color = nextColor
                if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                  target.fills[row.index].opacity = Math.max(0, Math.min(1, nextOpacity))
                }
                clearWholeTextRunColor(target)
              }, '修改填充')
            }}
            onOpacity={nextOpacity => {
              editTargets(targetIds, target => {
                const row = editableFillRows(target.fills)[index]
                if (row) target.fills[row.index].opacity = Math.max(0, Math.min(1, nextOpacity))
              }, '修改填充')
            }}
            onToggleVisible={() => {
              const nextVisible = !fill.visible
              editTargets(targetIds, target => {
                const row = editableFillRows(target.fills)[index]
                if (row) target.fills[row.index].visible = nextVisible
              }, '切换可见性')
            }}
            onRemove={() => {
              editTargets(targetIds, target => {
                const row = editableFillRows(target.fills)[index]
                if (row) target.fills.splice(row.index, 1)
              }, '删除填充')
            }}
          />
        </div>
      ))}
    </>
  )
}

export function FigmaGroupStrokesBody({
  editor,
  doc,
  pageId,
  descendants,
  disabled,
  unitScale,
  styleDescription,
  editTargets,
}: {
  editor: Editor
  doc: DesignDocument
  pageId: string
  descendants: readonly DesignNode[]
  disabled: boolean
  unitScale: number
  styleDescription?: string
  editTargets: (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) => void
}) {
  const { locale, tr } = usePropertyText()
  const en = isEnglishLocale(locale)
  const analysis = analyzeFigmaGroupStrokes(descendants)
  if (analysis.kind === 'empty') return null
  if (analysis.kind === 'mixed') {
    return (
      <p className="figma-mixed-content-note" data-testid="figma-group-mixed-strokes">
        {en ? 'Click + to replace mixed content' : '点击 + 以替换混合内容'}
      </p>
    )
  }
  const parents = allParents(doc)
  const targetIds = editableGroupTargetIds(doc, pageId, analysis.strokedTargets, parents)
  const editDisabled = disabled || targetIds.length === 0
  const partialCoverage = analysis.strokedTargets.length < analysis.targets.length
  return (
    <>
      {analysis.sharedStrokes.map((st, index) => {
        const aligns = analysis.strokedTargets.map(target => target.strokes[index]?.align ?? 'center')
        const commonAlign = commonValue(aligns)
        const widths = analysis.strokedTargets.map(target => (target.strokes[index]?.width ?? 1) * unitScale)
        const allWidths = partialCoverage ? [...widths, 0] : widths
        const commonWidth = commonValue(allWidths)
        return (
          <div
            key={st.id || index}
            className="property-card figma-stroke-block"
            data-paint-row=""
            data-paint-field="strokes"
            data-paint-index={index}
          >
            <GroupSolidColorRow
              editor={editor}
              channel="stroke"
              color={st.paint.color}
              opacity={st.paint.opacity}
              visible={st.paint.visible}
              disabled={editDisabled}
              onColor={(nextColor, nextOpacity) => {
                editTargets(targetIds, target => {
                  const slot = target.strokes[index]
                  if (!slot) return
                  slot.paint.color = nextColor
                  if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                    slot.paint.opacity = Math.max(0, Math.min(1, nextOpacity))
                  }
                }, '修改描边')
              }}
              onOpacity={nextOpacity => {
                editTargets(targetIds, target => {
                  const slot = target.strokes[index]
                  if (slot) slot.paint.opacity = Math.max(0, Math.min(1, nextOpacity))
                }, '修改描边')
              }}
              onToggleVisible={() => {
                const nextVisible = !st.paint.visible
                editTargets(targetIds, target => {
                  const slot = target.strokes[index]
                  if (slot) slot.paint.visible = nextVisible
                }, '切换可见性')
              }}
              onRemove={() => {
                editTargets(targetIds, target => {
                  if (target.strokes[index]) target.strokes.splice(index, 1)
                }, '删除描边')
              }}
            />
            <div className="field-grid figma-stroke-primary-grid">
              <AppSelect<Stroke['align'] | 'mixed'>
                ariaLabel={tr('描边位置')}
                disabled={editDisabled}
                value={commonAlign ?? 'mixed'}
                options={[
                  ...(commonAlign === undefined ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
                  { value: 'center', label: tr('居中') },
                  { value: 'inside', label: tr('内部') },
                  { value: 'outside', label: tr('外部') },
                ]}
                onChange={align => {
                  if (align === 'mixed') return
                  editTargets(targetIds, target => {
                    if (target.strokes[index]) target.strokes[index].align = align
                  }, '修改描边位置')
                }}
              />
              {commonWidth !== undefined ? (
                <UnitNumberField
                  unitDescription={styleDescription}
                  historyLabel="粗细"
                  diagnosticFamily={2}
                  unit="length"
                  unitScale={unitScale}
                  label={tr('粗细')}
                  caption="≡"
                  disabled={editDisabled}
                  value={commonWidth / unitScale}
                  min={0}
                  max={10000}
                  onChange={value => {
                    editTargets(targetIds, target => {
                      if (target.strokes[index]) target.strokes[index].width = value
                    }, '修改描边粗细')
                  }}
                />
              ) : (
                <MixedNumberField
                  unitDescription={styleDescription}
                  historyLabel="粗细"
                  diagnosticFamily={2}
                  unit="length"
                  label={tr('粗细')}
                  caption="≡"
                  disabled={editDisabled}
                  value={undefined}
                  bases={widths}
                  min={0}
                  max={10000 * unitScale}
                  onExpression={expr => {
                    editTargets(targetIds, target => {
                      const slot = target.strokes[index]
                      if (!slot) return
                      const next = propertyExpression(expr, slot.width * unitScale, 'length') / unitScale
                      slot.width = Math.max(0, Math.min(10000, next))
                    }, '修改描边粗细')
                  }}
                  onChange={value => {
                    editTargets(targetIds, target => {
                      if (target.strokes[index]) target.strokes[index].width = value / unitScale
                    }, '修改描边粗细')
                  }}
                />
              )}
            </div>
          </div>
        )
      })}
    </>
  )
}

export function figmaGroupCornerTargets(descendants: readonly DesignNode[]): DesignNode[] {
  return descendants.filter(node =>
    ROUNDED_CORNER_KINDS.has(node.kind) ||
    !!node.booleanOperation ||
    ((node.kind === 'polygon' || node.kind === 'star') && !node.network),
  )
}

export function FigmaGroupCornerAppearance({
  groupId,
  doc,
  pageId,
  targets,
  leadingField,
  unitScale,
  unitDescription,
  disabled,
  editTargets,
}: {
  groupId: string
  doc: DesignDocument
  pageId: string
  targets: readonly DesignNode[]
  leadingField: ReactNode
  unitScale: number
  unitDescription?: string
  disabled: boolean
  editTargets: (targets: string[], fn: Parameters<Editor['updateProperties']>[1], label: string) => void
}) {
  const { tr } = usePropertyText()
  const preferences = useInterfacePreferences()
  const showPropertyLabels = preferences.uiMode === 'figma' && preferences.figmaPropertyLabels
  const [toggleState, setToggleState] = useState<{ groupId: string; open: boolean } | null>(null)
  const parents = allParents(doc)
  const targetIds = editableGroupTargetIds(doc, pageId, targets, parents)
  const blocked = disabled || targetIds.length === 0
  const fourCornerTargets = targets.filter(target => ROUNDED_CORNER_KINDS.has(target.kind))
  const allRadii: number[] = []
  for (const target of targets) {
    if (ROUNDED_CORNER_KINDS.has(target.kind) || target.booleanOperation) {
      allRadii.push(...target.radii)
    } else {
      allRadii.push(target.cornerRadius ?? 0)
    }
  }
  const commonAll = commonValue(allRadii)
  const hasIndependentDiff = fourCornerTargets.some(target => !radiiAreUniform(target.radii))
  const independent = toggleState?.groupId === groupId ? toggleState.open : hasIndependentDiff
  const formatCornerValue = (value: number) =>
    value >= MAX_SKETCH_RADIUS * unitScale ? tr('最大') : String(+value.toFixed(2))
  const applyUniform = (value: number) => {
    if (blocked) return
    editTargets(targetIds, target => {
      delete target.autoCorners
      if (ROUNDED_CORNER_KINDS.has(target.kind) || target.booleanOperation) {
        target.radii = uniformRadii(value)
      } else if ((target.kind === 'polygon' || target.kind === 'star') && !target.network) {
        target.cornerRadius = value
      }
    }, '圆角')
  }
  const applyCorner = (cornerIndex: number, value: number) => {
    if (blocked) return
    const cornerIds = editableGroupTargetIds(doc, pageId, fourCornerTargets, parents)
    if (!cornerIds.length) return
    editTargets(cornerIds, target => {
      delete target.autoCorners
      target.radii[cornerIndex] = value
    }, '圆角')
  }
  const canIndependent = fourCornerTargets.length > 0 && fourCornerTargets.length === targets.length
  return (
    <>
      <div className="figma-appearance-row" data-testid="figma-group-appearance-row">
        {leadingField}
        {commonAll !== undefined ? (
          <UnitNumberField
            disabled={blocked}
            unitDescription={unitDescription}
            historyLabel="圆角"
            unit="length"
            diagnosticFamily={2}
            unitScale={unitScale}
            label={tr('圆角')}
            caption="⌜"
            value={commonAll}
            min={0}
            max={MAX_SKETCH_RADIUS}
            formatValue={formatCornerValue}
            onChange={applyUniform}
          />
        ) : (
          <MixedNumberField
            disabled={blocked}
            unitDescription={unitDescription}
            historyLabel="圆角"
            unit="length"
            diagnosticFamily={2}
            label={tr('圆角')}
            caption="⌜"
            value={undefined}
            min={0}
            max={MAX_SKETCH_RADIUS * unitScale}
            formatValue={formatCornerValue}
            bases={allRadii.map(radius => radius * unitScale)}
            onExpression={expr => {
              if (blocked) return
              editTargets(targetIds, target => {
                delete target.autoCorners
                if (ROUNDED_CORNER_KINDS.has(target.kind) || target.booleanOperation) {
                  target.radii = target.radii.map(radius =>
                    Math.min(MAX_SKETCH_RADIUS, Math.max(0, propertyExpression(expr, radius * unitScale, 'length') / unitScale)),
                  ) as [number, number, number, number]
                } else if ((target.kind === 'polygon' || target.kind === 'star') && !target.network) {
                  const base = (target.cornerRadius ?? 0) * unitScale
                  target.cornerRadius = Math.min(MAX_SKETCH_RADIUS, Math.max(0, propertyExpression(expr, base, 'length') / unitScale))
                }
              }, '圆角')
            }}
            onChange={value => applyUniform(value / unitScale)}
          />
        )}
        {canIndependent && (
          <button
            type="button"
            disabled={blocked}
            className="corner-independence"
            aria-pressed={independent}
            aria-label={tr('独立圆角')}
            title={tr('独立圆角')}
            onClick={() => setToggleState({ groupId, open: !independent })}
          >
            <span /><span /><span /><span />
            {showPropertyLabels && <small className="property-control-caption" aria-hidden="true">{tr('独立圆角')}</small>}
          </button>
        )}
      </div>
      {canIndependent && independent && (
        <div className="field-grid figma-independent-corners">
          {[0, 1, 3, 2].map(cornerIndex => {
            const values = fourCornerTargets.map(target => target.radii[cornerIndex])
            const shared = commonValue(values)
            return shared !== undefined ? (
              <UnitNumberField
                key={CORNER_LABELS[cornerIndex]}
                disabled={blocked}
                unitDescription={unitDescription}
                historyLabel={CORNER_LABELS[cornerIndex]}
                unit="length"
                diagnosticFamily={2}
                unitScale={unitScale}
                label={tr(CORNER_LABELS[cornerIndex])}
                caption={CORNER_CAPTIONS[cornerIndex]}
                value={shared}
                min={0}
                max={MAX_SKETCH_RADIUS}
                formatValue={formatCornerValue}
                onChange={value => applyCorner(cornerIndex, value)}
              />
            ) : (
              <MixedNumberField
                key={CORNER_LABELS[cornerIndex]}
                disabled={blocked}
                unitDescription={unitDescription}
                historyLabel={CORNER_LABELS[cornerIndex]}
                unit="length"
                diagnosticFamily={2}
                label={tr(CORNER_LABELS[cornerIndex])}
                caption={CORNER_CAPTIONS[cornerIndex]}
                value={undefined}
                bases={values.map(radius => radius * unitScale)}
                min={0}
                max={MAX_SKETCH_RADIUS * unitScale}
                formatValue={formatCornerValue}
                onChange={value => applyCorner(cornerIndex, value / unitScale)}
              />
            )
          })}
        </div>
      )}
    </>
  )
}

export function FigmaVectorCornerAppearance({
  node,
  leadingField,
  unitScale,
  styleDescription,
  disabled,
  update,
}: {
  node: DesignNode
  leadingField: ReactNode
  unitScale: number
  styleDescription?: string
  disabled: boolean
  update: (fn: (node: DesignNode) => void, label?: string) => void
}) {
  const { tr } = usePropertyText()
  if (node.vectorGeometry?.cornerSource) {
    return (
      <>
        <div className="figma-appearance-row figma-vector-appearance-row">
          {leadingField}
          <VectorCornerFields
            disabled={disabled}
            key={node.id}
            geometry={node.vectorGeometry}
            styleScale={unitScale}
            styleDescription={styleDescription}
            update={update}
          />
        </div>
      </>
    )
  }
  const corners = node.network && node.network.vertices.length >= 3
    ? editablePointCorners(node, node.network, node.network.vertices.map(vertex => vertex.id))
    : undefined
  const editable = !disabled && !!corners?.length
  return (
    <div className="figma-appearance-row figma-vector-appearance-row">
      {leadingField}
      <UnitNumberField
        disabled={!editable}
        unitDescription={styleDescription}
        historyLabel="圆角"
        diagnosticFamily={2}
        unit="length"
        unitScale={unitScale}
        label={tr('圆角')}
        caption="⌜"
        value={0}
        min={0}
        max={MAX_SKETCH_RADIUS}
        onChange={value => {
          if (!corners?.length) return
          update(draft => {
            setEditablePointCorners(draft, corners, value)
          }, '修改矢量圆角')
        }}
      />
    </div>
  )
}
