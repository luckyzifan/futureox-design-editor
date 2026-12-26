import type { Editor } from './engine'
import type { DesignDocument, DesignNode, Paint } from './model'
import { paint, stroke } from './model'
import { allParents, apply, inverse, worldMatrix } from './geometry'
import { gradientOffsetAtLocal } from './canvas-material-handles'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { clearBindingOverride } from './components'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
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

function nearStroke(node: DesignNode, strokeWidth: number, local: { x: number; y: number }, zoom: number) {
  if (node.kind === 'line' || node.kind === 'vector' || node.network) return true
  if (local.x < 0 || local.y < 0 || local.x > node.width || local.y > node.height) return false
  const distance = Math.min(Math.abs(local.x), Math.abs(local.y), Math.abs(local.x - node.width), Math.abs(local.y - node.height))
  return distance <= strokeWidth / 2 + 2 / Math.max(0.0001, zoom)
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
  const parents = allParents(doc)
  if (
    node.kind === 'slice' ||
    node.locked ||
    isEffectivelyLocked(doc, node.id, parents) ||
    protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null
  ) {
    return false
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
  if (node.styleRefs && Object.hasOwn(node.styleRefs, stack)) {
    delete node.styleRefs[stack]
    if (!Object.keys(node.styleRefs).length) delete node.styleRefs
    if (stack === 'fills') {
      if (interfacePreference.getSnapshot().uiMode === 'sketch') {
        node.sketchLayerStyleOverridden = true
        if (doc.schemaVersion < 26) doc.schemaVersion = 26
      } else {
        delete node.sketchLayerStyleOverridden
      }
    }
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
  let matrix: ReturnType<typeof inverse>
  try { matrix = inverse(worldMatrix(doc, node.id, parents)) } catch { matrix = inverse([1, 0, 0, 1, 0, 0]) }
  const point = apply(matrix, world)
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined
  const runSource = textRunVariable(doc, node, point)
  if (runSource) return runSource
  const visibleStrokes = node.strokes
    .map((stroke, index) => ({ stroke, index }))
    .filter(({ stroke }) => stroke.visible && stroke.paint.visible && stroke.paint.opacity > 0)
  for (let i = visibleStrokes.length - 1; i >= 0; i--) {
    const { stroke, index } = visibleStrokes[i]
    if (nearStroke(node, stroke.width, point, view.zoom)) {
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
