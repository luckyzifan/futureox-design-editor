import type { Editor } from './engine'
import { gradientCssInterpolation } from './gradient-paint-editing'
import { isEffectivelyLocked } from './layer-lock'
import type { Blend, DesignDocument, Matrix, Paint } from './model'
import type { PaintColorTarget } from './property-preview'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

export const EDITABLE_GRADIENTS = ['linear', 'radial', 'angular', 'diamond'] as const
export type EditableGradient = (typeof EDITABLE_GRADIENTS)[number]

export function isEditableGradient(kind: string | undefined): kind is EditableGradient {
  return !!kind && (EDITABLE_GRADIENTS as readonly string[]).includes(kind)
}

export const gradientKindText: Record<EditableGradient, string> = {
  linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变',
}

/** Gradient swatch CSS aligned to the kernel angle convention (`0° = +X` left-to-right,
 * angular starting at 3 o'clock `+X`). CSS linear/conic start 90° counter-clockwise (`-Y`),
 * so add `+90deg` to match the canvas rendering. */
export function gradientPreview(source: { kind?: string; angle?: number; transform?: Matrix; stops?: readonly { offset: number; color: string }[]; colorInterpolation?: Paint['colorInterpolation'] }) {
  const authored = source.stops ?? []
  const stops = authored.every((stop, index) => index === 0 || authored[index - 1].offset <= stop.offset)
    ? authored : [...authored].sort((a, b) => a.offset - b.offset)
  const list = stops.length ? stops.map(stop => `${stop.color} ${Math.round(stop.offset * 1000) / 10}%`).join(',') : '#d9d9d9,#ffffff'
  const interpolation = gradientCssInterpolation(source.colorInterpolation)
  if (source.kind === 'radial' || source.kind === 'diamond') return `radial-gradient(circle${interpolation},${list})`
  const baseAngle = source.kind === 'linear' && source.transform && Math.hypot(source.transform[0], source.transform[1]) > 1e-6
    ? Math.round((Math.atan2(source.transform[1], source.transform[0]) * 180 / Math.PI) * 100) / 100
    : (source.angle ?? 0)
  const cssAngle = Math.round(((baseAngle + 90) % 360 + 360) % 360 * 100) / 100
  if (source.kind === 'angular') return `conic-gradient(from ${cssAngle}deg${interpolation},${list})`
  return `linear-gradient(${cssAngle}deg${interpolation},${list})`
}

/** Right edge sits one gap left of the inspector. Without a real right-hand inspector, keep the trigger anchor.
 * All coordinates and the optional `width` are visual viewport pixels; callers under the body-portal scale
 * pass the scaled panel width so the dock and clamp reserve its rendered size (#4725). */
export function placeColorPopover(input: {
  triggerLeft: number
  triggerTop: number
  panelHeight: number
  viewportWidth: number
  viewportHeight: number
  inspectorLeft?: number
  bottomClearance?: number
  width?: number
}) {
  const gap = 8
  const width = input.width ?? Math.min(252, Math.max(0, input.viewportWidth - 16))
  const docked = input.inspectorLeft === undefined ? input.triggerLeft - width - gap : input.inspectorLeft - gap - width
  const bottomLimit = Math.max(gap, input.viewportHeight - input.panelHeight - Math.max(gap, input.bottomClearance ?? gap))
  return {
    left: Math.max(gap, Math.min(docked, input.viewportWidth - width - gap)),
    top: Math.max(gap, Math.min(input.triggerTop, bottomLimit)),
  }
}

/** Ignore a full-bleed mock rect. A real inspector is a right-edge panel narrower than half the window. */
export function inspectorDockLeft(triggerLeft: number, viewportWidth: number) {
  const el = document.querySelector('.properties-workspace')
  if (!(el instanceof Element)) return undefined
  const box = el.getBoundingClientRect()
  if (!(box.width >= 160) || box.width > viewportWidth * 0.5) return undefined
  if (box.right < viewportWidth - 24) return undefined
  if (triggerLeft < box.left - 2) return undefined
  return box.left
}

export const popoverBlends: readonly Blend[] = [
  'normal', 'darken', 'multiply', 'linear-burn', 'color-burn', 'plus-darker',
  'lighten', 'screen', 'linear-dodge', 'color-dodge', 'plus-lighter',
  'overlay', 'soft-light', 'hard-light',
  'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
]

export function targetPaintInDraft(draft: DesignDocument, target: PaintColorTarget): Paint | undefined {
  const node = draft.nodes[target.nodeId]
  if (!node) return undefined
  return target.kind === 'solid-fill' ? node.fills[target.fillIndex] : node.strokes[target.strokeIndex]?.paint
}

export function paintByIdInDraft(draft: DesignDocument, selection: readonly string[], paintId: string): { node: DesignDocument['nodes'][string]; paint: Paint; isFill: boolean } | undefined {
  for (const id of selection) {
    const node = draft.nodes[id]
    if (!node) continue
    const fill = node.fills.find(item => item.id === paintId)
    if (fill) return { node, paint: fill, isFill: true }
    const stroke = node.strokes.find(item => item.paint.id === paintId)
    if (stroke) return { node, paint: stroke.paint, isFill: false }
  }
  return undefined
}

/** Split a color string (including `color(<space> r g b / a)`) into an opaque base
 * color for editing and an opacity percentage string (`0`–`100`). */
export function splitColorAlpha(value: string): { color: string; opacity: string } {
  const trimmed = value.trim()
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (parts.length === 6 && parts[4] === '/') {
      const alpha = Number(parts[5])
      if (Number.isFinite(alpha)) {
        const pct = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 10
        return { color: `color(${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]})`, opacity: String(pct) }
      }
    }
  }
  return { color: trimmed, opacity: '100' }
}

/** Combine an edited color string and opacity percentage (`0`–`100`) into a valid
 * CSS/kernel color string, encoding sub-100% alpha as `color(<space> r g b / a)`. */
export function combineColorAlpha(color: string, opacityText: string): string {
  const trimmed = color.trim()
  const rawOpacity = Number(opacityText)
  if (!Number.isFinite(rawOpacity)) return trimmed
  const alpha = Math.min(1, Math.max(0, rawOpacity / 100))
  const cleanAlpha = Number(alpha.toFixed(4))
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (parts.length >= 4) {
      const base = `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}`
      return cleanAlpha >= 1 ? `color(${base})` : `color(${base} / ${cleanAlpha})`
    }
  }
  if (cleanAlpha >= 1) return trimmed
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    const r = Number((parseInt(trimmed.slice(1, 3), 16) / 255).toFixed(6))
    const g = Number((parseInt(trimmed.slice(3, 5), 16) / 255).toFixed(6))
    const b = Number((parseInt(trimmed.slice(5, 7), 16) / 255).toFixed(6))
    return `color(srgb ${r} ${g} ${b} / ${cleanAlpha})`
  }
  return trimmed
}

/** Fail-closed edit guard for paint color targets: blocks read-only sessions,
 * protected external-library/internal pages, and effectively locked layers. */
export function paintTargetEditBlocked(editor: Editor | null | undefined, nodeId: string | undefined): boolean {
  if (!editor) return false
  if (editor.readOnly) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  if (!nodeId) return false
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, nodeId, parents)) return true
  return protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents)) !== null
}

/** Fail-closed edit guard for loose paint pickers without an explicit lease target. */
export function loosePaintEditBlocked(editor: Editor | null | undefined, nodeId?: string): boolean {
  if (!editor) return false
  if (editor.readOnly) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const ids = nodeId ? [nodeId] : editor.state.selection
  if (!ids.length) return false
  return ids.some(id => !!doc.nodes[id] && (
    isEffectivelyLocked(doc, id, parents) ||
    protectedNodeReason(doc, id, scope) !== null
  ))
}

/** In-draft guard before mutating a node paint inside `editor.change`. */
export function draftPaintTargetEditable(document: DesignDocument, nodeId: string): boolean {
  if (!document.nodes[nodeId]) return false
  if (isEffectivelyLocked(document, nodeId)) return false
  return protectedNodeReason(document, nodeId) === null
}
