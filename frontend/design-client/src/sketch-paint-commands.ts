import type { Editor } from './engine'
import { equalValue } from './document-patch'
import { cloneValue } from './draft'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { paint, stroke, uid, type DesignDocument, type DesignNode, type Paint, type Stroke } from './model'
import { isPaintOverrideDisabled } from './node-edit-guards'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { linkedLayerStyle } from './sketch-layer-style'
import { linkedTextStyle } from './sketch-shared-style'
import { isPlainSketchGroupTintHost, SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'

function normalizePaintColor(color: string): string {
  return color.trim().toLowerCase()
}

const SWAP_PAINTS_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '交换填充和描边',
  en: 'Swap Fill and Stroke',
}

const TOGGLE_PAINT_LABELS: Record<'hide' | 'restore', Record<PaintStack, Record<InterfaceLocale, string>>> = {
  hide: {
    fills: { 'zh-CN': '隐藏填充', en: 'Hide Fills' },
    strokes: { 'zh-CN': '隐藏描边', en: 'Hide Borders' },
  },
  restore: {
    fills: { 'zh-CN': '恢复填充', en: 'Restore Fills' },
    strokes: { 'zh-CN': '恢复描边', en: 'Restore Borders' },
  },
}

type UniformTextRunPaint = {
  color: string
  variable?: string
  coversAll: boolean
}

function textRunsCoverAllCharacters(node: DesignNode): boolean {
  if (node.kind !== 'text' || node.text.length === 0 || !node.textRuns?.length) return false
  let cursor = 0
  for (const run of [...node.textRuns].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor || !run.color) return false
    cursor = Math.min(node.text.length, run.end)
    if (cursor >= node.text.length) return true
  }
  return cursor >= node.text.length
}

function uniformTextRunPaint(node: DesignNode): UniformTextRunPaint | undefined | 'mixed' {
  const runs = node.textRuns
  if (!runs?.length) return undefined
  let shared: string | undefined
  let sharedNormalized: string | undefined
  let sharedVariable: string | undefined
  let variableConsistent = true
  let sawColoredRun = false
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index]
    if (run.color === undefined) continue
    const trimmed = run.color.trim()
    const normalized = trimmed.toLowerCase()
    if (sharedNormalized === undefined) {
      shared = trimmed
      sharedNormalized = normalized
    } else if (sharedNormalized !== normalized) {
      return 'mixed'
    }
    const binding = node.bindings?.[`textRuns.${index}.color`]
    if (!sawColoredRun) {
      sharedVariable = binding
      sawColoredRun = true
    } else if (binding !== sharedVariable) {
      variableConsistent = false
    }
  }
  if (shared === undefined || sharedNormalized === undefined) return undefined
  const coversAll = textRunsCoverAllCharacters(node)
  if (!coversAll) {
    const visibleFills = node.fills.filter(item => !isTint(item) && item.visible)
    if (visibleFills.some(item => item.kind !== 'solid' || normalizePaintColor(item.color) !== sharedNormalized)) return 'mixed'
  }
  return {
    color: shared,
    ...(variableConsistent && sharedVariable ? { variable: sharedVariable } : {}),
    coversAll,
  }
}

const isTint = (paintRow: { id?: string }) => paintRow.id === SKETCH_INSTANCE_TINT_ID

function effectiveStrokeVisible(border: Stroke) {
  return border.visible && border.paint.visible
}

function supportsPaintSwap(node: DesignNode) {
  return node.kind !== 'line' && node.kind !== 'slice' &&
    !isPlainSketchGroupTintHost(node) &&
    uniformTextRunPaint(node) !== 'mixed'
}

export function selectedPaintSwap(editor: Editor) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return null
  const { doc, page } = editor.state
  const ids = editor.topSelection(true)
  if (!ids.length) return []
  if (editor.selectionSplitsLocked() || ids.length !== editor.topSelection().length) return null
  const parents = editor.parentMap(doc)
  if (ids.some(id => isEffectivelyLocked(doc, id, parents))) return null
  if (isProtectedPage(doc, page)) return null
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (ids.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return null
  const targets = ids.map(id => doc.nodes[id]).filter(node => {
    if (!node) return false
    const runPaint = uniformTextRunPaint(node)
    return node.fills.some(item => !isTint(item)) || node.strokes.length > 0 || (runPaint !== undefined && runPaint !== 'mixed')
  })
  if (targets.some(node => isPaintOverrideDisabled(doc, node.id, parents, 'both'))) return null
  return targets.every(supportsPaintSwap) ? targets : null
}

type DroppedTarget = { kind: 'dropped' }
type PaintTarget = { kind: 'fills' | 'strokes'; index: number; dropOpacity?: boolean }
type BindingTarget = DroppedTarget | PaintTarget

/** Move an indexed paint binding with its row while changing fill/border shape. */
function remapBindingPath(path: string, target: BindingTarget): string | undefined {
  if (target.kind === 'dropped') return undefined
  const match = /^(fills|strokes)\.(\d+)(\..*)?$/.exec(path)
  if (!match) return path
  const [, field, , rest = ''] = match
  if (field === 'fills') {
    if (target.kind === 'fills') return `fills.${target.index}${rest}`
    if (target.dropOpacity && rest === '.opacity') return undefined
    return `strokes.${target.index}.paint${rest}`
  }
  // Stroke-width metadata belongs to the border row, not to a moved paint.
  if (rest === '.width' || rest.startsWith('.width.') || rest.startsWith('.cap') || rest.startsWith('.dash') ||
      rest.startsWith('.join') || rest.includes('sideWeights')) {
    return target.kind === 'strokes' ? `strokes.${target.index}${rest}` : undefined
  }
  if (target.kind === 'fills') return `fills.${target.index}${rest.replace(/^\.paint/, '')}`
  return `strokes.${target.index}.paint${rest.replace(/^\.paint/, '')}`
}

const RECEIPT_BINDING_RE = /^(sketchSwatchID|sketchAdaptableColor|sketchColorModel)\.(fill|border)\.(\d+)(\..*)?$/

function remapReceiptBindingPath(
  path: string,
  fillTargets: Map<number, BindingTarget>,
  strokePaintTargets: Map<number, BindingTarget>,
): string | undefined | null {
  const match = RECEIPT_BINDING_RE.exec(path)
  if (!match) return null
  const [, receipt, slotKind, rawIndex, rest = ''] = match
  const target = slotKind === 'fill'
    ? fillTargets.get(Number(rawIndex))
    : strokePaintTargets.get(Number(rawIndex))
  if (!target || target.kind === 'dropped') return undefined
  const nextSlotKind = target.kind === 'fills' ? 'fill' : 'border'
  return `${receipt}.${nextSlotKind}.${target.index}${rest}`
}

function remapNodeBindings(
  node: DesignNode,
  fillTargets: Map<number, BindingTarget>,
  strokePaintTargets: Map<number, BindingTarget>,
  strokeGeometryTargets: Map<number, BindingTarget>,
  hasStrokes: boolean,
  doc?: DesignDocument,
  promotedRunStroke?: { index: number; variable: string },
) {
  if (node.bindings) {
    const next: Record<string, string> = {}
    for (const [path, variableId] of Object.entries(node.bindings)) {
      const receiptMapped = remapReceiptBindingPath(path, fillTargets, strokePaintTargets)
      if (receiptMapped !== null) {
        if (receiptMapped) next[receiptMapped] = variableId
        continue
      }
      const match = /^(fills|strokes)\.(\d+)(\..*)?$/.exec(path)
      if (!match) {
        if (!/^textRuns\.\d+\.color$/.test(path) && (hasStrokes || !path.startsWith('strokeWeights.'))) {
          next[path] = variableId
        }
        continue
      }
      const index = Number(match[2])
      const rest = match[3] ?? ''
      const target = match[1] === 'fills'
        ? fillTargets.get(index)
        : rest === '.paint' || rest.startsWith('.paint.')
          ? strokePaintTargets.get(index)
          : strokeGeometryTargets.get(index)
      let mapped: string | undefined
      if (target) {
        if (match[1] === 'strokes' && target.kind === 'strokes' && (rest === '.paint' || rest.startsWith('.paint.'))) {
          mapped = `strokes.${target.index}.paint${rest.slice('.paint'.length)}`
        } else if (match[1] === 'strokes' && target.kind === 'strokes') {
          mapped = `strokes.${target.index}${rest}`
        } else {
          mapped = remapBindingPath(path, target)
        }
      }
      if (mapped) next[mapped] = variableId
    }
    if (promotedRunStroke && !next[`strokes.${promotedRunStroke.index}.paint.color`]) {
      next[`strokes.${promotedRunStroke.index}.paint.color`] = promotedRunStroke.variable
    }
    if (Object.keys(next).length) node.bindings = next
    else delete node.bindings
  } else if (promotedRunStroke) {
    node.bindings = { [`strokes.${promotedRunStroke.index}.paint.color`]: promotedRunStroke.variable }
  }
  const metadata = doc?.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }> | undefined
  const entry = metadata?.[node.id]
  if (entry?.bindings) {
    const nextMeta: Record<string, string> = {}
    for (const [path, value] of Object.entries(entry.bindings)) {
      const receiptMapped = remapReceiptBindingPath(path, fillTargets, strokePaintTargets)
      if (receiptMapped === null) nextMeta[path] = value
      else if (receiptMapped) nextMeta[receiptMapped] = value
    }
    if (Object.keys(nextMeta).length) entry.bindings = nextMeta
    else delete entry.bindings
  }
}

function isGradientPaint(paint: Paint): boolean {
  return ['linear', 'radial', 'angular', 'diamond'].includes(paint.kind)
}

/** Sketch converts a translucent gradient fill to a fully opaque gradient border. */
function paintForBorder(paint: Paint, id: string, forceOpaqueGradient = false): Paint {
  const gradient = isGradientPaint(paint)
  return {
    ...cloneValue(paint),
    id,
    visible: true,
    opacity: forceOpaqueGradient && gradient ? 1 : paint.opacity,
  }
}

function swapNodePaints(node: DesignNode, doc?: DesignDocument) {
  const uiMode = interfacePreference.getSnapshot().uiMode
  const sketchMode = uiMode === 'sketch'
  const oldFills = node.fills
  const oldStrokes = node.strokes
  const runPaintInfo = uniformTextRunPaint(node)
  const uniformRun = runPaintInfo && runPaintInfo !== 'mixed' ? runPaintInfo : undefined
  const enabledFillIndexes = oldFills.map((item, index) => !isTint(item) && item.visible ? index : -1).filter(index => index >= 0)
  const useUniformRunAsFill = !!uniformRun && (uniformRun.coversAll || enabledFillIndexes.length === 0)
  const enabledStrokeIndexes = oldStrokes.map((border, index) => effectiveStrokeVisible(border) ? index : -1).filter(index => index >= 0)
  const nextFills: Paint[] = []
  const nextStrokes: Stroke[] = []
  const fillTargets = new Map<number, BindingTarget>()
  const strokePaintTargets = new Map<number, BindingTarget>()
  const strokeGeometryTargets = new Map<number, BindingTarget>()
  const strokeToFill = new Map<number, number>()
  let fillCursor = 0

  // Real enabled fills supply converted borders; disabled fills and tints stay
  // in the fill stack in their original relative order.
  const pendingFillSources: number[] = []
  for (let index = 0; index < oldFills.length; index++) {
    const item = oldFills[index]
    if (isTint(item) || !item.visible) {
      fillTargets.set(index, { kind: 'fills', index: nextFills.length })
      nextFills.push(cloneValue(item))
      continue
    }
    const sourceStroke = enabledStrokeIndexes[fillCursor++]
    if (sourceStroke === undefined) {
      if (useUniformRunAsFill) fillTargets.set(index, { kind: 'dropped' })
      else pendingFillSources.push(index)
      continue
    }
    if (useUniformRunAsFill) fillTargets.set(index, { kind: 'dropped' })
    const border = oldStrokes[sourceStroke]
    const nextPaint: Paint = { ...cloneValue(border.paint), id: item.id, visible: true }
    strokePaintTargets.set(sourceStroke, { kind: 'fills', index: nextFills.length })
    strokeToFill.set(sourceStroke, nextFills.length)
    nextFills.push(nextPaint)
  }
  // Enabled borders beyond the fill count become additional fill rows.
  for (let cursor = fillCursor; cursor < enabledStrokeIndexes.length; cursor++) {
    const sourceStroke = enabledStrokeIndexes[cursor]
    const border = oldStrokes[sourceStroke]
    const item: Paint = { ...cloneValue(border.paint), id: uid(), visible: true }
    strokePaintTargets.set(sourceStroke, { kind: 'fills', index: nextFills.length })
    nextFills.push(item)
  }

  // Disabled borders keep their geometry and visibility. Enabled fills fill the
  // enabled border slots top-down; any extra fills become new default borders.
  // When uniform covering textRuns.color supplies the visible text fill, promote
  // that visible run color (and its variable binding) onto the stroke instead of
  // the hidden fallback fills[0].
  let strokeCursor = 0
  let uniformRunPlaced = false
  let promotedRunStroke: { index: number; variable: string } | undefined
  for (let index = 0; index < oldStrokes.length; index++) {
    const border = oldStrokes[index]
    if (!effectiveStrokeVisible(border)) {
      strokePaintTargets.set(index, { kind: 'strokes', index: nextStrokes.length })
      strokeGeometryTargets.set(index, { kind: 'strokes', index: nextStrokes.length })
      nextStrokes.push(cloneValue(border))
      continue
    }
    if (useUniformRunAsFill) {
      if (uniformRunPlaced) continue
      const targetIndex = nextStrokes.length
      uniformRunPlaced = true
      strokeGeometryTargets.set(index, { kind: 'strokes', index: targetIndex })
      if (!strokePaintTargets.has(index)) strokePaintTargets.set(index, { kind: 'fills', index: strokeToFill.get(index) ?? 0 })
      const runPaint: Paint = { ...paint(uniformRun.color), id: border.paint.id, visible: true }
      nextStrokes.push({
        ...cloneValue(border),
        visible: true,
        paint: runPaint,
      })
      if (uniformRun.variable) promotedRunStroke = { index: targetIndex, variable: uniformRun.variable }
      continue
    }
    const sourceFill = enabledFillIndexes[strokeCursor++]
    if (sourceFill === undefined) continue
    const targetIndex = nextStrokes.length
    const sourcePaint = oldFills[sourceFill]
    const dropOpacity = sketchMode && isGradientPaint(sourcePaint) &&
      (sourcePaint.opacity !== 1 || node.bindings?.[`fills.${sourceFill}.opacity`] !== undefined)
    fillTargets.set(sourceFill, { kind: 'strokes', index: targetIndex, ...(dropOpacity ? { dropOpacity: true } : {}) })
    strokeGeometryTargets.set(index, { kind: 'strokes', index: targetIndex })
    if (!strokePaintTargets.has(index)) strokePaintTargets.set(index, { kind: 'fills', index: strokeToFill.get(index) ?? 0 })
    nextStrokes.push({
      ...cloneValue(border),
      visible: true,
      paint: paintForBorder(sourcePaint, border.paint.id, sketchMode),
    })
  }
  if (useUniformRunAsFill && !uniformRunPlaced) {
    const base = stroke()
    const targetIndex = nextStrokes.length
    nextStrokes.push({
      ...base,
      paint: { ...paint(uniformRun.color), id: base.paint.id, visible: true },
    })
    if (uniformRun.variable) promotedRunStroke = { index: targetIndex, variable: uniformRun.variable }
  } else {
    for (const sourceFill of pendingFillSources) {
      const base = stroke()
      const sourcePaint = oldFills[sourceFill]
      const dropOpacity = sketchMode && isGradientPaint(sourcePaint) &&
        (sourcePaint.opacity !== 1 || node.bindings?.[`fills.${sourceFill}.opacity`] !== undefined)
      fillTargets.set(sourceFill, { kind: 'strokes', index: nextStrokes.length, ...(dropOpacity ? { dropOpacity: true } : {}) })
      nextStrokes.push({
        ...base,
        paint: paintForBorder(sourcePaint, base.paint.id, sketchMode),
      })
    }
  }

  if (!promotedRunStroke && uniformRun?.variable && enabledFillIndexes.length > 0) {
    const firstFillIndex = enabledFillIndexes[0]
    const firstFillTarget = fillTargets.get(firstFillIndex)
    if (firstFillTarget?.kind === 'strokes' && !node.bindings?.[`fills.${firstFillIndex}.color`]) {
      promotedRunStroke = { index: firstFillTarget.index, variable: uniformRun.variable }
    }
  }

  const hasStrokes = nextStrokes.length > 0
  const hadColoredTextRuns = !!node.textRuns?.some(run => run.color !== undefined)
  remapNodeBindings(node, fillTargets, strokePaintTargets, strokeGeometryTargets, hasStrokes, doc, promotedRunStroke)
  node.fills = nextFills
  node.strokes = nextStrokes
  if (!hasStrokes) delete node.strokeWeights
  const linked = doc ? linkedLayerStyle(doc, node) : undefined
  const preserveSketchSharedStyle =
    !!linked &&
    !node.instance &&
    !node.instanceOrigin &&
    (uiMode === 'sketch' || !!linked.style.strokes?.length || !!linked.style.effects?.length || !!linked.style.sketchCorners)
  if (preserveSketchSharedStyle) {
    if (node.styleRefs?.strokes) delete node.styleRefs.strokes
    node.sketchLayerStyleOverridden = true
    if (doc && doc.schemaVersion < 26) doc.schemaVersion = 26
  } else if (node.styleRefs?.fills || node.styleRefs?.strokes) {
    if (node.styleRefs) {
      delete node.styleRefs.fills
      delete node.styleRefs.strokes
      if (!Object.keys(node.styleRefs).length) delete node.styleRefs
    }
    delete node.sketchLayerStyleOverridden
  }
  const fillsChanged = !equalValue(oldFills, nextFills) || hadColoredTextRuns
  const linkedText = doc && fillsChanged ? linkedTextStyle(doc, node) : undefined
  const textStyleValue = linkedText?.style.value as { includeColor?: boolean; color?: string } | undefined
  const textStyleOwnsFill = !!textStyleValue && textStyleValue.includeColor !== false &&
    typeof textStyleValue.color === 'string' && textStyleValue.color.length > 0
  if (textStyleOwnsFill) {
    if (!node.instance && !node.instanceOrigin && uiMode === 'sketch') {
      node.sketchTextStyleOverridden = true
      if (doc && doc.schemaVersion < 26) doc.schemaVersion = 26
    } else if (node.styleRefs?.textStyle) {
      delete node.styleRefs.textStyle
      if (!Object.keys(node.styleRefs).length) delete node.styleRefs
      delete node.sketchTextStyleOverridden
    }
  }
  if (node.textRuns) {
    for (const run of node.textRuns) delete run.color
  }
}

export function swapSelectionPaints(editor: Editor, rejection: string) {
  if (!commitPendingEdits(editor)) return
  const targets = selectedPaintSwap(editor)
  if (!targets) { editor.notify(rejection); return }
  if (!targets.length) return
  const { locale } = interfacePreference.getSnapshot()
  editor.change(SWAP_PAINTS_LABEL[locale], draft => {
    for (const target of targets) {
      const node = draft.nodes[target.id]
      if (node) swapNodePaints(node, draft)
    }
  })
}

type VisibilityRow = { id: string; visible: boolean; paintVisible?: boolean }
type PaintStack = 'fills' | 'strokes'
const hiddenPaint = new WeakMap<Editor, {
  session: number
  fills: Map<string, VisibilityRow[]>
  strokes: Map<string, VisibilityRow[]>
}>()

/** Each row keeps its own enabled state when the selected stack is restored. */
export function toggleSketchPaintVisibility(editor: Editor, stack: PaintStack) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  const { doc, version, page } = editor.state
  const { uiMode, locale } = interfacePreference.getSnapshot()
  const parents = editor.parentMap(doc)
  if (editor.selectionSplitsLocked() || editor.state.selection.some(id => doc.nodes[id] && isEffectivelyLocked(doc, id, parents))) {
    return
  }
  if (isProtectedPage(doc, page)) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  const topIds = editor.topSelection()
  if (!topIds.length || topIds.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return
  const session = editor.sessionGeneration
  let remembered = hiddenPaint.get(editor)
  if (remembered?.session !== session) {
    remembered = { session, fills: new Map(), strokes: new Map() }
    hiddenPaint.set(editor, remembered)
  }
  const editableRows = (node: DesignNode): readonly (Paint | Stroke)[] => {
    if (stack === 'fills') {
      if (isPlainSketchGroupTintHost(node)) return []
      return node.fills.filter(row => !isTint(row))
    }
    return node.strokes
  }
  const rowEffectivelyVisible = (row: Paint | Stroke): boolean =>
    stack === 'strokes' ? effectiveStrokeVisible(row as Stroke) : row.visible
  const savedRowEffectivelyVisible = (row: VisibilityRow): boolean =>
    stack === 'strokes' ? row.visible && row.paintVisible !== false : row.visible
  const targets = topIds.map(id => doc.nodes[id])
    // In Sketch mode both F and B toggle local paint visibility even when linked
    // to a shared layer style; outside Sketch mode a linked stroke style ref stays excluded.
    .filter((node): node is DesignNode => !!node && editableRows(node).length > 0 && (stack === 'fills' || uiMode === 'sketch' || !node.styleRefs?.[stack]))
  if (!targets.length || targets.some(node => isPaintOverrideDisabled(doc, node.id, parents, stack))) return
  const hide = targets.some(node => editableRows(node).some(rowEffectivelyVisible))
  const changes = new Map<string, VisibilityRow[]>()
  const saved = new Map<string, VisibilityRow[]>()
  for (const node of targets) {
    const rows = editableRows(node)
    if (hide) {
      saved.set(
        node.id,
        rows.map(row => stack === 'strokes'
          ? { id: row.id, visible: row.visible, paintVisible: (row as Stroke).paint.visible }
          : { id: row.id, visible: row.visible }),
      )
      if (!rows.some(rowEffectivelyVisible)) continue
      changes.set(node.id, rows.map(({ id }) => ({ id, visible: false })))
    } else {
      const previous = remembered[stack].get(node.id)
      if (previous && previous.length === rows.length &&
          previous.every(({ id }) => rows.some(row => row.id === id))) {
        if (previous.some(savedRowEffectivelyVisible)) changes.set(node.id, previous)
      } else if (!rows.some(rowEffectivelyVisible)) {
        changes.set(
          node.id,
          rows.map(({ id }) => stack === 'strokes' ? { id, visible: true, paintVisible: true } : { id, visible: true }),
        )
      }
    }
  }
  if (!hide && !changes.size) {
    for (const node of targets) {
      const rows = editableRows(node)
      if (!rows.some(rowEffectivelyVisible)) {
        changes.set(
          node.id,
          rows.map(({ id }) => stack === 'strokes' ? { id, visible: true, paintVisible: true } : { id, visible: true }),
        )
      }
    }
  }
  if (!changes.size) return
  editor.updateProperties([...changes.keys()], (node, draft) => {
    const next = changes.get(node.id)
    if (!next) return
    if (stack === 'fills') {
      for (const row of node.fills) {
        if (isTint(row)) continue
        const state = next.find(({ id }) => id === row.id)
        if (state) row.visible = state.visible
      }
    } else {
      for (const row of node.strokes) {
        const state = next.find(({ id }) => id === row.id)
        if (state) {
          row.visible = state.visible
          if (state.paintVisible !== undefined) row.paint.visible = state.paintVisible
        }
      }
    }
    if (stack === 'strokes' && uiMode === 'sketch' && node.styleRefs?.strokes && !node.instance && !node.instanceOrigin) {
      delete node.styleRefs.strokes
      if (!Object.keys(node.styleRefs).length) delete node.styleRefs
      if (linkedLayerStyle(draft, node)) {
        node.sketchLayerStyleOverridden = true
        if (draft.schemaVersion < 26) draft.schemaVersion = 26
      }
    }
  }, TOGGLE_PAINT_LABELS[hide ? 'hide' : 'restore'][stack][locale])
  if (editor.sessionGeneration !== session || editor.state.version !== version + 1) return
  if (hide) for (const [id, rows] of saved) remembered[stack].set(id, rows)
}
