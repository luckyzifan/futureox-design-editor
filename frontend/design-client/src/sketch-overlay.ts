import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import type { PrototypeAction } from './prototype'
import { variableValue } from './design-system'
import { opaqueHexColor } from './color-field'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

// Preserve the native timing codes via the equivalent named Back families.
// The Bézier curves approximate playback. The exact native response is private.
export const SKETCH_BACK_CURVES = {
  in: 'cubic-bezier(0.36, 0, 0.66, -0.56)',
  out: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  both: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
} as const

export type BackgroundInteraction = 0 | 1 | 2
type OverlayBackdrop = {
  fill?: { isEnabled?: boolean; color?: { alpha?: number; red?: number; green?: number; blue?: number; swatchID?: string } }
  blur?: { isEnabled?: boolean; radius?: number; saturation?: number }
}

const key = 'sketchOverlay'
const flowKey = 'sketchFlowOverlay'
export function sketchOverlay(doc: DesignDocument, layer: DesignNode | undefined): {
  interaction: BackgroundInteraction; settings?: Record<string, unknown>; backdrop?: OverlayBackdrop
} | undefined {
  if (layer?.kind !== 'frame') return
  const raw = readSketchNodeBinding(doc, layer, key)
  if (!raw) return
  try {
    const data = JSON.parse(raw)
    if ([0, 1, 2].includes(data?.interaction)) return data
  } catch { /* Unknown metadata is inert. */ }
}

export function setSketchOverlay(doc: DesignDocument, id: string, interaction?: BackgroundInteraction) {
  const node = doc.nodes[id]
  if (node?.kind !== 'frame' || node.locked || node.instanceOrigin) return
  if (interaction === undefined) {
    if (!sketchOverlay(doc, node)) return
    deleteSketchNodeBinding(doc, node, key)
    // Keep incoming links, converting only those that previously opened
    // this frame as an overlay. A source may also open a different overlay.
    for (const [source, events] of Object.entries(doc.prototype?.interactions ?? {})) {
      let changed = false, otherOverlay = false
      const visit = (actions: PrototypeAction[]) => {
        for (const action of actions) {
          if (action.kind === 'overlay' || action.kind === 'swap-overlay') {
            if (action.target === id) {
              action.kind = 'navigate'
              delete action.overlayPosition
              changed = true
            } else otherOverlay = true
          }
          if (action.thenActions) visit(action.thenActions)
          if (action.elseActions) visit(action.elseActions)
        }
      }
      for (const event of events) visit(event.actions)
      const link = doc.nodes[source]
      if (changed && !otherOverlay && link && sketchFlowOverlay(doc, link))
        setSketchFlowOverlay(doc, link, undefined)
    }
  } else setSketchNodeBinding(doc, node, key, JSON.stringify({ ...sketchOverlay(doc, node), interaction }))
}

export type SketchOverlayAlignment = {
  layer: boolean
  source: Point
  overlay: Point
  offset: Point
}

const center = { x: 0.5, y: 0.5 }
function readPoint(raw: unknown, fallback: Point, min: number, max: number): Point {
  if (raw && typeof raw === 'object') {
    const { x, y } = raw as Point
    if (Number.isFinite(x) && Number.isFinite(y) && x >= min && y >= min && x <= max && y <= max) return { x, y }
  }
  if (typeof raw !== 'string' || raw.length > 128) return fallback
  const match = /^\{\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)\s*\}$/i.exec(raw)
  if (!match) return fallback
  const x = Number(match[1]), y = Number(match[2])
  return x >= min && y >= min && x <= max && y <= max ? { x, y } : fallback
}

export function overlayAlignment(settings?: Record<string, unknown>): SketchOverlayAlignment {
  return {
    layer: settings?.overlayType === 1,
    source: readPoint(settings?.sourceAnchor, center, 0, 1),
    overlay: readPoint(settings?.overlayAnchor, center, 0, 1),
    offset: readPoint(settings?.offset, { x: 0, y: 0 }, -1e6, 1e6),
  }
}

export function layoutSketchOverlay(alignment: SketchOverlayAlignment, viewport: Pick<Bounds, 'width' | 'height'>,
  size: Pick<Bounds, 'width' | 'height'>, trigger?: Bounds): Point {
  const { layer, overlay, offset } = alignment
  // Switching to View in Sketch leaves the old sourceAnchor in the
  // archive. Only the overlay origin controls alignment to the viewport.
  const source = layer ? alignment.source : overlay
  const anchor = layer && trigger ? trigger : { ...viewport, x: 0, y: 0 }
  return {
    x: anchor.x + source.x * anchor.width - overlay.x * size.width + offset.x,
    y: anchor.y + source.y * anchor.height - overlay.y * size.height + offset.y,
  }
}

type FlowOverlay = { settings?: Record<string, unknown>; closeExisting?: boolean; toggle?: boolean }
export function sketchFlowOverlay(doc: DesignDocument, node: DesignNode | undefined): FlowOverlay | undefined {
  if (!node) return
  const origin = node.instanceOrigin?.source ?? node.instance?.componentId
  const source = origin && !doc.prototype?.interactions[node.id]?.length ? doc.nodes[origin] : undefined
  const raw = readSketchNodeBinding(doc, source ?? node, flowKey)
  if (raw) try { return JSON.parse(raw) } catch { /* Unknown metadata is inert. */ }
}

export function setSketchFlowOverlay(doc: DesignDocument, node: DesignNode, value?: FlowOverlay) {
  if (!value?.settings && !value?.closeExisting && !value?.toggle) deleteSketchNodeBinding(doc, node, flowKey)
  else setSketchNodeBinding(doc, node, flowKey, JSON.stringify(value))
}

export function writeSketchAlignment(doc: DesignDocument, frame: DesignNode, link: DesignNode | undefined, position: SketchOverlayAlignment) {
  const pair = (point: Point) => '{' + point.x + ', ' + point.y + '}'
  const value = sketchOverlay(doc, frame)
  if (!value) return
  const settings = {
    _class: 'MSImmutableFlowOverlaySettings', overlayType: position.layer ? 1 : 0,
    overlayAnchor: pair(position.overlay), sourceAnchor: pair(position.source), offset: pair(position.offset),
  }
  if (link) setSketchFlowOverlay(doc, link, { ...sketchFlowOverlay(doc, link), settings })
  else setSketchNodeBinding(doc, frame, key, JSON.stringify({ ...value, settings }))
}

export type SketchBackdrop = { color: string; enabled: boolean; opacity: number; blur: boolean; saturation: number; radius: number; swatchID?: string }
export type SketchBackdropPatch = Partial<Omit<SketchBackdrop, 'swatchID'>> & { swatchID?: string | null }

export function sketchBackdropSwatchId(doc: DesignDocument, swatchID: string | undefined) {
  const system = doc.designSystem
  if (!system || typeof swatchID !== 'string' || !swatchID) return
  if (system.variables[swatchID]?.kind === 'color') return swatchID
  const key = swatchID.toUpperCase()
  const wires = system.sketchContainers?.sketchSwatchVariables
  if (wires && typeof wires === 'object' && !Array.isArray(wires)) {
    for (const [id, wire] of Object.entries(wires as Record<string, unknown>)) {
      if (typeof wire === 'string' && wire.toUpperCase() === key && system.variables[id]?.kind === 'color') return id
    }
  }
  for (const [id, variable] of Object.entries(system.variables)) {
    if (variable.kind === 'color' && id.toUpperCase() === key) return id
  }
}

export function sketchBackdropSwatchWire(doc: DesignDocument, variableId: string) {
  const wires = doc.designSystem?.sketchContainers?.sketchSwatchVariables
  const wire = wires && typeof wires === 'object' && !Array.isArray(wires)
    ? (wires as Record<string, unknown>)[variableId] : undefined
  return (typeof wire === 'string' && wire ? wire : variableId).toUpperCase()
}

export function sketchBackdropSwatchColor(doc: DesignDocument, swatchID: string | undefined) {
  const system = doc.designSystem
  const id = sketchBackdropSwatchId(doc, swatchID)
  if (!system || !id) return
  try {
    const value = variableValue(system, id, system.activeModes)
    return typeof value === 'string' ? opaqueHexColor(value) ?? undefined : undefined
  } catch (error) {
    void error
    return undefined
  }
}

export function sketchBackdrop(raw?: OverlayBackdrop, doc?: DesignDocument): SketchBackdrop {
  const number = (value: unknown, fallback: number, max = 1) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback
  const { fill, blur } = raw ?? {}
  const swatchID = typeof fill?.color?.swatchID === 'string' && fill.color.swatchID ? fill.color.swatchID : undefined
  const resolved = doc && swatchID ? sketchBackdropSwatchColor(doc, swatchID) : undefined
  const color = resolved ? resolved.slice(1) : [fill?.color?.red, fill?.color?.green, fill?.color?.blue]
    .map(value => Math.round(255 * number(value, 0)).toString(16).padStart(2, '0')).join('')
  return { color: '#' + color, enabled: fill?.isEnabled === true, opacity: number(fill?.color?.alpha, .6),
    blur: blur?.isEnabled === true, saturation: number(blur?.saturation, 1, 2), radius: number(blur?.radius, 10, 1000),
    ...(swatchID ? { swatchID } : {}) }
}

export function writeSketchBackdrop(doc: DesignDocument, frame: DesignNode, patch: SketchBackdropPatch) {
  const value = sketchOverlay(doc, frame)
  if (!value) return
  const backdrop = value.backdrop ?? {}
  const next = { ...sketchBackdrop(backdrop, doc), ...patch }
  const requestedSwatch = patch.swatchID !== undefined ? patch.swatchID || undefined : patch.color !== undefined ? undefined : next.swatchID
  const variableId = requestedSwatch ? sketchBackdropSwatchId(doc, requestedSwatch) : undefined
  const swatchID = variableId ? sketchBackdropSwatchWire(doc, variableId) : requestedSwatch
  const resolvedSwatch = swatchID ? sketchBackdropSwatchColor(doc, swatchID) ?? next.color : next.color
  const shown = patch.color ? next.color : resolvedSwatch
  const [red, green, blue] = [1, 3, 5].map(start => parseInt(shown.slice(start, start + 2), 16) / 255)
  const existingColor = !patch.color && patch.swatchID === undefined && backdrop.fill?.color
    ? { ...backdrop.fill.color } : {}
  if (!swatchID) delete existingColor.swatchID
  const color = { ...existingColor, red, green, blue, ...(swatchID ? { swatchID } : {}) }
  setSketchNodeBinding(doc, frame, key, JSON.stringify({ ...value, backdrop: {
    fill: { ...backdrop.fill, _class: 'fill', layeringType: 2, fillType: 0, isEnabled: next.enabled,
      color: { ...color, _class: 'color', alpha: next.opacity } },
    blur: { ...backdrop.blur, _class: 'blur', layeringType: 2, type: 3, isEnabled: next.blur,
      radius: next.radius, saturation: next.saturation },
  } }))
}
