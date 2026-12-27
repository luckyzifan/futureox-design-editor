import type { Editor } from './engine'
import type { DesignDocument, DesignNode, Paint, Stroke } from './model'
import { paint, stroke } from './model'
import { cloneValue } from './draft'
import { allParents, apply, tryInverse, worldMatrix } from './geometry'
import { gradientOffsetAtLocal } from './canvas-material-handles'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { clearBindingOverride } from './components'
import { interfacePreference } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { isPaintOverrideDisabled } from './node-edit-guards'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'
import { isSketchHotspot } from './sketch-hotspot'
import { clearWholeTextRunColor } from './text'
import { screenToWorld } from './canvas-camera'
import { isSketchInstanceTintPaint, SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'
import type { GradientStopContext, PaintChannel } from './eyedropper-target'

export type SampledVariable = {
  id: string
  name: string
  library?: string
  color: string
  nodeId: string
  path: string
}

const GRADIENT_KINDS = new Set<Paint['kind']>(['linear', 'radial', 'angular', 'diamond'])

function resolvedVariable(system: NonNullable<DesignDocument['designSystem']> | undefined, doc: DesignDocument, nodeId: string, id: string): string | undefined {
  if (!system?.variables[id] || system.variables[id].kind !== 'color') return undefined
  try {
    const value = variableValue(system, id, effectiveVariableModesForNode(doc, nodeId))
    return typeof value === 'string' ? value : undefined
  } catch { return undefined }
}

function variableLibrary(system: NonNullable<DesignDocument['designSystem']> | undefined, variableId: string): string | undefined {
  const variable = system?.variables[variableId]
  if (!system || !variable) return undefined
  for (const [libraryId, library] of Object.entries(system.libraries ?? {})) {
    if (variableId.startsWith(`${libraryId}/`) || variable.collection === libraryId ||
        variable.collection.startsWith(`${libraryId}/`)) return library.name || libraryId
  }
  if (variable.collection.includes('/')) {
    const prefix = variable.collection.split('/')[0]
    return system.libraries?.[prefix]?.name ?? prefix
  }
  return undefined
}

function sourceForPath(doc: DesignDocument, node: DesignNode, path: string, variableId: string | undefined): SampledVariable | undefined {
  if (!variableId) return undefined
  const color = resolvedVariable(doc.designSystem, doc, node.id, variableId)
  const variable = doc.designSystem?.variables[variableId]
  if (color === undefined || !variable) return undefined
  return {
    id: variableId,
    name: variable.name,
    ...(variableLibrary(doc.designSystem, variableId) ? { library: variableLibrary(doc.designSystem, variableId) } : {}),
    color,
    nodeId: node.id,
    path,
  }
}

function paintVariable(doc: DesignDocument, node: DesignNode, prefix: string, paintValue: Paint, local: { x: number; y: number }): SampledVariable | undefined {
  if (!paintValue.visible || paintValue.opacity <= 0) return undefined
  if (paintValue.kind === 'solid') {
    return sourceForPath(doc, node, `${prefix}.color`, node.bindings?.[`${prefix}.color`])
  }
  if (GRADIENT_KINDS.has(paintValue.kind) && paintValue.stops.length) {
    const offset = gradientOffsetAtLocal(node.width, node.height, paintValue.angle, paintValue.kind, paintValue.transform, local)
    let nearest = 0
    let best = Infinity
    paintValue.stops.forEach((stop, index) => {
      const distance = Math.abs(stop.offset - offset)
      if (distance < best - 1e-12) { best = distance; nearest = index }
    })
    const path = `${prefix}.stops.${nearest}.color`
    return sourceForPath(doc, node, path, node.bindings?.[path])
  }
  return undefined
}

function textRunVariable(doc: DesignDocument, node: DesignNode, local: { x: number; y: number }): SampledVariable | undefined {
  if (node.kind !== 'text' || node.textPath || !node.textRuns?.length || !node.bindings) return undefined
  const text = node.text ?? ''
  const fontSize = node.fontSize > 0 ? node.fontSize : 12
  const lineHeight = node.textStyle?.lineHeight && node.textStyle.lineHeight > 0 ? node.textStyle.lineHeight * fontSize : fontSize * 1.2
  const lines = text.split('\n')
  const lineIndex = Math.max(0, Math.min(lines.length - 1, Math.floor(local.y / lineHeight)))
  let offset = 0
  for (let index = 0; index < lineIndex; index++) offset += lines[index].length + 1
  const chars = Math.max(0, Math.floor(local.x / Math.max(1, fontSize * 0.55)))
  offset += Math.min(lines[lineIndex]?.length ?? 0, chars)
  const bound = node.textRuns
    .map((run, index) => ({ run, index }))
    .filter(({ index }) => node.bindings?.[`textRuns.${index}.color`])
  if (!bound.length) return undefined
  const match = bound.find(({ run }) => offset >= run.start && offset < run.end)
  if (match) {
    const path = `textRuns.${match.index}.color`
    return sourceForPath(doc, node, path, node.bindings?.[path])
  }
  if (bound.length === 1) {
    const path = `textRuns.${bound[0].index}.color`
    return sourceForPath(doc, node, path, node.bindings?.[path])
  }
  return undefined
}

function nearStroke(node: DesignNode, strokeValue: Stroke, local: { x: number; y: number }, zoom: number) {
  if (node.kind === 'line' || node.kind === 'vector' || node.network) return true
  if (!Number.isFinite(strokeValue.width) || strokeValue.width <= 0) return false
  const pad = 2 / Math.max(0.0001, zoom)
  let signedDist: number
  if (node.kind === 'ellipse' && node.width > 0 && node.height > 0) {
    const rx = node.width / 2
    const ry = node.height / 2
    const dx = local.x - rx
    const dy = local.y - ry
    const norm = Math.hypot(dx / rx, dy / ry)
    signedDist = norm > 1e-9 ? ((norm - 1) * Math.hypot(dx, dy)) / norm : -Math.min(rx, ry)
  } else {
    const outX = local.x < 0 ? -local.x : local.x > node.width ? local.x - node.width : 0
    const outY = local.y < 0 ? -local.y : local.y > node.height ? local.y - node.height : 0
    if (outX > 0 || outY > 0) {
      signedDist = strokeValue.join === 'miter' ? Math.max(outX, outY) : Math.hypot(outX, outY)
    } else {
      signedDist = -Math.min(local.x, local.y, node.width - local.x, node.height - local.y)
    }
  }
  if (strokeValue.align === 'outside') return signedDist >= -pad && signedDist <= strokeValue.width + pad
  if (strokeValue.align === 'inside') return signedDist >= -(strokeValue.width + pad) && signedDist <= pad
  return Math.abs(signedDist) <= strokeValue.width / 2 + pad
}

/** Collapse selected paint targets onto one concrete paint path, mirroring raw sampling. */
function targetPaintPath(
  node: DesignNode,
  channel: PaintChannel,
): { prefix: string; channel: PaintChannel; index: number } | undefined {
  const strokeOnly = node.kind === 'line'
  if (channel === 'stroke' || strokeOnly) {
    const at = node.strokes.map((s, index) => s.visible && s.paint.visible ? index : -1).filter(index => index >= 0).at(-1) ?? -1
    if (at >= 0) return { prefix: `strokes.${at}.paint`, channel: 'stroke', index: at }
    if (strokeOnly) return undefined
  }
  const fillIndex = node.fills
    .map((p, index) => p.visible && !isSketchInstanceTintPaint(p) ? index : -1)
    .filter(index => index >= 0).at(-1) ?? -1
  if (fillIndex >= 0) return { prefix: `fills.${fillIndex}`, channel: 'fill', index: fillIndex }
  return undefined
}

export function applySampledVariableToNode(
  node: DesignNode,
  variableId: string,
  sampledColor: string,
  channel: PaintChannel,
  stopContext: GradientStopContext | null,
  doc: DesignDocument,
) {
  const variable = doc.designSystem?.variables?.[variableId]
  if (!variable || variable.kind !== 'color') return false
  const parents = allParents(doc)
  if (
    node.kind === 'slice' ||
    node.locked ||
    !node.visible ||
    isEffectivelyLocked(doc, node.id, parents) ||
    isEffectivelyHidden(doc, node.id, parents) ||
    isSketchHotspot(doc, node) ||
    protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null
  ) {
    return false
  }
  const initialTarget = targetPaintPath(node, channel)
  const initialChannel: PaintChannel = initialTarget?.channel ?? (node.kind === 'line' ? 'stroke' : 'fill')
  const initialStack: 'fills' | 'strokes' = initialChannel === 'stroke' ? 'strokes' : 'fills'
  if (isPaintOverrideDisabled(doc, node.id, parents, initialStack)) {
    return false
  }
  if (!initialTarget) {
    if (node.kind === 'line' && node.strokes.length >= 16) return false
    if (node.kind !== 'line' && node.fills.length >= 16) return false
  }
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const fillStyleId = node.styleRefs?.fills
  const fillStyle = fillStyleId ? doc.designSystem?.styles[fillStyleId] : undefined
  const keepSketchLayerStyle =
    sketch &&
    !node.instance &&
    !node.instanceOrigin &&
    !!fillStyleId &&
    (initialStack === 'fills' || (!node.styleRefs?.strokes && fillStyle?.kind === 'paint' && (fillStyle.strokes?.length ?? 0) > 0))
  if (keepSketchLayerStyle) {
    if (!node.sketchLayerStyleOverridden && fillStyle?.kind === 'paint') {
      if (Array.isArray(fillStyle.value) && !node.fills.length) node.fills = cloneValue(fillStyle.value as Paint[])
      if (fillStyle.strokes?.length && !node.styleRefs?.strokes && !node.strokes.length) {
        node.strokes = cloneValue(fillStyle.strokes)
      }
      if (fillStyle.effects?.length && !node.styleRefs?.effects && !node.effects.length) {
        node.effects = cloneValue(fillStyle.effects)
      }
    }
  } else if (node.styleRefs && Object.hasOwn(node.styleRefs, initialStack)) {
    detachSharedStyleFieldInDraft(node, initialStack, doc)
  }
  const target = targetPaintPath(node, channel)
  let resolvedChannel: PaintChannel = target?.channel ?? (node.kind === 'line' ? 'stroke' : 'fill')
  let index = target?.index ?? -1
  let prefix = target?.prefix
  let paintValue: Paint | undefined
  if (target) {
    paintValue = target.channel === 'stroke'
      ? node.strokes[target.index]?.paint
      : node.fills[target.index]
  }
  if (!prefix || !paintValue) {
    // No visible paint row exists: add a solid stroke for lines or a solid fill otherwise.
    if (node.kind === 'line') {
      if (node.strokes.length >= 16) return false
      const added = stroke(sampledColor)
      node.strokes.push(added)
      resolvedChannel = 'stroke'
      index = node.strokes.length - 1
      prefix = `strokes.${index}.paint`
      paintValue = added.paint
    } else {
      if (node.fills.length >= 16) return false
      const added = paint(sampledColor)
      node.fills.push(added)
      resolvedChannel = 'fill'
      index = node.fills.length - 1
      prefix = `fills.${index}`
      paintValue = added
    }
  }
  let path = `${prefix}.color`
  if (GRADIENT_KINDS.has(paintValue.kind) && paintValue.stops.length && stopContext &&
      stopContext.channel === resolvedChannel) {
    const stopIndex = Math.max(0, Math.min(paintValue.stops.length - 1, stopContext.stopIndex))
    paintValue.stops[stopIndex] = { ...paintValue.stops[stopIndex], color: sampledColor }
    if (stopIndex === 0) paintValue.color = sampledColor
    path = `${prefix}.stops.${stopIndex}.color`
  } else {
    if (paintValue.kind !== 'solid') {
      const next: Paint = {
        id: paintValue.id, kind: 'solid', color: sampledColor, opacity: paintValue.opacity,
        visible: paintValue.visible, blend: paintValue.blend, angle: 0, stops: [], fit: 'cover',
      }
      if (resolvedChannel === 'stroke') {
        if (node.strokes[index]) node.strokes[index].paint = next
      } else {
        if (node.fills[index]) node.fills[index] = next
      }
      // Replacing a gradient/non-solid paint with solid clears stops, so any
      // stop-level variable bindings under this paint must be removed while
      // keeping valid solid-paint bindings such as `${prefix}.opacity`.
      if (node.bindings) {
        const opacityKey = `${prefix}.opacity`
        const colorKey = `${prefix}.color`
        for (const key of Object.keys(node.bindings)) {
          if (key.startsWith(`${prefix}.`) && key !== opacityKey && key !== colorKey) {
            delete node.bindings[key]
            clearBindingOverride(doc, node.id, key)
          }
        }
      }
    } else {
      paintValue.color = sampledColor
    }
    path = `${prefix}.color`
  }
  const stack = resolvedChannel === 'stroke' ? 'strokes' : 'fills'
  if (keepSketchLayerStyle && node.styleRefs?.fills) {
    node.sketchLayerStyleOverridden = true
    if (doc.schemaVersion < 26) doc.schemaVersion = 26
  } else if (node.styleRefs && Object.hasOwn(node.styleRefs, stack)) {
    detachSharedStyleFieldInDraft(node, stack, doc)
  }
  node.bindings = { ...(node.bindings ?? {}), [path]: variableId }
  clearBindingOverride(doc, node.id, path)
  if (resolvedChannel === 'fill') clearWholeTextRunColor(node)
  return true
}

function ancestorTint(doc: DesignDocument, node: DesignNode, parents: ReadonlyMap<string, string>): SampledVariable | undefined {
  let current = parents.get(node.id)
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = doc.nodes[current]
    if (!parent) break
    const tintIndex = parent.fills.findIndex((paintValue, index) => {
      if (!paintValue.visible || paintValue.kind !== 'solid') return false
      if (paintValue.id === SKETCH_INSTANCE_TINT_ID) return true
      return parent.kind === 'group' && !parent.booleanOperation && !parent.instance &&
        !!parent.bindings?.[`fills.${index}.color`]
    })
    if (tintIndex >= 0) {
      const path = `fills.${tintIndex}.color`
      const found = sourceForPath(doc, parent, path, parent.bindings?.[path])
      if (found) return found
    }
    current = parents.get(current)
  }
  return undefined
}

/** Find the Color Variable source under a canvas pointer (Sketch eyedropper). */
export function sampleColorVariableAt(editor: Editor, host: HTMLElement, x: number, y: number): SampledVariable | undefined {
  const rect = host.getBoundingClientRect()
  if (!rect.width || !rect.height) return undefined
  const local = { x: x - rect.left, y: y - rect.top }
  if (local.x < 0 || local.y < 0 || local.x > rect.width || local.y > rect.height) return undefined
  const doc = editor.state.doc
  const view = editor.state.view
  const world = screenToWorld(view, local)
  const hitId = editor.hit(world, true, undefined, view.zoom)
  if (!hitId) return undefined
  const node = doc.nodes[hitId]
  if (!node) return undefined
  const parents = editor.parentMap(doc)
  const matrix = tryInverse(worldMatrix(doc, node.id, parents))
  if (!matrix) return undefined
  const point = apply(matrix, world)
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined
  const runSource = textRunVariable(doc, node, point)
  if (runSource) return runSource
  const visibleStrokes = node.strokes
    .map((stroke, index) => ({ stroke, index }))
    .filter(({ stroke }) => stroke.visible && stroke.paint.visible && stroke.paint.opacity > 0)
  for (let i = visibleStrokes.length - 1; i >= 0; i--) {
    const { stroke, index } = visibleStrokes[i]
    if (nearStroke(node, stroke, point, view.zoom)) {
      const found = paintVariable(doc, node, `strokes.${index}.paint`, stroke.paint, point)
      if (found) return found
    }
  }
  for (let index = node.fills.length - 1; index >= 0; index--) {
    const found = paintVariable(doc, node, `fills.${index}`, node.fills[index], point)
    if (found) return found
  }
  for (let i = visibleStrokes.length - 1; i >= 0; i--) {
    const { stroke, index } = visibleStrokes[i]
    const found = paintVariable(doc, node, `strokes.${index}.paint`, stroke.paint, point)
    if (found) return found
  }
  return ancestorTint(doc, node, parents)
}
