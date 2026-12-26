import { allParents } from './geometry'
import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import { isNodeOnProtectedPage } from './protected-page-guard'
import type { PrototypeAction } from './prototype'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { convertEncoded, documentPickerColor, opaqueHexColor, parsePickerColor } from './color-field'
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
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const isBackgroundInteraction = (value: unknown): value is BackgroundInteraction =>
  value === 0 || value === 1 || value === 2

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

export function canEditSketchOverlayFrame(
  doc: DesignDocument,
  frame: DesignNode | undefined,
  parents?: ReadonlyMap<string, string>,
): boolean {
  if (!frame || frame.kind !== 'frame' || frame.locked || frame.instanceOrigin) return false
  const map = parents ?? allParents(doc)
  if (isNodeOnProtectedPage(doc, frame.id, map)) return false
  const seen = new Set<string>([frame.id])
  for (let at = map.get(frame.id); at && !seen.has(at); at = map.get(at)) {
    seen.add(at)
    if (doc.nodes[at]?.locked) return false
  }
  return true
}

export function canEditSketchOverlayLink(
  doc: DesignDocument,
  link: DesignNode | undefined,
  parents?: ReadonlyMap<string, string>,
): boolean {
  if (!link || link.locked || link.instanceOrigin) return false
  const map = parents ?? allParents(doc)
  if (isNodeOnProtectedPage(doc, link.id, map)) return false
  const seen = new Set<string>([link.id])
  for (let at = map.get(link.id); at && !seen.has(at); at = map.get(at)) {
    seen.add(at)
    if (doc.nodes[at]?.locked) return false
  }
  return true
}

export function setSketchOverlay(doc: DesignDocument, id: string, interaction?: BackgroundInteraction) {
  const node = doc.nodes[id]
  if (!canEditSketchOverlayFrame(doc, node)) return
  if (interaction === undefined) {
    if (!sketchOverlay(doc, node)) return
    deleteSketchNodeBinding(doc, node, key)
    // Keep incoming links, converting only those that previously opened
    // this frame as an overlay. A source may also open a different overlay.
    const touched = new Map<string, { changed: boolean; otherOverlay: boolean }>()
    const stateFor = (nodeId: string) => {
      let entry = touched.get(nodeId)
      if (!entry) {
        entry = { changed: false, otherOverlay: false }
        touched.set(nodeId, entry)
      }
      return entry
    }
    const visitActions = (actions: PrototypeAction[], state: { changed: boolean; otherOverlay: boolean }) => {
      for (const action of actions) {
        if (!action || typeof action !== 'object') continue
        if (action.kind === 'overlay' || action.kind === 'swap-overlay') {
          if (action.target === id) {
            action.kind = 'navigate'
            delete action.overlayPosition
            state.changed = true
          } else state.otherOverlay = true
        }
        if (Array.isArray(action.thenActions)) visitActions(action.thenActions, state)
        if (Array.isArray(action.elseActions)) visitActions(action.elseActions, state)
      }
    }
    const visitEvents = (events: unknown, state: { changed: boolean; otherOverlay: boolean }) => {
      if (!Array.isArray(events)) return
      for (const event of events) {
        if (!isRecord(event)) continue
        if (Array.isArray(event.actions)) visitActions(event.actions as PrototypeAction[], state)
        if (Array.isArray(event.endActions)) visitActions(event.endActions as PrototypeAction[], state)
      }
    }
    for (const [source, events] of Object.entries(doc.prototype?.interactions ?? {})) {
      visitEvents(events, stateFor(source))
    }
    // Also convert overlay/swap-overlay actions stored inside component
    // instance overrides so disabling an overlay leaves no dangling links (#7302).
    const materializedByOwnerKey = new Map<string, string[]>()
    for (const candidate of Object.values(doc.nodes)) {
      const origin = candidate.instanceOrigin
      if (!origin) continue
      for (const lookupKey of [origin.key, origin.source]) {
        if (!lookupKey) continue
        const mapKey = `${origin.owner}\0${lookupKey}`
        let list = materializedByOwnerKey.get(mapKey)
        if (!list) {
          list = []
          materializedByOwnerKey.set(mapKey, list)
        }
        if (!list.includes(candidate.id)) list.push(candidate.id)
      }
    }
    for (const inst of Object.values(doc.nodes)) {
      const overrides = inst.instance?.overrides
      if (!overrides) continue
      for (const [overrideKey, fields] of Object.entries(overrides)) {
        if (!isRecord(fields) || !Array.isArray(fields.prototypeInteractions)) continue
        const localState = { changed: false, otherOverlay: false }
        visitEvents(fields.prototypeInteractions, localState)
        if (localState.changed || localState.otherOverlay) {
          const targets = overrideKey === '$root'
            ? [inst.id]
            : (materializedByOwnerKey.get(`${inst.id}\0${overrideKey}`) ?? [])
          for (const targetId of targets) {
            const entry = stateFor(targetId)
            entry.changed ||= localState.changed
            entry.otherOverlay ||= localState.otherOverlay
          }
          if (localState.changed && !localState.otherOverlay && isRecord(fields.bindings) && Object.hasOwn(fields.bindings, flowKey)) {
            delete fields.bindings[flowKey]
            if (!Object.keys(fields.bindings).length) delete fields.bindings
          }
        }
      }
    }
    for (const [source, state] of touched) {
      if (!state.changed || state.otherOverlay) continue
      const link = doc.nodes[source]
      if (link && sketchFlowOverlay(doc, link)) {
        setSketchFlowOverlay(doc, link, {})
      }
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

type FlowOverlay = { settings?: Record<string, unknown>; backdrop?: OverlayBackdrop; interaction?: BackgroundInteraction; closeExisting?: boolean; toggle?: boolean }
const hasFlowOverlayData = (value: FlowOverlay | undefined): value is FlowOverlay =>
  !!value && (!!value.settings || !!value.backdrop || value.interaction !== undefined || !!value.closeExisting || !!value.toggle)

function parseFlowOverlayBinding(raw: string | undefined): FlowOverlay | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (isRecord(value) && hasFlowOverlayData(value as FlowOverlay)) return value as FlowOverlay
  } catch (error) {
    void error
  }
}

function inheritedFlowOverlayOrigin(doc: DesignDocument, node: DesignNode): DesignNode | undefined {
  const origin = node.instanceOrigin?.source ?? node.instance?.componentId
  if (!origin || origin === node.id || doc.prototype?.interactions[node.id]?.length) return undefined
  return doc.nodes[origin]
}

export function sketchFlowOverlay(doc: DesignDocument, node: DesignNode | undefined, seen?: Set<string>): FlowOverlay | undefined {
  if (!node) return
  const ownRaw = readSketchNodeBinding(doc, node, flowKey)
  if (ownRaw !== undefined) return parseFlowOverlayBinding(ownRaw)
  const source = inheritedFlowOverlayOrigin(doc, node)
  if (!source) return
  const visited = seen ?? new Set<string>()
  if (visited.has(node.id)) return
  visited.add(node.id)
  return sketchFlowOverlay(doc, source, visited)
}

export function setSketchFlowOverlay(doc: DesignDocument, node: DesignNode, value?: FlowOverlay) {
  if (hasFlowOverlayData(value)) {
    setSketchNodeBinding(doc, node, flowKey, JSON.stringify(value))
    return
  }
  const inherited = inheritedFlowOverlayOrigin(doc, node)
  if (value !== undefined && inherited && sketchFlowOverlay(doc, inherited)) {
    // Keep an explicit empty local override so resetting or promoting an
    // instance root does not fall back to the master component's binding.
    setSketchNodeBinding(doc, node, flowKey, '{}')
    return
  }
  deleteSketchNodeBinding(doc, node, flowKey)
}

/** Flow-level override for one trigger; omitted fields inherit the target
 * overlay's authored defaults. */
export function effectiveSketchOverlay(doc: DesignDocument, frame: DesignNode | undefined, source?: DesignNode | string) {
  const value = sketchOverlay(doc, frame)
  if (!value) return
  const link = typeof source === 'string' ? doc.nodes[source] : source
  const flow = link ? sketchFlowOverlay(doc, link) : undefined
  return {
    interaction: isBackgroundInteraction(flow?.interaction) ? flow.interaction : value.interaction,
    settings: isRecord(flow?.settings) ? flow.settings : value.settings,
    backdrop: isRecord(flow?.backdrop) ? flow.backdrop as OverlayBackdrop : value.backdrop,
  }
}

export function hasSketchFlowOverlayOverrides(value: FlowOverlay | undefined) {
  return !!value && (value.settings !== undefined || value.backdrop !== undefined || value.interaction !== undefined)
}

export function resetSketchFlowOverlayOverrides(doc: DesignDocument, link: DesignNode) {
  if (!canEditSketchOverlayLink(doc, link)) return false
  const flow = sketchFlowOverlay(doc, link)
  if (!flow || !hasSketchFlowOverlayOverrides(flow)) return false
  const next = { ...flow }
  delete next.settings; delete next.backdrop; delete next.interaction
  setSketchFlowOverlay(doc, link, next)
  return true
}

/** Copy this trigger's overrides onto the target overlay defaults, then
 * remove the now-redundant overrides while keeping flow-only flags. */
export function promoteSketchFlowOverlayOverrides(doc: DesignDocument, frame: DesignNode, link: DesignNode) {
  if (!canEditSketchOverlayFrame(doc, frame) || !canEditSketchOverlayLink(doc, link)) return false
  const value = sketchOverlay(doc, frame), flow = sketchFlowOverlay(doc, link)
  if (!value || !flow || !hasSketchFlowOverlayOverrides(flow)) return false
  const next = { ...value }
  if (isRecord(flow.settings)) next.settings = flow.settings
  if (isRecord(flow.backdrop)) next.backdrop = flow.backdrop as OverlayBackdrop
  if (isBackgroundInteraction(flow.interaction)) next.interaction = flow.interaction
  setSketchNodeBinding(doc, frame, key, JSON.stringify(next))
  const remaining = { ...flow }
  delete remaining.settings; delete remaining.backdrop; delete remaining.interaction
  setSketchFlowOverlay(doc, link, remaining)
  return true
}

export function writeSketchOverlayInteraction(doc: DesignDocument, frame: DesignNode, link: DesignNode | undefined, interaction: BackgroundInteraction) {
  if (link ? !canEditSketchOverlayLink(doc, link) : !canEditSketchOverlayFrame(doc, frame)) return
  const value = sketchOverlay(doc, frame)
  if (!value || !isBackgroundInteraction(interaction)) return
  if (link) setSketchFlowOverlay(doc, link, { ...sketchFlowOverlay(doc, link), interaction })
  else setSketchNodeBinding(doc, frame, key, JSON.stringify({ ...value, interaction }))
}

export function writeSketchAlignment(doc: DesignDocument, frame: DesignNode, link: DesignNode | undefined, position: SketchOverlayAlignment) {
  if (link ? !canEditSketchOverlayLink(doc, link) : !canEditSketchOverlayFrame(doc, frame)) return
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

const colorNumberText = (value: number) => Object.is(value, -0) ? '0' : String(value)

export function sketchBackdropSwatchColor(doc: DesignDocument, swatchID: string | undefined, nodeId?: string) {
  const system = doc.designSystem
  const id = sketchBackdropSwatchId(doc, swatchID)
  if (!system || !id) return
  try {
    const modes = nodeId ? effectiveVariableModesForNode(doc, nodeId) : system.activeModes
    const value = variableValue(system, id, modes, new Set(), system.variables[id]?.collection)
    if (typeof value !== 'string') return undefined
    const text = value.trim()
    if (/^color\(/i.test(text)) return parsePickerColor(text) ? text : undefined
    const hex = opaqueHexColor(text)
    if (!hex) return undefined
    if (doc.colorManagement?.documentSpace === 'display-p3') {
      const srgb = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255) as [number, number, number]
      const rgb = convertEncoded(srgb, 'srgb', 'display-p3')
      return `color(display-p3 ${rgb.map(colorNumberText).join(' ')})`
    }
    return hex
  } catch (error) {
    void error
    return undefined
  }
}

function backdropChannels(color: string, documentSpace: 'srgb' | 'display-p3'): [number, number, number] | undefined {
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed) return undefined
  const rgb = parsed.space === documentSpace ? parsed.rgb : convertEncoded(parsed.rgb, parsed.space, documentSpace)
  if (documentSpace === 'display-p3') return rgb.map(value => Number.isFinite(value) ? value : 0) as [number, number, number]
  // sRGB archives remain bounded 8-bit-compatible channels.
  return rgb.map(value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))) as [number, number, number]
}

export function sketchBackdrop(raw?: OverlayBackdrop, doc?: DesignDocument, nodeId?: string): SketchBackdrop {
  const number = (value: unknown, fallback: number, max = 1) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback
  const { fill, blur } = raw ?? {}
  const swatchID = typeof fill?.color?.swatchID === 'string' && fill.color.swatchID ? fill.color.swatchID : undefined
  const resolved = doc && swatchID ? sketchBackdropSwatchColor(doc, swatchID, nodeId) : undefined
  const p3 = doc?.colorManagement?.documentSpace === 'display-p3'
  const color = resolved ?? (p3
    ? `color(display-p3 ${[fill?.color?.red, fill?.color?.green, fill?.color?.blue]
        .map(value => colorNumberText(typeof value === 'number' && Number.isFinite(value) ? value : 0)).join(' ')})`
    : '#' + [fill?.color?.red, fill?.color?.green, fill?.color?.blue]
        .map(value => Math.round(255 * number(value, 0)).toString(16).padStart(2, '0')).join(''))
  return { color, enabled: fill?.isEnabled === true, opacity: number(fill?.color?.alpha, .6),
    blur: blur?.isEnabled === true, saturation: number(blur?.saturation, 1, 2), radius: number(blur?.radius, 10, 1000),
    ...(swatchID ? { swatchID } : {}) }
}

/** CSS paint for a Sketch overlay backdrop; keeps P3 color() values in their
 * authored space instead of quantizing to an sRGB 8-bit hex color. */
export function formatSketchBackdropCss(color: string, opacity: number): string {
  const clamped = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : .6
  if (/^#[0-9a-f]{6}$/i.test(color)) return color + Math.round(clamped * 255).toString(16).padStart(2, '0')
  const parsed = parsePickerColor(color)
  if (!parsed) return color
  return `color(${parsed.space} ${parsed.rgb.map(colorNumberText).join(' ')} / ${colorNumberText(clamped)})`
}

export function writeSketchBackdrop(doc: DesignDocument, frame: DesignNode, patch: SketchBackdropPatch, link?: DesignNode) {
  if (link ? !canEditSketchOverlayLink(doc, link) : !canEditSketchOverlayFrame(doc, frame)) return
  const value = sketchOverlay(doc, frame)
  if (!value) return
  const flow = link ? sketchFlowOverlay(doc, link) : undefined
  const backdrop = ((link && isRecord(flow?.backdrop) ? flow.backdrop : value.backdrop) as OverlayBackdrop | undefined) ?? {}
  const next = { ...sketchBackdrop(backdrop, doc, frame.id), ...patch }
  const requestedSwatch = patch.swatchID !== undefined ? patch.swatchID || undefined : patch.color !== undefined ? undefined : next.swatchID
  const variableId = requestedSwatch ? sketchBackdropSwatchId(doc, requestedSwatch) : undefined
  const swatchID = variableId ? sketchBackdropSwatchWire(doc, variableId) : requestedSwatch
  const resolvedSwatch = swatchID ? sketchBackdropSwatchColor(doc, swatchID, frame.id) : undefined
  const shown = patch.color !== undefined ? patch.color : resolvedSwatch ?? next.color
  const existingColor = backdrop.fill?.color ? { ...backdrop.fill.color } : undefined
  // Preserve authored floating/extended channels when only opacity or blur changes.
  const keepRaw = !!existingColor && patch.color === undefined && !resolvedSwatch
  const channels = keepRaw ? undefined : backdropChannels(shown, doc.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb') ??
    (existingColor ? undefined : [0, 0, 0] as [number, number, number])
  const color = {
    ...(existingColor ?? {}),
    ...(channels ? { red: channels[0], green: channels[1], blue: channels[2] } : {}),
    ...(swatchID ? { swatchID } : {}),
  }
  if (!swatchID) delete color.swatchID
  const nextBackdrop = {
    fill: { ...backdrop.fill, _class: 'fill', layeringType: 2, fillType: 0, isEnabled: next.enabled,
      color: { ...color, _class: 'color', alpha: next.opacity } },
    blur: { ...backdrop.blur, _class: 'blur', layeringType: 2, type: 3, isEnabled: next.blur,
      radius: next.radius, saturation: next.saturation },
  }
  if (link) setSketchFlowOverlay(doc, link, { ...flow, backdrop: nextBackdrop })
  else setSketchNodeBinding(doc, frame, key, JSON.stringify({ ...value, backdrop: nextBackdrop }))
}
