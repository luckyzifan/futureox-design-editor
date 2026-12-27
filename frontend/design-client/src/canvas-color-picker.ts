import { useLayoutEffect, useEffect, useState, useRef, type RefObject } from 'react'
import { contentPlane } from './kernel/content-plane'
import type { Editor } from './engine'
import type { PropertyPreviewLease } from './property-preview'
import { paint, stroke, type DesignDocument, type DesignNode, type Paint } from './model'
import { cloneValue } from './draft'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { displayColorHex, validColor } from './color'
import { commitPendingEdits } from './pending-edits'
import { desktopBridge } from './desktop'
import { clearWholeTextRunColor } from './text'
import { convertEncoded, eyedropperReadout, formatPickerColor, opaqueHexColor, parsePickerColor } from './color-field'
import { rememberedGradientStop, rememberedPaintChannel, sampledPaintChannel, type GradientStopContext, type PaintChannel } from './eyedropper-target'
import { interfacePreference } from './interface-preference'
import { recentColorsStore } from './recent-colors'
import { isEffectivelyLocked } from './layer-lock'
import { allParents, type ParentMap } from './geometry'
import { disabledOverrideFields } from './disabled-override-fields'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { editableOwnsKeyboard, isCompositionKey } from './modal-keyboard'
import { displaySurfaceSpaceCode } from './kernel/display-presentation-plan'
import { applySampledVariableToNode, sampleColorVariableAt, type SampledVariable } from './eyedropper-variables'
import { isSketchInstanceTintPaint } from './sketch-tint-fills'
import { resourceLimits } from './resource-budget'
import { screenToWorld } from './canvas-camera'
import { applySharedStyleInDraft } from './shared-style-apply'
import { rememberLastColorVariable } from './last-color-variable'
import { pendingCanvasColorPickers } from './canvas-color-picker-state'
export { hasCanvasColorPicker } from './canvas-color-picker-state'

const pickerText = (zh: string, en: string) => interfacePreference.getSnapshot().locale === 'en' ? en : zh

const EYEDROPPER_UI_CHROME_SELECTOR = [
  'button', 'input', 'select', 'textarea', 'a',
  '[role="button"]', '[role="menuitem"]', '[role="menu"]', '[role="dialog"]', '[role="alertdialog"]', '[role="toolbar"]',
  '[contenteditable="true"]', '[data-property-preview]',
  '.floating-toolbar', '.canvas-controls', '.canvas-scrollbars', '.canvas-overview',
  '.pencil-controls', '.rich-text-editor', '.canvas-ruler', '.ruler-origin',
  '.guide-properties', '.canvas-panel-toggles',
].join(',')

export function isCanvasColorSampleTarget(host: HTMLElement | null, target: EventTarget | null): boolean {
  if (!host || !(target instanceof Node) || !host.contains(target)) return false
  const element = target instanceof Element ? target : target.parentElement
  if (!element) return true
  return !element.closest(EYEDROPPER_UI_CHROME_SELECTOR)
}

export type SampleColorModel = 'HEX' | 'RGB' | 'HSL' | 'HSB'
export const sampleColorModels: SampleColorModel[] = ['HEX','RGB','HSL','HSB']
export type SampledColorResult = { sRGBHex: string; color?: string }
export type CanvasColorRequestOptions = {
  onPreview?: (color: string) => void
  onCancelPreview?: () => void
}
const HEX6 = /^#[\da-f]{6}$/i
const GRADIENT_KINDS = new Set<Paint['kind']>(['linear', 'radial', 'angular', 'diamond'])

export function isValidSampledColor(color: string): boolean {
  const trimmed = color.trim()
  return HEX6.test(trimmed) || validColor(trimmed, true)
}

export function sampledColorValue(result: SampledColorResult): string {
  return result.color ?? result.sRGBHex
}

function toSampleResult(color: string): SampledColorResult {
  const trimmed = color.trim()
  if (HEX6.test(trimmed)) return { sRGBHex: trimmed }
  const fallbackHex = displayColorHex(trimmed)?.toLowerCase() ?? trimmed
  return { sRGBHex: fallbackHex, color: trimmed }
}

type ScreenPickerBridge = { pickScreenColor?(): Promise<{ status: string; sRGBHex?: string; message?: string }> }

/** Cross-window screen sampling must stay app-owned. Never instantiate the
 * browser/OS native EyeDropper overlay; only an explicit host capability counts. */
export function supportsScreenEyeDropper(): boolean {
  return typeof (desktopBridge() as ScreenPickerBridge | null | undefined)?.pickScreenColor === 'function'
}

export async function requestScreenColor(signal?: AbortSignal): Promise<SampledColorResult> {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  const pick = (desktopBridge() as ScreenPickerBridge | null | undefined)?.pickScreenColor
  if (typeof pick !== 'function') {
    throw new Error(pickerText('当前环境不支持应用内屏幕取色，请在画布内取色', 'In-app screen sampling is unavailable; sample from the canvas instead'))
  }
  const result = await pick()
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  if (result?.status === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
  if (result?.status !== 'ok') {
    throw new Error(result?.message || pickerText('屏幕取色不可用', 'Screen sampling is unavailable'))
  }
  if (typeof result.sRGBHex !== 'string' || !isValidSampledColor(result.sRGBHex)) {
    throw new Error(pickerText('屏幕取色返回的颜色无效', 'Screen sampling returned an invalid color'))
  }
  const normalized = toSampleResult(result.sRGBHex)
  recentColorsStore.record(sampledColorValue(normalized))
  return normalized
}

const models = new WeakMap<Editor, SampleColorModel>()
export function sampleColorLabel(color: string, model: SampleColorModel): string {
  const hex = HEX6.test(color) ? color : (displayColorHex(color) ?? color)
  if (!HEX6.test(hex)) return color
  const rgb = [1,3,5].map(at=>parseInt(hex.slice(at,at+2),16))
  if(model==='HEX')return hex.toUpperCase()
  if(model==='RGB')return `rgb(${rgb.join(', ')})`
  const [r,g,b]=rgb.map(v=>v/255), max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min, light=(max+min)/2
  const hue=d===0?0:((max===r?(g-b)/d:max===g?(b-r)/d+2:(r-g)/d+4)*60+360)%360
  const saturation=model==='HSB'?(max===0?0:d/max):(d===0?0:d/(1-Math.abs(2*light-1)))
  return `${model.toLowerCase()}(${Math.round(hue)}, ${Math.round(saturation*100)}%, ${Math.round((model==='HSB'?max:light)*100)}%)`
}

let nextRequestId = 0
type Request = {
  id: number
  selectionTarget?: boolean
  selectionApplied?: boolean
  session: number; page: string; version: number
  lease?: PropertyPreviewLease
  onPreview?: (color: string) => void
  onCancelPreview?: () => void
  finish: (color?: string) => void
}
const pending = pendingCanvasColorPickers as WeakMap<Editor, Request>
type SelectionTargetOverride = { requestId: number; channel: PaintChannel; stopContext: GradientStopContext | null }
const selectionTargetOverrides = new WeakMap<Editor, SelectionTargetOverride>()
export function cancelCanvasColorPicker(editor: Editor) {
  const active = pending.get(editor)
  active?.onCancelPreview?.()
  active?.finish()
}
function previewCanvasColorFor(editor: Editor, expected: Request | null, color: string) {
  if (!expected || pending.get(editor) !== expected) return
  previewCanvasColor(editor, color)
}
function acceptCanvasColorFor(editor: Editor, expected: Request | null, color: string): boolean {
  if (!expected || pending.get(editor) !== expected) return false
  acceptCanvasColor(editor, color)
  return true
}
function cancelCanvasColorPickerFor(editor: Editor, expected: Request | null): boolean {
  if (!expected || pending.get(editor) !== expected) return false
  cancelCanvasColorPicker(editor)
  return true
}
export function previewCanvasColor(editor: Editor, color: string) {
  if (!isValidSampledColor(color)) return
  const r = pending.get(editor)
  if (!r?.onPreview) return
  if ((r.lease && !editor.isPropertyPreviewCurrent(r.lease)) || r.session !== editor.sessionGeneration || r.page !== editor.state.page || r.version !== editor.state.version) return
  r.onPreview(color)
}
export function acceptCanvasColor(editor: Editor, color: string) {
  if (!isValidSampledColor(color)) throw new Error(pickerText('取样颜色无效', 'Invalid sampled color'))
  const r = pending.get(editor)
  if (!r) return
  if ((r.lease && !editor.isPropertyPreviewCurrent(r.lease)) || r.session !== editor.sessionGeneration || r.page !== editor.state.page || r.version !== editor.state.version) {
    r.onCancelPreview?.()
    r.finish()
    return
  }
  recentColorsStore.record(color)
  r.finish(color)
}

/** A local picker reads the published canvas, not authored fill/stroke data.
 * Screen sampling stays inside the app-owned host preview. */
export function requestCanvasColor(
  editor: Editor,
  signal?: AbortSignal,
  lease?: PropertyPreviewLease,
  options?: CanvasColorRequestOptions,
): Promise<SampledColorResult> {
  if(editor.state.busy||(editor.interactionActive && (!lease || !editor.isPropertyPreviewCurrent(lease))))return Promise.reject(new Error(pickerText('请结束当前操作后取色', 'Finish the current operation before sampling a color')))
  cancelCanvasColorPicker(editor)
  if(signal?.aborted)return Promise.reject(new DOMException('Cancelled','AbortError'))
  return new Promise((resolve,reject)=>{
    const owner:Request={
      id: ++nextRequestId,
      session:editor.sessionGeneration,
      page:editor.state.page,
      version:editor.state.version,
      lease,
      onPreview: options?.onPreview,
      onCancelPreview: options?.onCancelPreview,
      finish(color){
        if(pending.get(editor)!==owner)return
        pending.delete(editor);signal?.removeEventListener('abort',abort)
        const restore=()=>{if(editor.state.tool==='eyedropper'&&editor.sessionGeneration===owner.session&&!pending.has(editor))editor.set({tool:'select'})}
        // Give the consumer its color before tool cleanup aborts its signal.
        if(color){resolve(toSampleResult(color));queueMicrotask(restore)}
        else{restore();reject(new DOMException('Cancelled','AbortError'))}
      },
    }
    const abort=()=>{ owner.onCancelPreview?.(); owner.finish() }
    pending.set(editor,owner);signal?.addEventListener('abort',abort,{once:true})
    editor.set({tool:'eyedropper',message:pickerText('按住拖动或点击画布取色 · 按住 ⇧ 点击应用颜色变量 · Esc 取消', 'Click or drag canvas to sample color · Shift-click to apply a Color Variable · Esc to cancel')})
  })
}

function linkedSketchLayerStyle(node: DesignNode, doc?: DesignDocument) {
  const styleId = node.styleRefs?.fills
  if (!styleId) return undefined
  const style = doc?.designSystem?.styles?.[styleId]
  if (style?.kind === 'paint' && (
    interfacePreference.getSnapshot().uiMode === 'sketch' ||
    (style.strokes?.length ?? 0) > 0 ||
    (style.effects?.length ?? 0) > 0 ||
    !!style.sketchCorners
  )) return style
  return undefined
}

function preservesSketchLayerStyle(node: DesignNode, doc?: DesignDocument): boolean {
  if (!node.styleRefs?.fills) return false
  if (interfacePreference.getSnapshot().uiMode === 'sketch') return true
  return linkedSketchLayerStyle(node, doc) !== undefined
}

/** Apply a sampled color to a node, respecting active stroke channel, gradient
 * stop context, effective locks, protected scopes, disabled overrides, and
 * per-layer fill/stroke resource limits. Returns true if the node changed. */
export function applySampledColorToNode(
  n: DesignNode,
  sampledColor: string,
  channel: PaintChannel,
  stopContext: GradientStopContext | null,
  doc?: DesignDocument,
  parents?: ParentMap,
): boolean {
  if (n.kind === 'slice' || n.locked) return false
  const strokeOnly = n.kind === 'line'
  const useStroke = channel === 'stroke' || strokeOnly
  if (doc) {
    const resolvedParents = parents ?? allParents(doc)
    if (isEffectivelyLocked(doc, n.id, resolvedParents)) return false
    if (protectedNodeReason(doc, n.id, createProtectedNodeScope(doc, resolvedParents)) !== null) return false
    if (isColorOverrideDisabled(doc, n.id, resolvedParents, useStroke, false)) return false
  }
  const keepSketchLayerStyle = preservesSketchLayerStyle(n, doc)
  const sketchStyle = keepSketchLayerStyle ? linkedSketchLayerStyle(n, doc) : undefined
  if (sketchStyle && !n.sketchLayerStyleOverridden) {
    if (Array.isArray(sketchStyle.value)) n.fills = cloneValue(sketchStyle.value as Paint[])
    if (sketchStyle.strokes?.length && !n.styleRefs?.strokes) n.strokes = cloneValue(sketchStyle.strokes)
    if (sketchStyle.effects?.length && !n.styleRefs?.effects) n.effects = cloneValue(sketchStyle.effects)
    if (sketchStyle.bindings && Object.keys(sketchStyle.bindings).length) {
      n.bindings = { ...sketchStyle.bindings, ...(n.bindings ?? {}) }
    }
  }
  const updatePaint = (target: Paint, matchingStop: boolean): { paint: Paint; stopIndex: number | null } => {
    if (GRADIENT_KINDS.has(target.kind) && target.stops.length > 0 && matchingStop) {
      const idx = Math.max(0, Math.min(target.stops.length - 1, stopContext?.stopIndex ?? 0))
      const stops = target.stops.map((stop, at) => at === idx ? { ...stop, color: sampledColor } : stop)
      return { paint: { ...target, stops, color: stops[0]?.color ?? sampledColor }, stopIndex: idx }
    }
    // A sampled solid replaces the entire material. Keeping image, tile,
    // adjustment, mesh or video fields made validation reject the edit while
    // the UI still announced success.
    return {
      paint: {
        id: target.id, kind: 'solid', color: sampledColor, opacity: target.opacity,
        visible: target.visible, blend: target.blend, angle: 0, stops: [], fit: 'cover',
      },
      stopIndex: null,
    }
  }
  const detach = (prefix: string, styleKey: string, stopIndex: number | null) => {
    if (n.bindings) {
      for (const key of Object.keys(n.bindings)) {
        if (stopIndex !== null) {
          if (key === `${prefix}.stops.${stopIndex}.color`) delete n.bindings[key]
        } else if (key === prefix || key === `${prefix}.color` || key.startsWith(`${prefix}.stops.`)) {
          delete n.bindings[key]
        }
      }
      if (!Object.keys(n.bindings).length) delete n.bindings
    }
    if (n.styleRefs) {
      if (keepSketchLayerStyle) {
        if (styleKey === 'strokes') delete n.styleRefs.strokes
        n.sketchLayerStyleOverridden = true
        if (doc && doc.schemaVersion < 26) doc.schemaVersion = 26
      } else {
        delete n.styleRefs[styleKey]
        if (styleKey === 'fills') delete n.sketchLayerStyleOverridden
      }
      if (!Object.keys(n.styleRefs).length) delete n.styleRefs
    }
  }
  const maxPerLayer = resourceLimits().maxFillsPerLayer
  // Explicit stroke channel and stroke-only lines never fall through to fills.
  if (useStroke) {
    const visibleStrokeAt = n.strokes.map((s, index) => s.visible && s.paint.visible ? index : -1)
      .filter(index => index >= 0).at(-1) ?? -1
    const strokeAt = visibleStrokeAt >= 0 ? visibleStrokeAt : (n.strokes.length > 0 ? 0 : -1)
    if (strokeAt >= 0) {
      const target = n.strokes[strokeAt].paint
      const matchingStop = !!stopContext && stopContext.channel === 'stroke'
      const updated = updatePaint(target, matchingStop)
      n.strokes[strokeAt].paint = updated.paint
      detach(`strokes.${strokeAt}.paint`, 'strokes', updated.stopIndex)
      return true
    }
    if (n.strokes.length >= maxPerLayer) return false
    n.strokes.push(stroke(sampledColor))
    detach(`strokes.${n.strokes.length - 1}.paint`, 'strokes', null)
    return true
  }
  // Paint order runs bottom to top; the visible colour is the last fill.
  // Skip Sketch's container tint placeholder so eyedropper edits real fills.
  const at = n.fills.map((p, index) => p.visible && !isSketchInstanceTintPaint(p) ? index : -1).filter(index => index >= 0).at(-1) ?? -1
  let stopIndex: number | null = null
  if (at < 0) {
    if (n.fills.length >= maxPerLayer) return false
    n.fills.push(paint(sampledColor))
  } else {
    const matchingStop = !!stopContext && stopContext.channel === 'fill'
    const updated = updatePaint(n.fills[at], matchingStop)
    n.fills[at] = updated.paint
    stopIndex = updated.stopIndex
  }
  const fillIndex = at < 0 ? n.fills.length - 1 : at
  detach(`fills.${fillIndex}`, 'fills', stopIndex)
  clearWholeTextRunColor(n)
  return true
}

export type FigmaColorReference = {
  variableId?: string
  styleId?: string
  channel: PaintChannel
}

function validColorVariable(editor: Editor, variableId: string | undefined) {
  if (!variableId) return undefined
  const variable = editor.state.doc.designSystem?.variables?.[variableId]
  return variable?.kind === 'color' ? variableId : undefined
}

function validPaintStyle(editor: Editor, styleId: string | undefined) {
  if (!styleId) return undefined
  const style = editor.state.doc.designSystem?.styles?.[styleId]
  return style?.kind === 'paint' ? styleId : undefined
}

function gradientStopColorVariable(
  editor: Editor,
  bindings: Record<string, string>,
  prefix: string,
  paintValue: Paint,
): string | undefined {
  if (!GRADIENT_KINDS.has(paintValue.kind) || !paintValue.stops.length) return undefined
  for (let i = 0; i < paintValue.stops.length; i++) {
    const variableId = validColorVariable(editor, bindings[`${prefix}.stops.${i}.color`])
    if (variableId) return variableId
  }
  return undefined
}

/** Resolve the color variable or paint style actually used by a sampled layer.
 * Shift+click in Figma applies this reference to the selected layer instead of
 * flattening it to a raw HEX value (#6098). */
export function figmaEyedropperReferenceForNode(editor: Editor, nodeId: string): FigmaColorReference | null {
  const node = editor.state.doc.nodes[nodeId]
  if (!node || node.kind === 'slice') return null
  const bindings = node.bindings ?? {}
  if (node.kind === 'text' && node.textRuns?.length) {
    const textLen = node.text?.length ?? 0
    let fallbackVar: string | undefined
    for (let i = 0; i < node.textRuns.length; i++) {
      const run = node.textRuns[i]
      if (run.end <= run.start) continue
      const variableId = validColorVariable(editor, bindings[`textRuns.${i}.color`])
      if (!variableId) continue
      if (textLen > 0 && run.start <= 0 && run.end >= textLen) return { variableId, channel: 'fill' }
      fallbackVar ??= variableId
    }
    if (fallbackVar) return { variableId: fallbackVar, channel: 'fill' }
  }
  const fillIndex = node.fills
    .map((paint, index) => paint.visible && !isSketchInstanceTintPaint(paint) ? index : -1)
    .filter(index => index >= 0)
    .at(-1)
  if (fillIndex !== undefined) {
    const fillPaint = node.fills[fillIndex]
    const variableId =
      validColorVariable(editor, bindings[`fills.${fillIndex}.color`] ?? bindings[`fills.${fillIndex}`]) ??
      gradientStopColorVariable(editor, bindings, `fills.${fillIndex}`, fillPaint)
    if (variableId) return { variableId, channel: 'fill' }
    if (!node.sketchLayerStyleOverridden) {
      const styleId = validPaintStyle(editor, node.styleRefs?.fills)
      if (styleId) return { styleId, channel: 'fill' }
    }
  }
  const strokeIndex = node.strokes.map((stroke, index) => stroke.visible && stroke.paint.visible ? index : -1).filter(index => index >= 0).at(-1)
  if (strokeIndex !== undefined) {
    const strokePaint = node.strokes[strokeIndex].paint
    const variableId =
      validColorVariable(editor, bindings[`strokes.${strokeIndex}.paint.color`] ?? bindings[`strokes.${strokeIndex}.paint`] ?? bindings[`strokes.${strokeIndex}`]) ??
      gradientStopColorVariable(editor, bindings, `strokes.${strokeIndex}.paint`, strokePaint)
    if (variableId) return { variableId, channel: 'stroke' }
    const styleId = validPaintStyle(editor, node.styleRefs?.strokes)
    if (styleId) return { styleId, channel: 'stroke' }
  }
  return null
}

function figmaHitNodeAtClient(editor: Editor, host: HTMLElement, clientX: number, clientY: number): string | null {
  const rect = host.getBoundingClientRect()
  if (clientX < rect.left || clientY < rect.top || clientX >= rect.right || clientY >= rect.bottom) return null
  const view = editor.flushPendingView()
  const world = screenToWorld(view, { x: clientX - rect.left, y: clientY - rect.top })
  return editor.hit(world, true, undefined, view.zoom)
}

function resolvedColorVariableValue(doc: DesignDocument, nodeId: string, variableId: string): string | undefined {
  const sys = doc.designSystem
  if (!sys?.variables?.[variableId] || sys.variables[variableId].kind !== 'color') return undefined
  try {
    const resolved = variableValue(sys, variableId, effectiveVariableModesForNode(doc, nodeId))
    return typeof resolved === 'string' ? resolved : undefined
  } catch {
    return undefined
  }
}

function replacePaintWithSolid(target: Paint, color: string): Paint {
  if (target.kind === 'solid') return { ...target, color }
  return {
    id: target.id, kind: 'solid', color, opacity: target.opacity,
    visible: target.visible, blend: target.blend, angle: 0, stops: [], fit: 'cover',
  }
}

function clearRowColorBindings(node: DesignNode, prefix: string): void {
  if (!node.bindings) return
  for (const key of Object.keys(node.bindings)) {
    if (key === prefix || key === `${prefix}.color` || key.startsWith(`${prefix}.stops.`)) {
      delete node.bindings[key]
    }
  }
}

function isColorOverrideDisabled(
  doc: DesignDocument,
  id: string,
  parents: ParentMap,
  useStroke: boolean,
  isStyle: boolean,
): boolean {
  const node = doc.nodes[id]
  if (!node?.instanceOrigin) return false
  const disabled = disabledOverrideFields(doc, id, parents)
  if (disabled) {
    if (isStyle) {
      if (disabled.has('layerStyle') || disabled.has(useStroke ? 'strokes' : 'fills')) return true
    } else if (useStroke) {
      if (disabled.has('strokes') || disabled.has('fillColor')) return true
    } else if (disabled.has('fillColor') || disabled.has('fills')) {
      return true
    }
  }
  let cursor: DesignNode | undefined = node
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const owner: DesignNode | undefined = doc.nodes[cursor.instanceOrigin.owner]
    const source: DesignNode | undefined = owner?.instance ? doc.nodes[owner.instance.componentId] : undefined
    const disabledKeys = source?.component?.disabledOverrides
    if (disabledKeys?.length) {
      const { key, source: sourceId } = cursor.instanceOrigin
      if (disabledKeys.includes(key) || (sourceId && disabledKeys.includes(sourceId))) return true
    }
    cursor = owner
  }
  return false
}

export function bindFigmaColorReference(editor: Editor, ids: readonly string[], reference: FigmaColorReference): number {
  let applied = 0
  editor.change('吸管绑定颜色', draft => {
    const parents = allParents(draft)
    const protectedScope = createProtectedNodeScope(draft, parents)
    for (const id of ids) {
      const node = draft.nodes[id]
      if (!node || node.kind === 'slice' || isEffectivelyLocked(draft, id, parents) || protectedNodeReason(draft, id, protectedScope) !== null) continue
      const strokeOnly = node.kind === 'line'
      const useStroke = reference.channel === 'stroke' || strokeOnly
      if (reference.variableId) {
        if (isColorOverrideDisabled(draft, id, parents, useStroke, false)) continue
        const variable = draft.designSystem?.variables?.[reference.variableId]
        if (!variable || variable.kind !== 'color') continue
        const resolvedColor = resolvedColorVariableValue(draft, id, reference.variableId) ?? '#000000'
        if (useStroke) {
          const sketchStyle = linkedSketchLayerStyle(node, draft)
          if (sketchStyle && !node.sketchLayerStyleOverridden && sketchStyle.strokes?.length) {
            if (Array.isArray(sketchStyle.value)) node.fills = cloneValue(sketchStyle.value as Paint[])
            if (!node.styleRefs?.strokes) node.strokes = cloneValue(sketchStyle.strokes)
            if (sketchStyle.effects?.length && !node.styleRefs?.effects) node.effects = cloneValue(sketchStyle.effects)
          }
          let index = node.strokes.map((s, at) => s.visible && s.paint.visible ? at : -1).filter(at => at >= 0).at(-1) ?? -1
          if (index < 0) {
            if (node.strokes.length > 0) index = 0
            else if (node.strokes.length < resourceLimits().maxFillsPerLayer) {
              node.strokes.push(stroke(resolvedColor))
              index = node.strokes.length - 1
            } else continue
          }
          const prefix = `strokes.${index}.paint`
          node.strokes[index].paint = replacePaintWithSolid(node.strokes[index].paint, resolvedColor)
          clearRowColorBindings(node, prefix)
          node.bindings = { ...node.bindings, [`${prefix}.color`]: reference.variableId }
          if (node.styleRefs?.strokes) {
            delete node.styleRefs.strokes
            if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          }
          if (sketchStyle?.strokes?.length) {
            node.sketchLayerStyleOverridden = true
            if (draft.schemaVersion < 26) draft.schemaVersion = 26
          }
        } else {
          const keepSketchLayerStyle = preservesSketchLayerStyle(node, draft)
          const sketchStyle = keepSketchLayerStyle ? linkedSketchLayerStyle(node, draft) : undefined
          if (sketchStyle && !node.sketchLayerStyleOverridden) {
            if (Array.isArray(sketchStyle.value)) node.fills = cloneValue(sketchStyle.value as Paint[])
            if (sketchStyle.strokes?.length && !node.styleRefs?.strokes) node.strokes = cloneValue(sketchStyle.strokes)
            if (sketchStyle.effects?.length && !node.styleRefs?.effects) node.effects = cloneValue(sketchStyle.effects)
            if (sketchStyle.bindings && Object.keys(sketchStyle.bindings).length) {
              node.bindings = { ...sketchStyle.bindings, ...(node.bindings ?? {}) }
            }
          }
          let index = node.fills.map((p, at) => p.visible && !isSketchInstanceTintPaint(p) ? at : -1).filter(at => at >= 0).at(-1) ?? -1
          if (index < 0) {
            if (node.fills.length >= resourceLimits().maxFillsPerLayer) continue
            node.fills.push(paint(resolvedColor))
            index = node.fills.length - 1
          } else {
            node.fills[index] = replacePaintWithSolid(node.fills[index], resolvedColor)
          }
          const prefix = `fills.${index}`
          clearRowColorBindings(node, prefix)
          node.bindings = { ...node.bindings, [`${prefix}.color`]: reference.variableId }
          if (node.styleRefs?.fills) {
            if (keepSketchLayerStyle) {
              node.sketchLayerStyleOverridden = true
              if (draft.schemaVersion < 26) draft.schemaVersion = 26
            } else {
              delete node.styleRefs.fills
              delete node.sketchLayerStyleOverridden
              if (!Object.keys(node.styleRefs).length) delete node.styleRefs
            }
          }
          clearWholeTextRunColor(node)
        }
        applied++
      } else if (reference.styleId) {
        if (isColorOverrideDisabled(draft, id, parents, useStroke, true)) continue
        if (applySharedStyleInDraft(draft, id, useStroke ? 'strokes' : 'fills', reference.styleId)) {
          if (!useStroke) clearWholeTextRunColor(node)
          applied++
        }
      }
    }
  })
  return applied
}

export function previewSampledColorOnSelection(
  editor: Editor,
  ids: readonly string[],
  color: string,
  channel: PaintChannel,
  stopContext: GradientStopContext | null,
) {
  const patches: Record<string, Partial<DesignNode>> = {}
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  for (const id of ids) {
    const existing = doc.nodes[id]
    if (!existing || existing.kind === 'slice' || isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null) continue
    const useStroke = channel === 'stroke' || existing.kind === 'line'
    if (isColorOverrideDisabled(doc, id, parents, useStroke, false)) continue
    const clone = structuredClone(existing)
    if (!applySampledColorToNode(clone, color, channel, stopContext, doc, parents)) continue
    patches[id] = {
      fills: clone.fills,
      strokes: clone.strokes,
      effects: clone.effects,
      textRuns: clone.textRuns,
      bindings: clone.bindings,
      styleRefs: clone.styleRefs,
      sketchLayerStyleOverridden: clone.sketchLayerStyleOverridden,
    }
  }
  if (Object.keys(patches).length) editor.preview(patches)
}

export type PickSelectionColorOptions = {
  channel?: PaintChannel
  stopContext?: GradientStopContext | null
}

/** Resolve selected containers to paint leaves. Figma paints a group's leaves,
 * not the group itself: a group fill is a Sketch Tint that would recolor every
 * child through one material. Eyedropper click, drag, and screen picks share
 * this target resolution so drag cannot paint the container after a click. */
export function samplePaintTargetIds(editor: Editor, ids: readonly string[] = editor.topSelection(true)): string[] {
  const paintTargets = new Set<string>()
  const seen = new Set<string>()
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  const collect = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || node.kind === 'slice' || isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null) return
    if (node.kind === 'group' && node.children.length) {
      for (const child of node.children) collect(child)
      return
    }
    paintTargets.add(id)
  }
  for (const id of ids) collect(id)
  return [...paintTargets]
}

function sampledColorBlockReason(editor: Editor, ids: readonly string[]): 'locked' | 'unsupported' {
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  let unsupported = false
  const blockedBy = (id: string): 'locked' | null => {
    const node = doc.nodes[id]
    if (!node) return null
    if (isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null) return 'locked'
    if (node.kind === 'slice') {
      unsupported = true
      return null
    }
    if (node.kind === 'group') {
      for (const child of node.children) {
        const reason = blockedBy(child)
        if (reason) return reason
      }
    }
    return null
  }
  for (const id of ids) {
    const reason = blockedBy(id)
    if (reason) return reason
  }
  return unsupported ? 'unsupported' : 'locked'
}

function sampledColorDisplayText(color: string, model: SampleColorModel): string {
  if (parsePickerColor(color)?.space === 'display-p3') {
    if (model === 'HEX') return color
    const hex = opaqueHexColor(color)
    return hex ? eyedropperReadout(hex, model) : color
  }
  return model === 'HEX' ? color.toUpperCase() : eyedropperReadout(color, model)
}

export async function pickSelectionColor(editor: Editor, signal?: AbortSignal, options?: PickSelectionColorOptions) {
  if(!commitPendingEdits(editor))return
  const session=editor.sessionGeneration,version=editor.state.version,page=editor.state.page,
    ids=editor.topSelection(true),hasSelection=editor.state.selection.length>0,selection=editor.state.selection.join(',')
  if (hasSelection && (editor.readOnly || isProtectedPage(editor.state.doc, page))) {
    editor.notify(pickerText('当前文档为只读模式，无法修改图层颜色', 'Read-only document cannot be modified with the eyedropper'), { key: 'eyedropperReadOnly' })
    return
  }
  const requestPromise = requestCanvasColor(editor, signal)
  const owner = pending.get(editor)
  if (owner) owner.selectionTarget = true
  const requestId = owner?.id
  const result = await requestPromise
  const override = selectionTargetOverrides.get(editor)
  const claimed = override && override.requestId === requestId ? override : undefined
  if (override && override.requestId === requestId) selectionTargetOverrides.delete(editor)
  // A pointer-drag preview already wrote and committed the edit. Resolve
  // the pending caller without applying the same color a second time.
  if (owner?.selectionApplied) return
  const picked = sampledColorValue(result)
  if(signal?.aborted||session!==editor.sessionGeneration||version!==editor.state.version||page!==editor.state.page||selection!==editor.state.selection.join(','))return
  const channel = claimed?.channel ?? options?.channel ?? rememberedPaintChannel(editor)
  const stopContext = claimed
    ? claimed.stopContext
    : options?.stopContext !== undefined ? options.stopContext : rememberedGradientStop(editor)
  if (!hasSelection) {
    const text = sampledColorDisplayText(picked, models.get(editor) || 'HEX'), clipboard = desktopBridge()?.clipboard
    if(clipboard){const writeResult=await clipboard.write({text});if(writeResult.status!=='ok')throw new Error(writeResult.status==='cancelled'?pickerText('复制颜色已取消', 'Color copy cancelled'):writeResult.message)}
    else if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text)
    else throw new Error(pickerText('当前环境不能写入剪贴板', 'Clipboard write is unavailable in this environment'))
    recentColorsStore.record(picked)
    if(session===editor.sessionGeneration&&page===editor.state.page)editor.notify(pickerText(`已复制 ${text}`, `Copied ${text}`))
    return
  }
  if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) {
    editor.notify(pickerText('当前文档为只读模式，无法修改图层颜色', 'Read-only document cannot be modified with the eyedropper'), { key: 'eyedropperReadOnly' })
    return
  }
  const paintTargets = samplePaintTargetIds(editor, ids)
  if (!paintTargets.length) {
    if (sampledColorBlockReason(editor, ids) === 'locked')
      editor.notify(pickerText('锁定图层不能被吸管修改', 'Locked layers cannot be changed with the eyedropper'), { key: 'eyedropperLockedTarget' })
    else
      editor.notify(pickerText('所选图层不支持吸管取色', 'The selected layer cannot receive an eyedropper color'), { key: 'eyedropperUnsupportedTarget' })
    return
  }
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const eligibleTargets = paintTargets.filter(id => {
    const targetNode = doc.nodes[id]
    if (!targetNode) return false
    const useStroke = channel === 'stroke' || targetNode.kind === 'line'
    return !isColorOverrideDisabled(doc, id, parents, useStroke, false)
  })
  if (!eligibleTargets.length) {
    editor.notify(pickerText('所选实例子层已禁用颜色覆盖', 'Color overrides are disabled on the selected instance layer'), { key: 'eyedropperUnsupportedTarget' })
    return
  }
  let appliedCount = 0
  let draftParents: ParentMap | undefined
  editor.updateProperties(eligibleTargets, (n, document) => {
    draftParents ??= allParents(document)
    if (applySampledColorToNode(n, picked, channel, stopContext, document, draftParents)) appliedCount += 1
  }, '画布取色')
  if (appliedCount === 0) {
    editor.notify(pickerText('所选图层已达到填充或描边上限，无法继续添加', 'Selected layer reached the fill or stroke limit'), { key: 'eyedropperUnsupportedTarget' })
    return
  }
  recentColorsStore.record(picked)
  const displayPicked = HEX6.test(picked) ? picked.toUpperCase() : picked
  editor.notify(pickerText(`已取样 ${displayPicked}`, `Sampled ${displayPicked}`))
}

function visible(element: HTMLElement) {
  for(let n:HTMLElement|null=element;n;n=n.parentElement){const s=getComputedStyle(n);if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false}
  return true
}
type ReadbackSpace = 'srgb' | 'display-p3'
type ReadbackSlot = { context: CanvasRenderingContext2D; colorSpace: ReadbackSpace }
const gpuReadback = new WeakMap<HTMLCanvasElement, ReadbackSlot>()
const gpuReadbackP3 = new WeakMap<HTMLCanvasElement, ReadbackSlot>()
const gridReadback = new WeakMap<HTMLCanvasElement, ReadbackSlot>()
const gridReadbackP3 = new WeakMap<HTMLCanvasElement, ReadbackSlot>()
type Backdrop = { rgb: [number, number, number]; a: number }
function backdropLayers(canvas: HTMLCanvasElement): Backdrop[] {
  const layers: Backdrop[] = []
  for (let node: HTMLElement | null = canvas; node; node = node.parentElement) {
    const match = getComputedStyle(node).backgroundColor.match(/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/)
    if (!match) continue
    layers.push({ rgb: [Number(match[1]), Number(match[2]), Number(match[3])], a: match[4] === undefined ? 1 : Number(match[4]) })
  }
  return layers
}
function compositeRgb(pixel: ArrayLike<number>, layers: readonly Backdrop[], offset = 0): [number, number, number] {
  const alphaByte = pixel[offset + 3] ?? 255
  let alpha = alphaByte / 255
  let r = (pixel[offset] ?? 0) * alpha
  let g = (pixel[offset + 1] ?? 0) * alpha
  let b = (pixel[offset + 2] ?? 0) * alpha
  for (const layer of layers) {
    if (alpha >= 1) break
    const weight = (1 - alpha) * layer.a
    r += layer.rgb[0] * weight
    g += layer.rgb[1] * weight
    b += layer.rgb[2] * weight
    alpha += weight
  }
  const backdrop = 255 * (1 - alpha)
  return [
    Math.max(0, Math.min(255, r + backdrop)),
    Math.max(0, Math.min(255, g + backdrop)),
    Math.max(0, Math.min(255, b + backdrop)),
  ]
}
function compositeDisplayP3(pixel: ArrayLike<number>, layers: readonly Backdrop[], offset = 0): [number, number, number] {
  const alphaByte = pixel[offset + 3] ?? 255
  let alpha = alphaByte / 255
  let r = ((pixel[offset] ?? 0) / 255) * alpha
  let g = ((pixel[offset + 1] ?? 0) / 255) * alpha
  let b = ((pixel[offset + 2] ?? 0) / 255) * alpha
  for (const layer of layers) {
    if (alpha >= 1) break
    const weight = (1 - alpha) * layer.a
    const p3Layer = convertEncoded([layer.rgb[0] / 255, layer.rgb[1] / 255, layer.rgb[2] / 255], 'srgb', 'display-p3')
    r += p3Layer[0] * weight
    g += p3Layer[1] * weight
    b += p3Layer[2] * weight
    alpha += weight
  }
  const backdrop = 1 - alpha
  return [
    Math.max(0, Math.min(1, r + backdrop)),
    Math.max(0, Math.min(1, g + backdrop)),
    Math.max(0, Math.min(1, b + backdrop)),
  ]
}
const HEX_BYTE = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'))
const hexByte = (value: number) => {
  const rounded = Math.round(value)
  return rounded >= 0 && rounded <= 255 ? (HEX_BYTE[rounded] ?? '00') : rounded.toString(16).padStart(2, '0')
}
function compositeHex(pixel: ArrayLike<number>, layers: readonly Backdrop[], offset = 0) {
  const rgb = compositeRgb(pixel, layers, offset)
  return '#' + hexByte(rgb[0]) + hexByte(rgb[1]) + hexByte(rgb[2])
}
function surfaceDatasetColorSpace(
  canvas: HTMLCanvasElement,
  reader?: ReturnType<typeof contentPlane>,
): ReadbackSpace {
  if (reader?.colorSpace === 'display-p3') return 'display-p3'
  if (reader?.colorSpace === 'srgb') return 'srgb'
  if (canvas.dataset.colorSpace === 'display-p3') return 'display-p3'
  if (canvas.dataset.colorSpace === 'srgb') return 'srgb'
  if (
    canvas.dataset.displaySurfaceSpace === String(displaySurfaceSpaceCode['display-p3']) &&
    canvas.dataset.displaySurfaceFallback !== '1'
  ) {
    return 'display-p3'
  }
  return 'srgb'
}

function detectColorSpace(
  canvas: HTMLCanvasElement,
  context?: CanvasRenderingContext2D | null,
  imageData?: { colorSpace?: string } | null,
): ReadbackSpace {
  if (imageData?.colorSpace === 'display-p3') return 'display-p3'
  if (imageData?.colorSpace === 'srgb') return 'srgb'
  const attrs = typeof context?.getContextAttributes === 'function' ? context.getContextAttributes() : undefined
  if (attrs?.colorSpace === 'display-p3') return 'display-p3'
  if (attrs?.colorSpace === 'srgb') return 'srgb'
  return surfaceDatasetColorSpace(canvas)
}
function getImageDataInSpace(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  preferredSpace: ReadbackSpace,
): { data: Uint8ClampedArray; colorSpace?: string } {
  if (preferredSpace === 'display-p3') {
    try {
      return (context.getImageData as (
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        settings?: { colorSpace?: ReadbackSpace },
      ) => ImageData)(x, y, width, height, { colorSpace: 'display-p3' })
    } catch (error) {
      void error
    }
  }
  return context.getImageData(x, y, width, height)
}
function createReadbackContext(
  width: number,
  height: number,
  preferredSpace: ReadbackSpace,
): ReadbackSlot | null {
  const copy = document.createElement('canvas')
  copy.width = width
  copy.height = height
  if (preferredSpace === 'display-p3') {
    let p3Context: CanvasRenderingContext2D | null = null
    try {
      p3Context = copy.getContext('2d', { willReadFrequently: true, colorSpace: 'display-p3' })
    } catch (error) {
      void error
      p3Context = null
    }
    if (p3Context) {
      const attrs = typeof p3Context.getContextAttributes === 'function' ? p3Context.getContextAttributes() : undefined
      const honored: ReadbackSpace = attrs?.colorSpace === 'display-p3' ? 'display-p3' : 'srgb'
      return { context: p3Context, colorSpace: honored }
    }
  }
  const srgbContext = copy.getContext('2d', { willReadFrequently: true })
  return srgbContext ? { context: srgbContext, colorSpace: 'srgb' } : null
}
function acquireReadbackSlot(
  cache: WeakMap<HTMLCanvasElement, ReadbackSlot>,
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  preferredSpace: ReadbackSpace,
): ReadbackSlot | null {
  let slot = cache.get(canvas) ?? null
  if (!slot || slot.context.canvas.width < width || slot.context.canvas.height < height) {
    slot = createReadbackContext(width, height, preferredSpace)
    if (slot) cache.set(canvas, slot)
  }
  return slot
}
function pixelColorFromLayers(
  pixel: ArrayLike<number>,
  layers: readonly Backdrop[],
  documentSpace: string | undefined,
  pixelSpace: ReadbackSpace,
  offset = 0,
): string {
  if (documentSpace === 'display-p3') {
    if (pixelSpace === 'display-p3') {
      const p3 = compositeDisplayP3(pixel, layers, offset)
      return formatPickerColor('display-p3', p3, 'full', undefined, 'display-p3')
    }
    const rgb = compositeRgb(pixel, layers, offset)
    // sRGB-encoded 2D readback buffers convert to Display P3 primaries instead
    // of mislabeling sRGB bytes as wide-gamut P3 (#6757).
    const p3 = convertEncoded([rgb[0] / 255, rgb[1] / 255, rgb[2] / 255], 'srgb', 'display-p3')
    return formatPickerColor('display-p3', p3, 'full', undefined, 'display-p3')
  }
  if (pixelSpace === 'display-p3') {
    const p3 = compositeDisplayP3(pixel, layers, offset)
    const srgb = convertEncoded(p3, 'display-p3', 'srgb')
    return '#' +
      hexByte(Math.max(0, Math.min(255, srgb[0] * 255))) +
      hexByte(Math.max(0, Math.min(255, srgb[1] * 255))) +
      hexByte(Math.max(0, Math.min(255, srgb[2] * 255)))
  }
  return compositeHex(pixel, layers, offset)
}
function pixelColor(
  pixel: ArrayLike<number>,
  canvas: HTMLCanvasElement,
  documentSpace?: string,
  pixelSpace: ReadbackSpace = 'srgb',
) {
  return pixelColorFromLayers(pixel, backdropLayers(canvas), documentSpace, pixelSpace, 0)
}
export const LOUPE_SPAN = 9
export const LOUPE_SPAN_STORAGE_KEY = 'forma.eyedropper.loupe-span.v1'
const MIN_LOUPE_SPAN = 3
const MAX_LOUPE_SPAN = 21
function normalizeLoupeSpan(value: number) {
  if (!Number.isFinite(value)) return LOUPE_SPAN
  const rounded = Math.round(value)
  const clamped = Math.max(MIN_LOUPE_SPAN, Math.min(MAX_LOUPE_SPAN, rounded))
  return clamped % 2 === 0 ? (clamped < MAX_LOUPE_SPAN ? clamped + 1 : clamped - 1) : clamped
}
export function readLoupeSpan(): number {
  try {
    if (typeof localStorage === 'undefined') return LOUPE_SPAN
    const raw = localStorage.getItem(LOUPE_SPAN_STORAGE_KEY)
    return raw ? normalizeLoupeSpan(Number(raw)) : LOUPE_SPAN
  } catch { return LOUPE_SPAN }
}
export function rememberLoupeSpan(span: number): number {
  const normalized = normalizeLoupeSpan(span)
  try { localStorage.setItem(LOUPE_SPAN_STORAGE_KEY, String(normalized)) } catch (error) { void error }
  return normalized
}
function locatePublished(host: HTMLElement, x: number, y: number) {
  const viewport = host.getBoundingClientRect()
  if (x < viewport.left || y < viewport.top || x >= viewport.right || y >= viewport.bottom) return null
  for (const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()) {
    const rect = canvas.getBoundingClientRect()
    if (!canvas.width || !canvas.height || !rect.width || !rect.height || x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom || !visible(canvas)) continue
    return {
      canvas,
      rect,
      ix: Math.min(canvas.width - 1, Math.max(0, Math.floor((x - rect.left) * canvas.width / rect.width))),
      iy: Math.min(canvas.height - 1, Math.max(0, Math.floor((y - rect.top) * canvas.height / rect.height))),
    }
  }
  return undefined
}
function readDeviceBlock(
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
  width: number,
  height: number,
  documentSpace?: string,
): { data: Uint8ClampedArray; colorSpace: ReadbackSpace } {
  const out = new Uint8ClampedArray(width * height * 4)
  const x0 = Math.max(0, x), y0 = Math.max(0, y)
  const x1 = Math.min(canvas.width, x + width), y1 = Math.min(canvas.height, y + height)
  if (x1 <= x0 || y1 <= y0) return { data: out, colorSpace: 'srgb' }
  const sw = x1 - x0, sh = y1 - y0, dx = x0 - x, dy = y0 - y
  const preferP3 = documentSpace === 'display-p3' || surfaceDatasetColorSpace(canvas) === 'display-p3'
  const context2d = canvas.dataset.compositor ? null : canvas.getContext('2d')
  if (context2d) {
    const readSpace: ReadbackSpace = preferP3 && detectColorSpace(canvas, context2d) === 'display-p3' ? 'display-p3' : 'srgb'
    const imageData = getImageDataInSpace(context2d, x0, y0, sw, sh, readSpace)
    const slice = imageData.data
    for (let row = 0; row < sh; row++) out.set(slice.subarray(row * sw * 4, (row + 1) * sw * 4), ((dy + row) * width + dx) * 4)
    return { data: out, colorSpace: detectColorSpace(canvas, context2d, imageData) }
  }
  const slot = acquireReadbackSlot(
    preferP3 ? gridReadbackP3 : gridReadback,
    canvas,
    width,
    height,
    preferP3 ? 'display-p3' : 'srgb',
  )
  if (!slot) return { data: out, colorSpace: 'srgb' }
  slot.context.clearRect(0, 0, slot.context.canvas.width, slot.context.canvas.height)
  slot.context.drawImage(canvas, x0, y0, sw, sh, dx, dy, sw, sh)
  const imageData = getImageDataInSpace(slot.context, 0, 0, width, height, slot.colorSpace)
  const effectiveSpace: ReadbackSpace =
    imageData.colorSpace === 'display-p3'
      ? 'display-p3'
      : imageData.colorSpace === 'srgb'
        ? 'srgb'
        : slot.colorSpace === 'display-p3' && surfaceDatasetColorSpace(canvas) === 'display-p3'
          ? 'display-p3'
          : 'srgb'
  return { data: imageData.data, colorSpace: effectiveSpace }
}
function publishedGridFromHit(
  hit: NonNullable<ReturnType<typeof locatePublished>>,
  span: number,
  documentSpace?: string,
): string[] {
  const radius = (span - 1) >> 1
  const block = readDeviceBlock(hit.canvas, hit.ix - radius, hit.iy - radius, span, span, documentSpace)
  const layers = backdropLayers(hit.canvas)
  return Array.from({ length: span * span }, (_, index) =>
    pixelColorFromLayers(block.data, layers, documentSpace, block.colorSpace, index * 4),
  )
}

async function contentPlaneCaptureGrid(
  hit: NonNullable<ReturnType<typeof locatePublished>>,
  reader: NonNullable<ReturnType<typeof contentPlane>>,
  x: number,
  y: number,
  span: number,
  documentSpace?: string,
): Promise<string[] | null> {
  const radius = (span - 1) >> 1
  const pixels = new Uint8ClampedArray(span * span * 4)
  let capture: Awaited<ReturnType<typeof reader.capture>> | undefined
  let readSpace: ReadbackSpace = 'srgb'
  try {
    capture = await reader.capture()
    const bitmap = capture.bitmap
    if (!bitmap?.width || !bitmap?.height) throw new Error('Content capture has no pixels')
    const planeSpace = surfaceDatasetColorSpace(hit.canvas, reader)
    const preferP3 = documentSpace === 'display-p3' || planeSpace === 'display-p3'
    const slot = createReadbackContext(span, span, preferP3 ? 'display-p3' : 'srgb')
    if (!slot) throw new Error('Content capture probe unavailable')
    const u = Math.min(1, Math.max(0, (x - hit.rect.left) / hit.rect.width))
    const v = Math.min(1, Math.max(0, (y - hit.rect.top) / hit.rect.height))
    const cx = Math.min(bitmap.width - 1, Math.max(0, Math.floor(u * bitmap.width)))
    const cy = Math.min(bitmap.height - 1, Math.max(0, Math.floor(v * bitmap.height)))
    slot.context.clearRect(0, 0, span, span)
    slot.context.drawImage(bitmap, -(cx - radius), -(cy - radius))
    const imageData = getImageDataInSpace(slot.context, 0, 0, span, span, slot.colorSpace)
    pixels.set(imageData.data)
    readSpace =
      imageData.colorSpace === 'display-p3'
        ? 'display-p3'
        : imageData.colorSpace === 'srgb'
          ? 'srgb'
          : slot.colorSpace === 'display-p3' && planeSpace === 'display-p3'
            ? 'display-p3'
            : 'srgb'
  } catch (error) {
    void error
    return null
  } finally {
    if (capture?.bitmap && typeof capture.bitmap.close === 'function') capture.bitmap.close()
  }
  const layers = backdropLayers(hit.canvas)
  return Array.from({ length: span * span }, (_, index) =>
    pixelColorFromLayers(pixels, layers, documentSpace, readSpace, index * 4),
  )
}

async function contentPlanePixelGrid(
  hit: NonNullable<ReturnType<typeof locatePublished>>,
  reader: NonNullable<ReturnType<typeof contentPlane>>,
  span: number,
  documentSpace?: string,
): Promise<string[]> {
  const radius = (span - 1) >> 1
  const pixels = new Uint8ClampedArray(span * span * 4)
  const { canvas, ix, iy } = hit
  const sampleSpace = surfaceDatasetColorSpace(canvas, reader)
  for (let row = 0; row < span; row++) {
    const sy = iy - radius + row
    if (sy < 0 || sy >= canvas.height) continue
    for (let col = 0; col < span; col++) {
      const sx = ix - radius + col
      if (sx < 0 || sx >= canvas.width) continue
      const sample = await reader.pixel((sx + 0.5) / canvas.width, (sy + 0.5) / canvas.height)
      if (!sample || sample.length < 3) continue
      const at = (row * span + col) * 4
      pixels[at] = sample[0] ?? 0
      pixels[at + 1] = sample[1] ?? 0
      pixels[at + 2] = sample[2] ?? 0
      pixels[at + 3] = sample[3] ?? 255
    }
  }
  const layers = backdropLayers(hit.canvas)
  return Array.from({ length: span * span }, (_, index) =>
    pixelColorFromLayers(pixels, layers, documentSpace, sampleSpace, index * 4),
  )
}

/** Magnified published pixels around the pointer. The center cell is the sampled pixel. */
export function canvasPixelGrid(host: HTMLElement, x: number, y: number, span = LOUPE_SPAN, documentSpace?: string): string[] {
  const hit = locatePublished(host, x, y)
  if (hit === null) throw new Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  if (!hit) throw new Error(pickerText('当前画面尚无可读取的 sRGB 像素；请等待绘制完成', 'No readable sRGB pixels yet; wait for the canvas to finish rendering'))
  return publishedGridFromHit(hit, span, documentSpace)
}

/** Async magnifier readback for resident/offscreen canvases that publish through
 * a content-plane reader instead of a directly copyable 2D backing store. */
export async function canvasContentPixelGrid(host: HTMLElement, x: number, y: number, span = LOUPE_SPAN, documentSpace?: string): Promise<string[]> {
  const hit = locatePublished(host, x, y)
  if (hit === null) throw new Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  if (!hit) throw new Error(pickerText('当前画面尚无可读取的 sRGB 像素；请等待绘制完成', 'No readable sRGB pixels yet; wait for the canvas to finish rendering'))
  const reader = contentPlane(hit.canvas)
  if (!reader) return publishedGridFromHit(hit, span, documentSpace)
  const captured = await contentPlaneCaptureGrid(hit, reader, x, y, span, documentSpace)
  if (captured) return captured
  if (!hit.canvas.dataset.compositor) {
    let copyable = false
    try { copyable = !!hit.canvas.getContext('2d') } catch (error) { void error; copyable = false }
    if (copyable) return publishedGridFromHit(hit, span, documentSpace)
  }
  return contentPlanePixelGrid(hit, reader, span, documentSpace)
}
export async function canvasContentPixelAt(host: HTMLElement, x: number, y: number, documentSpace?: string): Promise<string> {
  const viewport = host.getBoundingClientRect()
  if (x < viewport.left || y < viewport.top || x >= viewport.right || y >= viewport.bottom) throw Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  for (const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()) {
    const r = canvas.getBoundingClientRect()
    if (!visible(canvas) || !r.width || !r.height || x < r.left || y < r.top || x >= r.right || y >= r.bottom) continue
    const reader = contentPlane(canvas)
    if (reader) {
      const sample = await reader.pixel((x - r.left) / r.width, (y - r.top) / r.height)
      const pixelSpace = surfaceDatasetColorSpace(canvas, reader)
      return pixelColor(sample, canvas, documentSpace, pixelSpace)
    }
    break
  }
  return canvasPixelAt(host, x, y, documentSpace)
}
/** Read the already-published device pixel at a CSS pointer position. */
export function canvasPixelAt(host: HTMLElement, x: number, y: number, documentSpace?: string): string {
  const viewport = host.getBoundingClientRect()
  if (x < viewport.left || y < viewport.top || x >= viewport.right || y >= viewport.bottom) throw new Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  for (const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()) {
    const r = canvas.getBoundingClientRect()
    if (!canvas.width || !canvas.height || !r.width || !r.height || x < r.left || y < r.top || x >= r.right || y >= r.bottom || !visible(canvas)) continue
    const ix = Math.min(canvas.width - 1, Math.max(0, Math.floor((x - r.left) * canvas.width / r.width)))
    const iy = Math.min(canvas.height - 1, Math.max(0, Math.floor((y - r.top) * canvas.height / r.height)))
    const preferP3 = documentSpace === 'display-p3' || surfaceDatasetColorSpace(canvas) === 'display-p3'
    const context = canvas.dataset.compositor ? null : canvas.getContext('2d')
    let pixel: Uint8ClampedArray
    let pixelSpace: ReadbackSpace = 'srgb'
    if (context) {
      const readSpace: ReadbackSpace = preferP3 && detectColorSpace(canvas, context) === 'display-p3' ? 'display-p3' : 'srgb'
      const imageData = getImageDataInSpace(context, ix, iy, 1, 1, readSpace)
      pixel = imageData.data
      pixelSpace = detectColorSpace(canvas, context, imageData)
    } else {
      // GPU canvases cannot acquire a second 2D context. Copy only the requested
      // published pixel; when sampling a Display P3 surface, acquire a display-p3
      // scratch readback context so wide-gamut colors are not clamped through sRGB.
      const slot = acquireReadbackSlot(
        preferP3 ? gpuReadbackP3 : gpuReadback,
        canvas,
        1,
        1,
        preferP3 ? 'display-p3' : 'srgb',
      )
      if (!slot) continue
      slot.context.clearRect(0, 0, 1, 1)
      slot.context.drawImage(canvas, ix, iy, 1, 1, 0, 0, 1, 1)
      const imageData = getImageDataInSpace(slot.context, 0, 0, 1, 1, slot.colorSpace)
      pixel = imageData.data
      pixelSpace =
        imageData.colorSpace === 'display-p3'
          ? 'display-p3'
          : imageData.colorSpace === 'srgb'
            ? 'srgb'
            : slot.colorSpace === 'display-p3' && surfaceDatasetColorSpace(canvas) === 'display-p3'
              ? 'display-p3'
              : 'srgb'
      // WebGPU swapchains may not preserve the drawing buffer; fail closed rather than silently reading blank white.
      if (canvas.dataset.compositor === 'webgpu' && pixel[0] === 0 && pixel[1] === 0 && pixel[2] === 0 && pixel[3] === 0) {
        throw new Error('当前 WebGPU 画面未保留可读像素缓冲；请等待保留帧就绪或使用屏幕取色')
      }
    }
    return pixelColor(pixel, canvas, documentSpace, pixelSpace)
  }
  throw new Error(pickerText('当前画面尚无可读取的 sRGB 像素；请等待绘制完成', 'No readable sRGB pixels yet; wait for the canvas to finish rendering'))
}

export function useCanvasColorPicker(editor: Editor, host: RefObject<HTMLElement|null>) {
  const [hover,setHover]=useState<{x:number;y:number;color:string;cells:string[];span:number;variable?:SampledVariable}|null>(null)
  const [model,setModel]=useState<SampleColorModel>(models.get(editor)||'HEX')
  const [span,setSpan]=useState(() => readLoupeSpan())
  const spanRef=useRef(span)
  spanRef.current=span
  const pointer=useRef<{x:number;y:number}|null>(null)
  useLayoutEffect(()=>{
    const r=pending.get(editor)
    if(r&&(editor.state.tool!=='eyedropper'||r.session!==editor.sessionGeneration||r.page!==editor.state.page||r.version!==editor.state.version))r.finish()
    if(editor.state.tool!=='eyedropper'){setHover(null);pointer.current=null}
  },[editor,editor.state.tool,editor.state.page,editor.state.version,editor.sessionGeneration])
  useEffect(()=>{
    type DragState = {
      pointerId: number
      mode: 'callback' | 'standalone'
      request: Request | null
      lastColor: string | null
      committedInitial: boolean
      initialVersion: number
      previewing: boolean
      released: boolean
      ids: string[]
      channel: PaintChannel
      stopContext: GradientStopContext | null
      session: number
      page: string
    }
    type AsyncRun = {
      token: number
      request: Request | null
      drag: DragState | null
    }
    type QueuedPoint = { x: number; y: number; request: Request | null }
    let alive = true
    let activePreview: AsyncRun | null = null
    let activeSample: AsyncRun | null = null
    let nextPreviewToken = 0
    let nextSampleToken = 0
    let queued: QueuedPoint | null = null
    let spaceDown = false
    let drag: DragState | null = null

    const currentRequest = () => pending.get(editor) ?? null
    const peekQueued = (): QueuedPoint | null => queued
    const clearQueuedFor = (req: Request | null) => {
      if (queued && queued.request === req) queued = null
    }
    const syncActiveDrag = (): DragState | null => {
      if (drag && drag.request !== null && pending.get(editor) !== drag.request) {
        drag = null
      }
      return drag
    }
    const isPreviewBusy = () => activePreview !== null && activePreview.request === currentRequest()
    const isSampleBusy = () => activeSample !== null && activeSample.request === currentRequest()

    const documentSpace = () => editor.state.doc.colorManagement?.documentSpace
    const displayCell = (color: string) => HEX6.test(color) ? color : (displayColorHex(color) ?? color)
    const applyLoupeSpan = (next: number) => {
      const normalized = normalizeLoupeSpan(next)
      if (spanRef.current === normalized) return
      spanRef.current = normalized
      rememberLoupeSpan(normalized)
      setSpan(normalized)
      if (pointer.current) {
        queued = { x: pointer.current.x, y: pointer.current.y, request: syncActiveDrag()?.request ?? currentRequest() }
        void pumpPreview()
      }
    }
    const updateLoupe = async (x: number, y: number, expectedRequest?: Request | null): Promise<string | null> => {
      const target = host.current
      if (!target) return null
      const docSpace = documentSpace()
      const color = await canvasContentPixelAt(target, x, y, docSpace)
      if (!alive || editor.state.tool !== 'eyedropper') return null
      if (expectedRequest !== undefined && currentRequest() !== expectedRequest) return null
      const centerColor = docSpace === 'display-p3' ? color : displayCell(color)
      const loupeSpan = spanRef.current
      let cells: string[]
      try { cells = await canvasContentPixelGrid(target, x, y, loupeSpan, docSpace) } catch (error) { void error; cells = Array(loupeSpan * loupeSpan).fill(centerColor) }
      cells[(loupeSpan * loupeSpan - 1) / 2] = centerColor
      let variable: SampledVariable | undefined
      if (interfacePreference.getSnapshot().uiMode === 'sketch') {
        try { variable = sampleColorVariableAt(editor, target, x, y) } catch { variable = undefined }
      }
      const r = target.getBoundingClientRect()
      const rawX = x - r.left, rawY = y - r.top
      const clampedX = r.width > 104 ? Math.max(52, Math.min(rawX, r.width - 52)) : rawX
      const clampedY = r.height > 128 ? Math.max(52, Math.min(rawY, r.height - 76)) : rawY
      setHover({ x: clampedX, y: clampedY, color, cells, span: loupeSpan, variable })
      return color
    }
    const pumpPreview=async()=>{
      if(isPreviewBusy()||isSampleBusy())return
      const run: AsyncRun = { token: ++nextPreviewToken, request: currentRequest(), drag: syncActiveDrag() }
      activePreview = run
      try{while(alive&&activePreview===run&&peekQueued()&&editor.state.tool==='eyedropper'&&!isSampleBusy()){
        const nextQueued = peekQueued()!
        const activeReq = currentRequest()
        if (run.request !== activeReq) {
          if (drag && drag.request === run.request) drag = null
          clearQueuedFor(run.request)
          return
        }
        if (nextQueued.request !== activeReq) {
          queued = null
          break
        }
        const p = nextQueued; queued = null
        const loopDrag = syncActiveDrag()
        run.drag = loopDrag
        try{
          const color = await updateLoupe(p.x, p.y, run.request)
          if (!alive || activePreview !== run) return
          const settledReq = currentRequest()
          if (run.request !== settledReq) {
            if (drag && drag.request === run.request) drag = null
            clearQueuedFor(run.request)
            return
          }
          const currentDrag = syncActiveDrag()
          const latestQueued = peekQueued()
          const hasQueuedForRun = latestQueued !== null && latestQueued.request === run.request
          if (color && currentDrag && alive && !hasQueuedForRun) {
            currentDrag.lastColor = color
            if (currentDrag.mode === 'callback') {
              if (currentDrag.request !== settledReq) {
                if (drag === currentDrag) drag = null
                return
              }
              if (currentDrag.released) {
                const reqToAccept = currentDrag.request
                drag = null
                acceptCanvasColorFor(editor, reqToAccept, color)
                return
              }
              previewCanvasColorFor(editor, currentDrag.request, color)
            } else if (!currentDrag.released && currentDrag.ids.length > 0 && currentDrag.session === editor.sessionGeneration && currentDrag.page === editor.state.page) {
              if (!currentDrag.previewing && !editor.interactionActive) {
                editor.begin('画布取色')
                currentDrag.previewing = editor.interactionActive
              }
              if (currentDrag.previewing) {
                previewSampledColorOnSelection(editor, currentDrag.ids, color, currentDrag.channel, currentDrag.stopContext)
              }
            }
          } else if (currentDrag && currentDrag.mode === 'callback' && currentDrag.released && !hasQueuedForRun) {
            const reqToCancel = currentDrag.request
            drag = null
            cancelCanvasColorPickerFor(editor, reqToCancel)
          }
        }catch{
          if (!alive || activePreview !== run) return
          if (run.request !== currentRequest()) {
            if (drag && drag.request === run.request) drag = null
            clearQueuedFor(run.request)
            return
          }
          const currentDrag = syncActiveDrag()
          if (currentDrag && currentDrag.mode === 'callback' && currentDrag.released && currentDrag.request === run.request) {
            const reqToCancel = currentDrag.request
            drag = null
            cancelCanvasColorPickerFor(editor, reqToCancel)
          } else if (alive && !peekQueued() && !currentDrag) setHover(null)
        }
      }}finally{if(activePreview===run)activePreview=null}
    }
    const preview=(x:number,y:number)=>{
      if(!host.current)return
      const currentDrag = syncActiveDrag()
      pointer.current={x,y}
      queued={x,y,request:currentDrag ? currentDrag.request : currentRequest()}
      void pumpPreview()
    }
    const sample=async(x:number,y:number)=>{
      if(!host.current||isSampleBusy())return
      queued=null
      if(!pending.has(editor))void pickSelectionColor(editor).catch(e=>{if(e?.name!=='AbortError')editor.notify(e instanceof Error ? e.message : String(e))})
      const requestOwner = currentRequest()
      if (!requestOwner) return
      const sampleRun: AsyncRun = { token: ++nextSampleToken, request: requestOwner, drag: null }
      activeSample = sampleRun
      const session=editor.sessionGeneration,version=editor.state.version,page=editor.state.page
      try{
        const color = await canvasContentPixelAt(host.current, x, y, documentSpace())
        if(alive&&pending.get(editor)===requestOwner&&session===editor.sessionGeneration&&version===editor.state.version&&page===editor.state.page&&editor.state.tool==='eyedropper')acceptCanvasColorFor(editor,requestOwner,color)
      }catch(e){if(alive&&pending.get(editor)===requestOwner)editor.notify(e instanceof Error ? e.message : String(e))}finally{if(activeSample===sampleRun)activeSample=null;const nextQueued=peekQueued();if(alive&&nextQueued&&nextQueued.request===currentRequest())void pumpPreview()}
    }
    const finishDrag = (commit: boolean) => {
      const current = syncActiveDrag()
      if (!current) return
      const hasQueuedForCurrent = queued !== null && queued.request === current.request
      if (commit && current.mode === 'callback' && !current.lastColor && (isPreviewBusy() || hasQueuedForCurrent)) {
        current.released = true
        return
      }
      if (commit && current.mode === 'standalone' && !current.lastColor && !current.committedInitial && isSampleBusy()) {
        current.released = true
        return
      }
      drag = null
      if (current.mode === 'callback') {
        if (commit && current.lastColor) acceptCanvasColorFor(editor, current.request, current.lastColor)
        else cancelCanvasColorPickerFor(editor, current.request)
        return
      }
      if (current.previewing) {
        if (commit) {
          const request = current.request
          const valid = current.session === editor.sessionGeneration && current.page === editor.state.page
          if (valid) editor.commit()
          if (request && pending.get(editor) === request) {
            if (valid && current.lastColor) {
              request.selectionApplied = true
              request.finish(current.lastColor)
            } else {
              cancelCanvasColorPickerFor(editor, request)
            }
          }
          if (valid && current.lastColor) {
            recentColorsStore.record(current.lastColor)
            const displayColor = HEX6.test(current.lastColor) ? current.lastColor.toUpperCase() : current.lastColor
            editor.notify(pickerText(`已取样 ${displayColor}`, `Sampled ${displayColor}`))
          }
        } else {
          editor.cancel()
          if (current.request) cancelCanvasColorPickerFor(editor, current.request)
        }
      } else if (commit && current.lastColor && current.request && pending.get(editor) === current.request) {
        acceptCanvasColorFor(editor, current.request, current.lastColor)
        return
      } else if (!commit) {
        if (current.committedInitial && editor.state.version === current.initialVersion && editor.canUndo) {
          editor.undo()
        }
        if (current.request) cancelCanvasColorPickerFor(editor, current.request)
      }
      if (editor.state.tool === 'eyedropper' && !pending.has(editor) && (!commit || current.committedInitial || current.previewing || !isSampleBusy())) {
        editor.set({ tool: 'select' })
      }
    }
    const move=(event:PointerEvent)=>{
      if(editor.state.tool!=='eyedropper'||!host.current)return
      const currentDrag = syncActiveDrag()
      if (!currentDrag && event.isPrimary === false) return
      if (currentDrag && (currentDrag.released || event.pointerId !== currentDrag.pointerId)) return
      if(!currentDrag && (spaceDown||!isCanvasColorSampleTarget(host.current,event.target))){queued=null;setHover(null);return}
      preview(event.clientX,event.clientY)
    }
    const down=(event:PointerEvent)=>{
      if(editor.state.tool!=='eyedropper'||event.button!==0||event.isPrimary===false||!host.current)return
      if(spaceDown)return
      syncActiveDrag()
      const target=event.target
      const targetEl = target as Element | null
      if (targetEl?.closest?.('[data-property-preview]')) return
      const onCanvasSurface = isCanvasColorSampleTarget(host.current, target)
      if (!onCanvasSurface) {
        // UI chrome inside or outside the canvas host keeps its normal click
        // behavior; never hijack toolbar/layer/inspector clicks into OS screen
        // sampling. Standalone I picking exits cleanly so the click can apply.
        queued=null; setHover(null)
        if (pending.get(editor)?.lease) return
        if (drag) finishDrag(false)
        cancelCanvasColorPicker(editor)
        if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
        return
      }
      const rect = host.current.getBoundingClientRect()
      const outside = event.clientX < rect.left || event.clientY < rect.top || event.clientX >= rect.right || event.clientY >= rect.bottom
      if (outside) {
        if (supportsScreenEyeDropper()) {
          event.preventDefault(); event.stopImmediatePropagation()
          const requestOwner = currentRequest()
          const session = editor.sessionGeneration, version = editor.state.version, page = editor.state.page
          const screenChannel = interfacePreference.getSnapshot().uiMode === 'sketch'
            ? rememberedPaintChannel(editor)
            : sampledPaintChannel(editor, event.shiftKey)
          const screenStopContext = rememberedGradientStop(editor)
          void requestScreenColor().then(res => {
            if (!alive) return
            const picked = sampledColorValue(res)
            if (requestOwner) {
              if (requestOwner.selectionTarget) selectionTargetOverrides.set(editor, { requestId: requestOwner.id, channel: screenChannel, stopContext: screenStopContext })
              acceptCanvasColorFor(editor, requestOwner, picked)
            } else if (!pending.has(editor) && session === editor.sessionGeneration && version === editor.state.version && page === editor.state.page && editor.state.tool === 'eyedropper') {
              const ids = samplePaintTargetIds(editor)
              if (ids.length) {
                editor.updateProperties(ids, (n, document) => applySampledColorToNode(n, picked, screenChannel, screenStopContext, document), '屏幕取色')
              }
              editor.set({ tool: 'select' })
            }
          }).catch(e => { if (alive && (e as Error)?.name !== 'AbortError' && (!requestOwner || pending.get(editor) === requestOwner)) editor.notify(String(e)) })
          return
        }
        if (pending.get(editor)?.lease) return
        if (drag) finishDrag(false)
        cancelCanvasColorPicker(editor)
        if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
        return
      }
      event.preventDefault(); event.stopImmediatePropagation()
      const activeReq = pending.get(editor)
      // A popup color picker (ColorPickerPopover / ColorEditSession /
      // GradientPaintDialog / SketchVariableColorInput / ColorInput) owns its
      // own target field and preview lease; never hijack Shift-click or drag
      // previews onto the selected layer's fills.
      const scopedCallbackRequest = !!activeReq && !activeReq.selectionTarget
      if (!scopedCallbackRequest && editor.state.selection.length > 0 && (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page))) {
        if (drag) finishDrag(false)
        cancelCanvasColorPicker(editor)
        if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
        editor.notify(pickerText('当前文档为只读模式，无法修改图层颜色', 'Read-only document cannot be modified with the eyedropper'), { key: 'eyedropperReadOnly' })
        return
      }
      if (!scopedCallbackRequest && interfacePreference.getSnapshot().uiMode === 'sketch' && event.shiftKey) {
        let variable: SampledVariable | undefined
        try { variable = sampleColorVariableAt(editor, host.current, event.clientX, event.clientY) } catch (error) { void error; variable = undefined }
        const paintTargets = variable ? samplePaintTargetIds(editor) : []
        if (variable && paintTargets.length) {
          const sampled = variable
          event.preventDefault(); event.stopImmediatePropagation()
          const variableChannel = rememberedPaintChannel(editor)
          const variableStop = rememberedGradientStop(editor)
          const before = editor.state.doc
          editor.updateProperties(paintTargets, (node, document) => {
            applySampledVariableToNode(node, sampled.id, sampled.color, variableChannel, variableStop, document)
          }, '画布取色变量')
          if (editor.state.doc !== before) {
            recentColorsStore.record(sampled.color)
            rememberLastColorVariable(sampled.id, sampled.color)
            editor.notify(pickerText(`已应用颜色变量 ${sampled.name}`, `Applied Color Variable ${sampled.name}`), { key: 'eyedropperAppliedVariable', variableName: sampled.name })
          }
          const requestOwner = currentRequest()
          if (requestOwner) {
            requestOwner.selectionApplied = true
            requestOwner.finish(sampled.color)
          } else if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
          return
        }
      }
      if (!scopedCallbackRequest && interfacePreference.getSnapshot().uiMode === 'figma' && event.shiftKey) {
        const hitId = figmaHitNodeAtClient(editor, host.current, event.clientX, event.clientY)
        const reference = hitId ? figmaEyedropperReferenceForNode(editor, hitId) : null
        if (reference) {
          const targets = samplePaintTargetIds(editor)
          if (drag) finishDrag(false)
          cancelCanvasColorPicker(editor)
          const applied = targets.length ? bindFigmaColorReference(editor, targets, reference) : 0
          if (applied > 0) {
            const label = (reference.variableId
              ? editor.state.doc.designSystem?.variables?.[reference.variableId]?.name ?? reference.variableId
              : editor.state.doc.designSystem?.styles?.[reference.styleId ?? '']?.name ?? reference.styleId) ?? ''
            editor.notify(pickerText(`已绑定 ${label}`, `Bound ${label}`), { key: 'eyedropperColorBound', name: label })
          } else {
            editor.notify(pickerText('所选图层无法绑定该颜色变量或样式', 'The selected layer cannot bind that color variable or style'), { key: 'eyedropperBindUnavailable' })
          }
          if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
          return
        }
        const targets = samplePaintTargetIds(editor)
        const hasVisibleStroke = targets.some(id => {
          const node = editor.state.doc.nodes[id]
          return !!node && node.strokes.some(stroke => stroke.visible && stroke.paint.visible)
        })
        if (!hasVisibleStroke) {
          if (drag) finishDrag(false)
          cancelCanvasColorPicker(editor)
          if (editor.state.tool === 'eyedropper') editor.set({ tool: 'select' })
          editor.notify(pickerText('目标图层没有颜色变量或颜色样式；Shift+点击未修改填充', 'No color variable or style on the target layer; fill was not changed'), { key: 'eyedropperNoReference' })
          return
        }
      }
      if (scopedCallbackRequest) {
        drag = {
          pointerId: event.pointerId,
          mode: 'callback',
          request: activeReq,
          lastColor: null,
          committedInitial: false,
          initialVersion: editor.state.version,
          previewing: !!activeReq.onPreview,
          released: false,
          ids: [],
          channel: 'fill',
          stopContext: null,
          session: editor.sessionGeneration,
          page: editor.state.page,
        }
        preview(event.clientX, event.clientY)
        return
      }
      const requestedChannel = interfacePreference.getSnapshot().uiMode === 'sketch'
        ? rememberedPaintChannel(editor)
        : sampledPaintChannel(editor, event.shiftKey)
      const requestedStopContext = rememberedGradientStop(editor)
      if (!pending.has(editor)) {
        // The pending pick applies the final sample; capture Shift-click's stroke
        // target now instead of falling back to the remembered fill row.
        void pickSelectionColor(editor, undefined, {
          channel: requestedChannel,
          stopContext: requestedStopContext,
        }).catch(e => { if (e?.name !== 'AbortError') editor.notify(String(e)) })
      }
      const requestOwner = currentRequest()
      if (!requestOwner) return
      // Utility activation (I) may already own a pending pick that captured the
      // remembered channel before this Shift-click; override its apply target.
      if (!requestOwner.onPreview) selectionTargetOverrides.set(editor, {
        requestId: requestOwner.id, channel: requestedChannel, stopContext: requestedStopContext,
      })
      const ids = samplePaintTargetIds(editor)
      const channel = requestedChannel
      const stopContext = requestedStopContext
      const session = editor.sessionGeneration
      const page = editor.state.page
      const beforeVersion = editor.state.version
      const activeDrag: DragState = {
        pointerId: event.pointerId,
        mode: 'standalone',
        request: requestOwner,
        lastColor: null,
        committedInitial: false,
        initialVersion: beforeVersion,
        previewing: false,
        released: false,
        ids,
        channel,
        stopContext,
        session,
        page,
      }
      drag = activeDrag
      const sampleRun: AsyncRun = { token: ++nextSampleToken, request: requestOwner, drag: activeDrag }
      activeSample = sampleRun
      queued = null
      void (async () => {
        try {
          let color = await updateLoupe(event.clientX, event.clientY, requestOwner)
          const latestQueued = peekQueued()
          const pendingPoint = latestQueued && latestQueued.request === requestOwner ? latestQueued : null
          if (activeDrag.released && pendingPoint && alive && drag === activeDrag && pending.get(editor) === requestOwner) {
            queued = null
            const movedColor = await updateLoupe(pendingPoint.x, pendingPoint.y, requestOwner)
            if (movedColor) color = movedColor
          }
          if (!alive || pending.get(editor) !== requestOwner) {
            if (drag === activeDrag) drag = null
            clearQueuedFor(requestOwner)
            return
          }
          if (!color || drag !== activeDrag) {
            if (drag === activeDrag && activeDrag.released) {
              drag = null
              cancelCanvasColorPickerFor(editor, requestOwner)
              if (editor.state.tool === 'eyedropper' && !pending.has(editor)) editor.set({ tool: 'select' })
            }
            return
          }
          activeDrag.lastColor = color
          if (session === editor.sessionGeneration && beforeVersion === editor.state.version && page === editor.state.page && editor.state.tool === 'eyedropper') {
            const releasedBeforeSample = activeDrag.released
            if (releasedBeforeSample) {
              drag = null
              acceptCanvasColorFor(editor, requestOwner, color)
              return
            }
            // While the pointer stays pressed, preview selection edits inside a
            // single transaction (avoiding undo/redo pollution on Esc) and defer
            // empty-selection clipboard writes until pointer release (#4971).
            if (activeDrag.ids.length > 0) {
              if (!activeDrag.previewing && !editor.interactionActive) {
                editor.begin('画布取色')
                activeDrag.previewing = editor.interactionActive
              }
              if (activeDrag.previewing) {
                previewSampledColorOnSelection(editor, activeDrag.ids, color, activeDrag.channel, activeDrag.stopContext)
              }
            }
          } else if (activeDrag.released) {
            drag = null
            cancelCanvasColorPickerFor(editor, requestOwner)
            if (editor.state.tool === 'eyedropper' && !pending.has(editor)) editor.set({ tool: 'select' })
          }
        } catch (e) {
          const stillCurrent = alive && pending.get(editor) === requestOwner
          if (stillCurrent) editor.notify(e instanceof Error ? e.message : String(e))
          if (drag === activeDrag) {
            drag = null
            if (activeDrag.released && stillCurrent) {
              cancelCanvasColorPickerFor(editor, requestOwner)
              if (editor.state.tool === 'eyedropper' && !pending.has(editor)) editor.set({ tool: 'select' })
            }
          }
        } finally {
          if (activeSample === sampleRun) activeSample = null
          const nextQueued = peekQueued()
          if (alive && nextQueued && nextQueued.request === currentRequest() && (!drag || !drag.released)) void pumpPreview()
        }
      })()
    }
    const up=(event:PointerEvent)=>{
      const currentDrag = syncActiveDrag()
      if (!currentDrag || currentDrag.released || event.pointerId !== currentDrag.pointerId) return
      event.preventDefault(); event.stopImmediatePropagation()
      finishDrag(true)
    }
    const cancel=(event:PointerEvent)=>{
      const currentDrag = syncActiveDrag()
      if (!currentDrag || event.pointerId !== currentDrag.pointerId) return
      finishDrag(false)
    }
    const key=(event:KeyboardEvent)=>{
      if(isCompositionKey(event))return
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey
      const lease=pending.get(editor)?.lease
      if(lease && (event.target as Element)?.closest?.('[data-property-preview]'))return
      const editingInput = editableOwnsKeyboard(event.target)
      if((event.code==='Space'||event.key===' ')&&!hasModifier&&!editingInput){spaceDown=true;queued=null;setHover(null);return}
      const currentDrag = syncActiveDrag()
      if (currentDrag && event.key === 'Escape' && !hasModifier) {
        event.preventDefault(); event.stopImmediatePropagation()
        finishDrag(false)
        return
      }
      if(lease && event.key==='Escape' && !hasModifier) {event.preventDefault();event.stopImmediatePropagation();cancelCanvasColorPicker(editor);return}
      if(editingInput || hasModifier)return
      if(editor.state.tool==='eyedropper'&&host.current&&(event.key.startsWith('Arrow')||event.key==='Enter')){
        if(event.shiftKey)return
        event.preventDefault();event.stopImmediatePropagation()
        const r=host.current.getBoundingClientRect(),p=pointer.current||{x:r.left+r.width/2,y:r.top+r.height/2}
        if(event.key==='Enter')void sample(p.x,p.y)
        else{
          const step=1/(globalThis.devicePixelRatio||1)
          preview(Math.max(r.left,Math.min(r.right-step,p.x+(event.key==='ArrowRight'?step:event.key==='ArrowLeft'?-step:0))),
            Math.max(r.top,Math.min(r.bottom-step,p.y+(event.key==='ArrowDown'?step:event.key==='ArrowUp'?-step:0))))
        }
        return
      }
      if(editor.state.tool==='eyedropper'&&event.key==='Tab'){
        event.preventDefault();event.stopImmediatePropagation()
        const current=sampleColorModels.indexOf(models.get(editor)||'HEX'), next=sampleColorModels[(current+(event.shiftKey?3:1))%4]
        models.set(editor,next);setModel(next);return
      }
      if(event.key==='Escape'&&(pending.has(editor)||editor.state.tool==='eyedropper')){event.preventDefault();event.stopImmediatePropagation();cancelCanvasColorPicker(editor);if(editor.state.tool==='eyedropper')editor.set({tool:'select'})}
    }
    const keyup=(event:KeyboardEvent)=>{if(event.code==='Space'||event.key===' ')spaceDown=false}
    const blur=()=>{spaceDown=false;if(drag)finishDrag(false)}
    const wheel=(event:WheelEvent)=>{
      if (editor.state.tool !== 'eyedropper' || spaceDown || event.ctrlKey || event.metaKey) return
      const targetNode = event.target instanceof Node ? event.target : null
      if (targetNode && host.current && !host.current.contains(targetNode)) return
      const delta = event.deltaY || event.deltaX
      if (!delta) return
      event.preventDefault(); event.stopPropagation()
      applyLoupeSpan(spanRef.current + (delta < 0 ? 2 : -2))
    }
    const contextmenu=(event:MouseEvent)=>{
      if (editor.state.tool !== 'eyedropper') return
      event.preventDefault(); event.stopPropagation()
      applyLoupeSpan(LOUPE_SPAN)
    }
    window.addEventListener('pointermove',move,true);window.addEventListener('pointerdown',down,true);window.addEventListener('pointerup',up,true);window.addEventListener('pointercancel',cancel,true);window.addEventListener('keydown',key,true);window.addEventListener('keyup',keyup,true);window.addEventListener('blur',blur);window.addEventListener('wheel',wheel,{capture:true,passive:false});window.addEventListener('contextmenu',contextmenu,true)
    return()=>{alive=false;queued=null;if(drag)finishDrag(false);window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerdown',down,true);window.removeEventListener('pointerup',up,true);window.removeEventListener('pointercancel',cancel,true);window.removeEventListener('keydown',key,true);window.removeEventListener('keyup',keyup,true);window.removeEventListener('blur',blur);window.removeEventListener('wheel',wheel,{capture:true} as EventListenerOptions);window.removeEventListener('contextmenu',contextmenu,true);cancelCanvasColorPicker(editor)}
  },[editor,host])
  const label=hover?sampledColorDisplayText(hover.color,model):''
  const parsedHover=hover?parsePickerColor(hover.color):null
  const hex=hover?(HEX6.test(hover.color)?hover.color.toUpperCase():(displayColorHex(hover.color)??opaqueHexColor(hover.color)??hover.color).toUpperCase()):''
  const rgb=parsedHover?.space==='display-p3'
    ?`p3(${parsedHover.rgb.map(channel=>Math.round(Math.max(0,Math.min(1,channel))*1000)/1000).join(', ')})`
    :(hex&&/^#[0-9a-f]{6}$/i.test(hex)?`rgb(${[1,3,5].map(at=>parseInt(hex.slice(at,at+2),16)).join(', ')})`:'')
  return hover?{...hover,label,model,span:hover.span,center:(hover.span*hover.span-1)/2,hex,rgb}:null
}
