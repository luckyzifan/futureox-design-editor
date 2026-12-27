import { validColor } from './color'
import { MAX_DOCUMENT_VARIABLE_MODES } from './resource-budget'
import { emptySystem } from './design-system'
import { readFigOverlayFields } from './fig-overlay-settings'
import type { DesignDocument } from './model'
import { hasSchemaExtras, isPrototypeEasing, normalizeSafePrototypeUrl, type Interaction, type PrototypeAction, type SpringPreset } from './prototype'
import { composePrototypeKey, isKernelPrototypeKey, type PrototypeKeyModifier } from './prototype-triggers'
import { writePrototypeInteractionKey } from './prototype-key-bindings'
import { validFlowDescription } from './prototype-flows'
import type { DeviceFramePresetId } from './prototype-device'
import { readPrototypeDevicePreset, writePrototypeDeviceOrientation, writePrototypeDevicePreset } from './prototype-presentation'
import { allActions, type ConditionalBranch, type Expr } from './prototype-logic'
import { prototypeInteractionNeedsSchema38 } from './schema-features'
import { utf8ByteLength } from './shared/encoding'

/** Desktop FIG import. Mirrors `fig_prototype::install_fig_prototype`: named
 * `prototypeStartingPoint` / `flowStartingPoints` become flows, and playable
 * Figma prototype actions (`NAVIGATE`, `OVERLAY`, `SWAP` / `SWAP_OVERLAY`,
 * `SWAP_STATE` / `CHANGE_TO`, `SCROLL_TO`, `BACK`, `CLOSE`, safe `URL`,
 * `SET_VARIABLE`, `SET_VARIABLE_MODE`, `CONDITIONAL`) become live interactions
 * while unsupported/unsafe actions stay inert `prototypeFlow` receipts. */
export type FigPrototypeStatus = 'absent' | 'playable' | 'partial' | 'unplayable'
type Start = { node: string; name: string; description: string; order: string }
type Resolve = (value: unknown) => string | undefined

type VariableInfo = { kind: string; collection: string }

class VariableCatalog {
  readonly variables = new Map<string, VariableInfo>()
  readonly keyToVar = new Map<string, string>()
  readonly setToCollection = new Map<string, string>()
  readonly collectionModes = new Map<string, string[]>()
  readonly modeGuidToName = new Map<string, Map<string, string>>()

  constructor(doc: DesignDocument, records: Map<string, unknown>, ids: Map<string, string>) {
    if (doc.designSystem) {
      for (const [colId, col] of Object.entries(doc.designSystem.collections)) {
        this.setToCollection.set(colId, colId)
        this.collectionModes.set(colId, [...col.modes])
      }
      for (const [varId, v] of Object.entries(doc.designSystem.variables)) {
        this.variables.set(varId, { kind: v.kind, collection: v.collection })
      }
    }
    for (const [rawId, raw] of records) {
      const record = objectOf(raw)
      if (!record || record.type !== 'VARIABLE_SET') continue
      // importFigVariableNodes stores collections by publish `key` or raw FIG guid (`s:l`), never layer `ids`.
      const id = rawId
      const key = typeof record.key === 'string' && record.key ? record.key : undefined
      const collectionId = key ?? id
      const modes: string[] = []
      let collectionModeGuids = this.modeGuidToName.get(collectionId)
      if (!collectionModeGuids) {
        collectionModeGuids = new Map<string, string>()
        this.modeGuidToName.set(collectionId, collectionModeGuids)
      }
      if (Array.isArray(record.variableSetModes)) {
        for (const modeItem of record.variableSetModes) {
          const mode = objectOf(modeItem)
          const name = typeof mode?.name === 'string' && mode.name ? mode.name : 'Mode'
          const modeGuid = mode ? sourceKey(mode.id) : ''
          if (modeGuid) collectionModeGuids.set(modeGuid, name)
          if (!modes.includes(name)) modes.push(name)
        }
      }
      if (!modes.length) modes.push('Default')
      if (modes.length > MAX_DOCUMENT_VARIABLE_MODES) modes.length = MAX_DOCUMENT_VARIABLE_MODES
      this.setToCollection.set(rawId, collectionId)
      const guid = sourceKey(record.guid)
      if (guid) this.setToCollection.set(guid, collectionId)
      if (key) this.setToCollection.set(key, collectionId)
      this.collectionModes.set(collectionId, modes)
    }
    for (const [rawId, raw] of records) {
      const record = objectOf(raw)
      if (!record || record.type !== 'VARIABLE') continue
      // importFigVariableNodes keys `designSystem.variables` by raw FIG guid (`s:l`), never layer `ids`.
      const id = rawId
      const setObj = objectOf(record.variableSetID)
      const assetKey = stringOf(objectOf(setObj?.assetRef)?.key)
      const setGuid = sourceKey(record.variableSetID)
      const referenced = (assetKey && assetKey.length ? assetKey : undefined)
        ?? (setGuid && setGuid !== '0:0' ? setGuid : undefined)
      const collection = (referenced && this.setToCollection.get(referenced)) ?? referenced ?? id
      if (!this.collectionModes.has(collection)) this.collectionModes.set(collection, ['Default'])
      const resolved = stringOf(record.variableResolvedType) ?? ''
      const kind = resolved === 'COLOR' ? 'color'
        : resolved === 'BOOLEAN' ? 'boolean'
          : resolved === 'STRING' ? 'string'
            : resolved === 'TIMING' ? 'timing'
              : resolved === 'EASING' ? 'easing'
                : 'number'
      if (typeof record.key === 'string' && record.key) this.keyToVar.set(record.key, id)
      this.keyToVar.set(rawId, id)
      const guid = sourceKey(record.guid)
      if (guid) this.keyToVar.set(guid, id)
      this.variables.set(id, { kind, collection })
    }
  }

  resolveVariable(value: unknown): { id: string; info: VariableInfo } | undefined {
    let seen: Set<object> | undefined
    for (;;) {
      if (typeof value === 'string' && value) {
        const direct = this.variables.get(value)
        if (direct) return { id: value, info: direct }
        const mapped = this.keyToVar.get(value)
        const info = mapped && this.variables.get(mapped)
        if (mapped && info) return { id: mapped, info }
      }
      const obj = objectOf(value)
      if (!obj || seen?.has(obj)) return undefined
      const assetKey = stringOf(objectOf(obj.assetRef)?.key)
      if (assetKey) {
        const mapped = this.keyToVar.get(assetKey)
        const info = mapped && this.variables.get(mapped)
        if (mapped && info) return { id: mapped, info }
      }
      const guid = sourceKey(obj)
      if (guid) {
        const direct = this.variables.get(guid)
        if (direct) return { id: guid, info: direct }
        const mapped = this.keyToVar.get(guid)
        const info = mapped && this.variables.get(mapped)
        if (mapped && info) return { id: mapped, info }
      }
      if (obj.id === undefined) return undefined
      seen ??= new Set()
      seen.add(obj)
      value = obj.id
    }
  }

  resolveCollection(setVal: unknown, setKey: string | undefined): string | undefined {
    if (setKey) {
      const byKey = this.setToCollection.get(setKey)
      if (byKey) return byKey
      if (this.collectionModes.has(setKey)) return setKey
    }
    if (typeof setVal === 'string' && setVal) {
      return this.setToCollection.get(setVal) ?? (this.collectionModes.has(setVal) ? setVal : undefined)
    }
    const obj = objectOf(setVal)
    if (!obj) return undefined
    const assetKey = stringOf(objectOf(obj.assetRef)?.key)
    if (assetKey && this.setToCollection.has(assetKey)) return this.setToCollection.get(assetKey)
    const guid = sourceKey(obj)
    if (guid) return this.setToCollection.get(guid) ?? (this.collectionModes.has(guid) ? guid : undefined)
    return undefined
  }

  resolveMode(collectionId: string, modeVal: unknown): string | undefined {
    const modes = this.collectionModes.get(collectionId)
    if (!modes) return undefined
    const modeMap = this.modeGuidToName.get(collectionId)
    if (typeof modeVal === 'string' && modeVal) {
      if (modes.includes(modeVal)) return modeVal
      const named = modeMap?.get(modeVal)
      if (named && modes.includes(named)) return named
    }
    const guid = sourceKey(modeVal)
    if (!guid) return undefined
    const named = modeMap?.get(guid)
    return named && modes.includes(named) ? named : undefined
  }
}

type MapContext = {
  doc: DesignDocument
  recordsByNodeId: Map<string, Record<string, any>>
  parents: Map<string, string>
  catalog: VariableCatalog
  resolve: Resolve
}

function rememberNote(notes: string[], message: string) {
  if (notes.length < 32 && !notes.includes(message)) notes.push(message)
}

export function assembleFigPrototype(doc: DesignDocument, records: Map<string, unknown>, ids: Map<string, string>): {
  status: FigPrototypeStatus
  receipts: Array<{ id: string; prototypeFlow: string }>
  notes: string[]
  schemaFloor: number
  frameOverlays: Array<{ id: string; settings: string }>
} {
  const notes: string[] = []
  const resolve: Resolve = value => {
    const key = typeof value === 'string' && value ? value : sourceKey(value)
    if (!key) return undefined
    const candidate = ids.get(key) ?? key
    return Object.hasOwn(doc.nodes, candidate) ? candidate : undefined
  }
  const pageStarts: Start[] = []
  const nodeStarts: Start[] = []
  const frameOverlays: Array<{ id: string; settings: string }> = []
  const canvasDevices = new Map<string, Record<string, unknown>>()
  const canvasBackgrounds = new Map<string, string>()
  const displayP3 = doc.colorManagement?.documentSpace === 'display-p3'
  const recordsByNodeId = new Map<string, Record<string, any>>()
  const parents = new Map<string, string>()
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    for (const childId of node.children) parents.set(childId, nodeId)
  }
  for (const [source, raw] of records) {
    const record = objectOf(raw)
    if (!record) continue
    const mappedId = ids.get(source) ?? (doc.nodes[source] ? source : undefined)
    if (mappedId) {
      recordsByNodeId.set(mappedId, record)
      const overlay = readFigOverlayFields(record)
      if (overlay && doc.nodes[mappedId]?.kind === 'frame') {
        frameOverlays.push({ id: mappedId, settings: JSON.stringify(overlay) })
      }
      if (!parents.has(mappedId)) {
        const parentGuid = sourceKey(objectOf(record.parentIndex)?.guid)
        const parentId = parentGuid ? (ids.get(parentGuid) ?? (doc.nodes[parentGuid] ? parentGuid : undefined)) : undefined
        if (parentId) parents.set(mappedId, parentId)
      }
    }
    if (record.type === 'CANVAS' && mappedId) {
      const device = readCanvasPrototypeDevice(record.prototypeDevice)
      if (device) canvasDevices.set(mappedId, device)
      const protoBg = readCanvasPrototypeBackgroundColor(record.prototypeBackgroundColor, displayP3)
      if (protoBg) canvasBackgrounds.set(mappedId, protoBg)
    }
    const points = record.flowStartingPoints
    if (Array.isArray(points)) {
      points.forEach((point, index) => {
        const item = objectOf(point)
        const node = item && resolve(item.nodeID ?? item.nodeId)
        if (node) pageStarts.push({ node, name: text(item, 'name'), description: text(item, 'description'), order: String(index).padStart(6, '0') })
      })
    }
    if (record.prototypeStartingPoint && mappedId) {
      const point = objectOf(record.prototypeStartingPoint) ?? {}
      nodeStarts.push({
        node: mappedId,
        name: text(point, 'name'),
        description: text(point, 'description'),
        order: typeof point.position === 'string' ? point.position : '',
      })
    }
  }
  const chosen = pageStarts.length
    ? pageStarts
    : nodeStarts.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.node < b.node ? -1 : a.node > b.node ? 1 : 0)
  const flows: Array<{ id: string; name: string; startNode: string; description?: string }> = []
  const seen = new Set<string>()
  let sequence = 1
  for (const start of chosen) {
    const node = doc.nodes[start.node]
    if (!node || node.kind !== 'frame' || node.instanceOrigin || node.componentSet) {
      if (start.name.trim()) notes.push(`FIG 原型起点「${start.name.trim()}」不是画框，未恢复`)
      continue
    }
    if (seen.has(start.node)) {
      notes.push(`FIG 原型起点 ${start.node} 重复，已保留一次`)
      continue
    }
    seen.add(start.node)
    let name = start.name.trim()
    if (!name) name = `Flow ${sequence}`
    sequence += 1
    if ([...name].length > 200) {
      notes.push(`FIG 原型起点 ${start.node} 的名称超过 200 字，未恢复`)
      continue
    }
    const description = start.description.trim()
    flows.push({
      id: `fig-flow-${start.node}`,
      name,
      startNode: start.node,
      ...(description && validFlowDescription(description) ? { description } : {}),
    })
  }

  const catalog = new VariableCatalog(doc, records, ids)
  const ctx: MapContext = { doc, recordsByNodeId, parents, catalog, resolve }
  const interactions: Record<string, Interaction[]> = {}
  const receipts: Array<{ id: string; prototypeFlow: string }> = []
  let seenInteractions = 0
  let failed = 0
  for (const [source, raw] of records) {
    const record = objectOf(raw)
    const id = ids.get(source) ?? (doc.nodes[source] ? source : undefined)
    if (!record || !id || !doc.nodes[id] || !Array.isArray(record.prototypeInteractions)) continue
    const stored: Array<Record<string, unknown>> = []
    for (const item of record.prototypeInteractions) {
      const interaction = objectOf(item)
      if (!interaction || interaction.isDeleted === true) continue
      const event = objectOf(interaction.event) ?? {}
      const triggerName = typeof event.interactionType === 'string' ? event.interactionType : 'ON_CLICK'
      const actions = Array.isArray(interaction.actions) ? interaction.actions : []
      if (!actions.length) continue
      seenInteractions += 1
      const played = playableInteraction(id, interaction, triggerName, actions, ctx)
      if ('interaction' in played) (interactions[id] ??= []).push(played.interaction)
      else {
        failed += 1
        rememberNote(notes, `FIG 原型交互 ${triggerName}（节点 ${doc.nodes[id]?.name || id}）未能直接执行（${played.reason}），已保留为 prototypeFlow 回执`)
        for (const action of actions) stored.push(receiptAction(triggerName, action, resolve))
      }
    }
    if (stored.length) receipts.push({ id, prototypeFlow: JSON.stringify(stored) })
  }

  let startNode: string | undefined
  if (!flows.length) {
    for (const raw of records.values()) {
      const record = objectOf(raw)
      const id = record && resolve(record.prototypeStartNodeID)
      const node = id ? doc.nodes[id] : undefined
      if (node?.kind === 'frame' && !node.instanceOrigin && !node.componentSet) {
        startNode = id
        break
      }
    }
  }
  const overrideResult = applyInstancePrototypeOverrides(doc, ctx, notes, receipts)
  seenInteractions += overrideResult.seen
  failed += overrideResult.failed
  if (Object.keys(interactions).length || flows.length || startNode) {
    doc.prototype = {
      ...(startNode ? { startNode } : {}),
      interactions,
      ...(flows.length ? { flows } : {}),
    }
    for (const [nodeId, list] of Object.entries(interactions)) {
      list.forEach((event, index) => {
        if (event.trigger === 'key' && event.key && !isKernelPrototypeKey(event.key)) {
          writePrototypeInteractionKey(doc, nodeId, index, event.key, event)
        }
      })
    }
  }
  let schemaFloor = 1
  if (Object.keys(interactions).length || overrideResult.interactions.length || flows.length || startNode) {
    schemaFloor = 4
    if (flows.length) schemaFloor = Math.max(schemaFloor, 35)
    schemaFloor = Math.max(
      schemaFloor,
      interactionsSchemaFloor(Object.values(interactions)),
      interactionsSchemaFloor(overrideResult.interactions),
    )
  }
  if (canvasDevices.size || canvasBackgrounds.size) {
    const system = doc.designSystem ?? (doc.designSystem = emptySystem())
    const containers = system.sketchContainers ?? (system.sketchContainers = {})
    const stored: Record<string, unknown> = {}
    for (const [pageId, device] of canvasDevices) {
      const page = doc.pages.find(item => item.id === pageId)
      if (!page) continue
      stored[pageId] = device
      const preset = devicePresetFromFigma(device)
      const isLandscape = device.rotation === 'CCW_90'
      if (!preset && !isLandscape) continue
      const visit = (ids: readonly string[]) => {
        for (const id of ids) {
          const node = doc.nodes[id]
          if (!node || node.instanceOrigin) continue
          if (node.kind === 'frame') {
            if (preset && readPrototypeDevicePreset(doc, node) === 'none') {
              writePrototypeDevicePreset(doc, node, preset)
            }
            if (isLandscape) {
              writePrototypeDeviceOrientation(doc, node, 'landscape')
            }
          }
          visit(node.children)
        }
      }
      visit(page.children)
    }
    if (Object.keys(stored).length) containers.figCanvasPrototypeDevices = stored
    const storedBackgrounds: Record<string, string> = {}
    for (const [pageId, bg] of canvasBackgrounds) {
      if (doc.pages.some(item => item.id === pageId)) storedBackgrounds[pageId] = bg
    }
    if (Object.keys(storedBackgrounds).length) containers.figCanvasPrototypeBackgrounds = storedBackgrounds
  }
  const status: FigPrototypeStatus = seenInteractions === 0 && !flows.length && !startNode
    ? 'absent'
    : failed === 0
      ? 'playable'
      : failed === seenInteractions
        ? 'unplayable'
        : 'partial'
  return { status, receipts, notes, schemaFloor, frameOverlays }
}

function interactionsSchemaFloor(groups: Iterable<readonly Interaction[]>): number {
  let floor = 1
  for (const events of groups) {
    for (const event of events) {
      floor = Math.max(floor, 4)
      if (prototypeInteractionNeedsSchema38(event)) floor = Math.max(floor, 38)
      if (['drag', 'key', 'mouse-down', 'mouse-up', 'touch-down', 'touch-up', 'while-hovering', 'while-pressing'].includes(event.trigger) || event.key || event.endActions?.length) {
        floor = Math.max(floor, 37)
      }
      const stack = [...event.actions, ...(event.endActions ?? [])]
      while (stack.length) {
        const a = stack.pop()
        if (!a) continue
        if (a.thenActions) stack.push(...a.thenActions)
        if (a.elseIf) {
          for (const branch of a.elseIf) stack.push(...branch.actions)
        }
        if (a.elseActions) stack.push(...a.elseActions)
        if (a.kind === 'media' || a.kind === 'set-visibility') {
          floor = Math.max(floor, 38)
        }
        if (a.kind === 'if' || a.expression !== undefined || a.thenActions !== undefined || a.elseActions !== undefined || (a.elseIf?.length ?? 0) > 0 || a.linkParam !== undefined) {
          floor = Math.max(floor, 15)
        }
        if (a.transitionStyle !== undefined) floor = Math.max(floor, 20)
        if (
          a.easingCurve !== undefined ||
          a.springPreset !== undefined ||
          a.springParams !== undefined ||
          a.overlayPosition !== undefined ||
          hasSchemaExtras(a)
        ) {
          floor = Math.max(floor, 12)
        }
        if (a.overlayPosition && (
          a.overlayPosition.backgroundColor !== undefined ||
          a.overlayPosition.backgroundOpacity !== undefined ||
          a.overlayPosition.closeOnOutsideClick !== undefined
        )) {
          floor = Math.max(floor, 39)
        }
      }
    }
  }
  return floor
}

function appendPrototypeReceipt(
  receipts: Array<{ id: string; prototypeFlow: string }>,
  id: string,
  entries: Record<string, unknown>[],
) {
  if (!entries.length) return
  const existing = receipts.find(item => item.id === id)
  if (!existing) {
    receipts.push({ id, prototypeFlow: JSON.stringify(entries) })
    return
  }
  try {
    const parsed = JSON.parse(existing.prototypeFlow)
    existing.prototypeFlow = Array.isArray(parsed)
      ? JSON.stringify([...parsed, ...entries])
      : JSON.stringify(entries)
  } catch {
    existing.prototypeFlow = JSON.stringify(entries)
  }
}

function applyInstancePrototypeOverrides(
  doc: DesignDocument,
  ctx: MapContext,
  notes: string[],
  receipts: Array<{ id: string; prototypeFlow: string }>,
): { interactions: Interaction[][]; seen: number; failed: number } {
  const interactions: Interaction[][] = []
  let seen = 0
  let failed = 0
  for (const node of Object.values(doc.nodes)) {
    const instance = node.instance
    if (!instance?.overrides) continue
    for (const [path, fields] of Object.entries(instance.overrides)) {
      if (!fields || !Object.hasOwn(fields, 'prototypeInteractions')) continue
      const raw = fields.prototypeInteractions
      if (!Array.isArray(raw)) {
        delete fields.prototypeInteractions
        if (!Object.keys(fields).length) delete instance.overrides[path]
        seen += 1
        failed += 1
        rememberNote(notes, `FIG 实例覆盖 prototypeInteractions（${node.name || node.id}）格式无效，已移除`)
        continue
      }
      const sourceNodeId = path === '$root'
        ? (isComponentNode(ctx, instance.componentId) ? instance.componentId : node.id)
        : (doc.nodes[path] ? path : instance.componentId)
      const converted: Interaction[] = []
      const stored: Record<string, unknown>[] = []
      let entryFailed = 0
      for (const item of raw) {
        const interaction = objectOf(item)
        if (!interaction) {
          seen += 1
          failed += 1
          entryFailed += 1
          rememberNote(notes, `FIG 实例覆盖 prototypeInteractions（${node.name || node.id}）未能直接执行（动作格式无效），已移除并保留为 prototypeFlow 回执`)
          stored.push(receiptAction('ON_CLICK', {}, ctx.resolve))
          continue
        }
        if (interaction.isDeleted === true) continue
        const event = objectOf(interaction.event) ?? {}
        const triggerName = typeof event.interactionType === 'string' ? event.interactionType : 'ON_CLICK'
        const actions = Array.isArray(interaction.actions) ? interaction.actions : []
        if (!actions.length) continue
        seen += 1
        const played = playableInteraction(sourceNodeId, interaction, triggerName, actions, ctx)
        if ('interaction' in played) {
          converted.push(played.interaction)
        } else {
          failed += 1
          entryFailed += 1
          rememberNote(notes, `FIG 实例覆盖 prototypeInteractions ${triggerName}（${node.name || node.id}）未能直接执行（${played.reason}），已移除并保留为 prototypeFlow 回执`)
          for (const action of actions) stored.push(receiptAction(triggerName, action, ctx.resolve))
        }
      }
      appendPrototypeReceipt(receipts, node.id, stored)
      if (converted.length > 0) {
        fields.prototypeInteractions = converted
        const metaNodeId = path === '$root'
          ? node.id
          : Object.values(doc.nodes).find(
            candidate => candidate.instanceOrigin?.owner === node.id &&
              (candidate.instanceOrigin.key === path || candidate.instanceOrigin.source === path),
          )?.id ?? node.id
        converted.forEach((event, index) => {
          if (event.trigger === 'key' && event.key && !isKernelPrototypeKey(event.key)) {
            writePrototypeInteractionKey(doc, metaNodeId, index, event.key, event)
          }
        })
        interactions.push(converted)
      } else if (entryFailed === 0) {
        fields.prototypeInteractions = []
      } else {
        delete fields.prototypeInteractions
        if (!Object.keys(fields).length) delete instance.overrides[path]
      }
    }
  }
  return { interactions, seen, failed }
}

function readCanvasPrototypeBackgroundColor(value: unknown, displayP3: boolean): string | undefined {
  const source = objectOf(value)
  if (!source) return undefined
  const r = numberOf(source.r), g = numberOf(source.g), b = numberOf(source.b)
  const a = source.a === undefined ? 1 : numberOf(source.a)
  if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined
  if ([r, g, b, a].some(v => v < 0 || v > 1)) return undefined
  if (!displayP3 && Math.abs(a - 1) < 1e-6 && [r, g, b].every(v => Math.abs(Math.round(v * 255) / 255 - v) < 1e-6)) {
    return '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
  }
  return `color(${displayP3 ? 'display-p3' : 'srgb'} ${r} ${g} ${b} / ${a})`
}

function readCanvasPrototypeDevice(value: unknown): Record<string, unknown> | undefined {
  const source = objectOf(value)
  if (!source) return undefined
  const out: Record<string, unknown> = {}
  const type = stringOf(source.type)
  if (type && ['NONE', 'PRESET', 'CUSTOM', 'PRESENTATION'].includes(type)) out.type = type
  const size = objectOf(source.size)
  const x = numberOf(size?.x), y = numberOf(size?.y)
  if (x !== undefined && y !== undefined && Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7) out.size = { x, y }
  const preset = stringOf(source.presetIdentifier)
  if (preset !== undefined && preset.length <= 200) out.presetIdentifier = preset
  const rotation = stringOf(source.rotation)
  if (rotation && ['NONE', 'CCW_90'].includes(rotation)) out.rotation = rotation
  return Object.keys(out).length ? out : undefined
}

function devicePresetFromFigma(device: Record<string, unknown>): DeviceFramePresetId | undefined {
  const type = stringOf(device.type)
  if (type === 'NONE' || type === 'PRESENTATION') return undefined
  const identifier = (stringOf(device.presetIdentifier) ?? '').toUpperCase()
  const size = objectOf(device.size)
  const width = numberOf(size?.x), height = numberOf(size?.y)
  if (identifier.includes('WATCH')) return 'apple-watch-ultra'
  if (identifier.includes('IPAD')) {
    return /(?:^|[^0-9])(?:13|12[._]9)(?:[^0-9]|$)/.test(identifier) ? 'ipad-pro-13' : 'ipad-pro-11'
  }
  if (identifier.includes('MACBOOK')) return identifier.includes('16') ? 'macbook-pro-16' : 'macbook-pro-14'
  if (identifier.includes('PIXEL')) return 'pixel-9'
  if (identifier.includes('GALAXY') || identifier.includes('SAMSUNG')) return 'galaxy-s25'
  if (identifier.includes('DESKTOP') || identifier.includes('BROWSER')) {
    return identifier.includes('1920') ? 'desktop-1920' : 'desktop-1440'
  }
  if (identifier.includes('IPHONE')) {
    if (identifier.includes('_SE')) return 'iphone-se'
    if (identifier.includes('18') && (identifier.includes('PRO_MAX') || identifier.includes('PROMAX'))) return 'iphone-18-pro-max'
    if (identifier.includes('18') && identifier.includes('PRO')) return 'iphone-18-pro'
    if (identifier.includes('17') && identifier.includes('AIR')) return 'iphone-17-air'
    if (identifier.includes('17') && (identifier.includes('PRO_MAX') || identifier.includes('PROMAX') || identifier.includes('PLUS'))) return 'iphone-17-pro-max'
    if (identifier.includes('17') && identifier.includes('PRO')) return 'iphone-17-pro'
    if (identifier.includes('17')) return 'iphone-17'
    if (identifier.includes('AIR')) return 'iphone-17-air'
    if (identifier.includes('PRO_MAX') || identifier.includes('PROMAX') || identifier.includes('PLUS')) return 'iphone-16-pro-max'
    if (identifier.includes('PRO')) return 'iphone-16-pro'
    if (identifier.includes('16')) return 'iphone-16'
  }
  if (width !== undefined && height !== undefined) {
    return devicePresetFromSize(width, height)
  }
  return undefined
}

function devicePresetFromSize(width: number, height: number): DeviceFramePresetId | undefined {
  const short = Math.min(width, height), long = Math.max(width, height)
  if (short === 420 && long === 912) return 'iphone-17-air'
  if (short === 393 && long === 852) return 'iphone-16'
  if (short === 402 && long === 874) return 'iphone-16-pro'
  if (short === 440 && long === 956) return 'iphone-16-pro-max'
  if (short >= 400 && short <= 460 && long >= 900) return 'iphone-16-pro-max'
  if (short >= 360 && short <= 400 && long >= 780 && long <= 900) {
    return short <= 380 ? 'iphone-se' : 'iphone-16-pro'
  }
  if (short >= 400 && short <= 430 && long >= 880 && long <= 940) return 'iphone-16-pro'
  if (short >= 800 && short <= 860 && long >= 1150) return 'ipad-pro-11'
  if (short >= 1000 && short <= 1060 && long >= 1300) return 'ipad-pro-13'
  return undefined
}

function isComponentNode(ctx: MapContext, id: string): boolean {
  return !!ctx.doc.nodes[id] && (!!ctx.doc.nodes[id].component || ctx.recordsByNodeId.get(id)?.type === 'SYMBOL')
}

function owningComponentId(ctx: MapContext, startId: string): string | undefined {
  let cur: string | undefined = startId
  let guard = 0
  while (cur && guard < 64) {
    guard += 1
    if (isComponentNode(ctx, cur)) return cur
    cur = ctx.parents.get(cur)
  }
  const instComp = ctx.doc.nodes[startId]?.instance?.componentId
  return instComp && isComponentNode(ctx, instComp) ? instComp : undefined
}

function playableInteraction(
  sourceNodeId: string,
  interaction: Record<string, unknown>,
  triggerName: string,
  actions: unknown[],
  ctx: MapContext,
): { interaction: Interaction } | { reason: string } {
  const event = objectOf(interaction.event) ?? {}
  const maintained = event.interactionMaintained === true
  const trigger = classifyTrigger(triggerName, maintained)
  if (!trigger) return { reason: `不支持的触发器 ${triggerName}` }
  const budget = { nodes: 0 }
  const mapped = playableActionList(actions, ctx, 0, budget)
  if ('reason' in mapped) return mapped
  if (!mapped.actions.length) return { reason: '空动作列表' }
  const result: Interaction = { trigger, actions: mapped.actions }
  if (trigger === 'key') {
    const key = prototypeKey(event)
    if (!key) return { reason: '不支持的按键触发配置' }
    result.key = key
  }
  if (trigger === 'after-delay' || trigger === 'hover' || trigger === 'leave') {
    const delay = delayMs(event)
    if (delay === undefined && (event.transitionTimeout !== undefined || event.interactionDuration !== undefined)) {
      return { reason: '延迟时间超出范围' }
    }
    if (trigger === 'after-delay' || (delay !== undefined && delay > 0)) {
      result.delayMs = delay ?? 0
    }
  } else if (trigger === 'on-media-hit') {
    const hitMs = mediaHitTimeMs(event)
    if (hitMs === undefined && (
      event.mediaHitTime !== undefined ||
      event.mediaHitTimeMs !== undefined ||
      event.mediaHitTimeSeconds !== undefined
    )) {
      return { reason: '媒体命中时间超出范围' }
    }
    result.mediaHitTimeMs = hitMs ?? 0
  }
  if (trigger === 'while-hovering' || trigger === 'while-pressing') {
    const nestedActions = allActions(mapped.actions)
    const endActions: PrototypeAction[] = []
    if (nestedActions.some(action => action.kind === 'overlay')) endActions.push({ kind: 'close-overlay' })
    if (nestedActions.some(action => action.kind === 'navigate')) endActions.push({ kind: 'back' })
    const change = nestedActions.find(action => action.kind === 'change-to')
    const originVariant = change ? owningComponentId(ctx, sourceNodeId) : undefined
    if (change && originVariant && originVariant !== change.target) {
      endActions.push({
        kind: 'change-to',
        target: originVariant,
        ...(change.transitionStyle ? { transitionStyle: change.transitionStyle } : {}),
        ...(change.durationMs !== undefined ? { durationMs: change.durationMs } : {}),
        ...(change.easingCurve ? { easingCurve: change.easingCurve } : {}),
        ...(change.springPreset ? { springPreset: change.springPreset } : {}),
        ...(change.springParams ? { springParams: { ...change.springParams } } : {}),
        ...(change.transitionDurationVar ? { transitionDurationVar: change.transitionDurationVar } : {}),
        ...(change.transitionEasingVar ? { transitionEasingVar: change.transitionEasingVar } : {}),
        ...(change.transitionShouldSmartAnimate !== undefined ? { transitionShouldSmartAnimate: change.transitionShouldSmartAnimate } : {}),
      })
    }
    if (endActions.length) result.endActions = endActions
  }
  return { interaction: result }
}

function classifyTrigger(trigger: string, maintained: boolean): Interaction['trigger'] | undefined {
  switch (trigger) {
    case 'ON_CLICK': return 'click'
    case 'MOUSE_ENTER':
    case 'MOUSE_IN': return maintained ? 'while-hovering' : 'hover'
    case 'MOUSE_LEAVE':
    case 'MOUSE_OUT': return 'leave'
    case 'MOUSE_DOWN': return maintained ? 'while-pressing' : 'mouse-down'
    case 'MOUSE_UP': return 'mouse-up'
    case 'TOUCH_DOWN': return 'touch-down'
    case 'TOUCH_UP': return 'touch-up'
    case 'DRAG':
    case 'ON_DRAG': return 'drag'
    case 'ON_HOVER': return 'while-hovering'
    case 'ON_PRESS': return 'while-pressing'
    case 'ON_KEY_DOWN': return 'key'
    case 'AFTER_TIMEOUT': return 'after-delay'
    case 'ON_MEDIA_HIT': return 'on-media-hit'
    case 'ON_MEDIA_END': return 'on-media-end'
    default: return
  }
}

function playableActionList(
  actions: unknown[],
  ctx: MapContext,
  depth: number,
  budget: { nodes: number },
): { actions: PrototypeAction[] } | { reason: string } {
  if (actions.length > 32 || depth > 16) return { reason: '动作嵌套或数量超出上限' }
  const out: PrototypeAction[] = []
  for (const raw of actions) {
    const action = objectOf(raw)
    if (!action) return { reason: '动作格式无效' }
    budget.nodes += 1
    if (budget.nodes > 256) return { reason: '动作节点预算超限' }
    const mapped = playableAction(action, ctx, depth, budget)
    if ('reason' in mapped) return mapped
    out.push(mapped.action)
  }
  return { actions: out }
}

function playableAction(
  action: Record<string, unknown>,
  ctx: MapContext,
  depth: number,
  budget: { nodes: number },
): { action: PrototypeAction } | { reason: string } {
  const connection = stringOf(action.connectionType) ?? stringOf(action.connection) ?? 'INTERNAL_NODE'
  if (connection === 'BACK') {
    const mapped = styled({ kind: 'back' }, action, ctx)
    return mapped ? { action: mapped } : { reason: '不支持的返回过渡类型' }
  }
  if (connection === 'CLOSE') return { action: { kind: 'close-overlay' } }
  if (connection === 'URL' || connection === 'OPEN_URL' || connection === 'OPEN_LINK') {
    let linkParam: Expr | undefined
    if (action.linkParam != null) {
      const exprResult = mapVariableExpr(action.linkParam, ctx, 0, budget)
      if ('reason' in exprResult) return exprResult
      if (exprResult.kind !== 'string') return { reason: '动态链接表达式必须返回文本' }
      if (exprResult.expr.kind === 'literal' && !normalizeSafePrototypeUrl(String(exprResult.expr.value))) {
        return { reason: '不安全或不支持的外部链接协议' }
      }
      linkParam = exprResult.expr
    }
    const rawUrl = stringOf(action.connectionURL) ?? stringOf(action.url) ?? stringOf(action.destinationUrl)
    let safeUrl: string | undefined
    if (rawUrl) {
      const normalized = normalizeSafePrototypeUrl(rawUrl)
      if (!normalized) return { reason: '不安全或不支持的外部链接协议' }
      safeUrl = normalized
    }
    if (!safeUrl && !linkParam) return { reason: '缺少外部链接地址' }
    const openInNewTab = typeof action.openUrlInNewTab === 'boolean'
      ? action.openUrlInNewTab
      : typeof action.openInNewTab === 'boolean'
        ? action.openInNewTab
        : undefined
    return {
      action: {
        kind: 'open-link',
        ...(safeUrl ? { url: safeUrl } : {}),
        ...(linkParam ? { linkParam } : {}),
        ...(openInNewTab !== undefined ? { openInNewTab } : {}),
      },
    }
  }
  if (connection === 'SET_VARIABLE') return playableSetVariable(action, ctx, budget)
  if (connection === 'SET_VARIABLE_MODE') return playableSetVariableMode(action, ctx)
  if (connection === 'CONDITIONAL') return playableConditional(action, ctx, depth, budget)
  if (connection === 'UPDATE_MEDIA_RUNTIME') return playableMediaRuntime(action, ctx)
  if (connection === 'OBJECT_ANIMATION' || connection === 'UPDATE_ANIMATION_TIMELINE_STATE') {
    const clipId = stringOf(action.clipId) ?? stringOf(action.animationClipId) ?? stringOf(action.timelineId) ?? stringOf(action.animationId)
    if (!clipId || clipId.length > 128 || !ctx.doc.animations?.some(clip => clip.id === clipId)) {
      return { reason: '时间轴动画动作引用缺失或未知 Clip' }
    }
    const state = stringOf(action.animationAction) ?? stringOf(action.timelineState) ?? stringOf(action.state) ?? 'PLAY'
    const kind = state === 'PLAY' || state === 'play' || state === 'PLAY_ANIMATION' || state === 'play-animation'
      ? 'play-animation'
      : state === 'PAUSE' || state === 'pause' || state === 'PAUSE_ANIMATION' || state === 'pause-animation'
        ? 'pause-animation'
        : state === 'STOP' || state === 'stop' || state === 'RESET' || state === 'STOP_ANIMATION' || state === 'stop-animation'
          ? 'stop-animation'
          : undefined
    if (!kind) return { reason: '不支持的时间轴动画状态' }
    return { action: { kind, clipId } }
  }
  if (connection !== 'INTERNAL_NODE' && connection !== 'NONE') {
    return { reason: `不支持的连接类型 ${connection}` }
  }
  const navigation = stringOf(action.navigationType) ?? stringOf(action.navigation) ?? 'NAVIGATE'
  const kind: PrototypeAction['kind'] | undefined =
    navigation === 'NAVIGATE' ? 'navigate'
      : navigation === 'OVERLAY' ? 'overlay'
        : navigation === 'SWAP_WITH' || navigation === 'SWAP_SCREEN' || navigation === 'REPLACE' ? 'swap-with'
          : navigation === 'SWAP' || navigation === 'SWAP_OVERLAY' ? 'swap-overlay'
            : navigation === 'SWAP_STATE' || navigation === 'CHANGE_TO' ? 'change-to'
              : navigation === 'SCROLL_TO' ? 'scroll-to'
                : undefined
  if (!kind) return { reason: `不支持的导航类型 ${navigation}` }
  const target = ctx.resolve(action.transitionNodeID ?? action.destinationId ?? action.destinationID ?? action.targetNodeId)
  if (!target) return { reason: '目标节点不存在' }
  if (kind === 'change-to' && !isComponentNode(ctx, target)) {
    return { reason: 'CHANGE_TO 目标不是主组件变体' }
  }
  const mapped = styled({ kind, target }, action, ctx)
  if (!mapped) return { reason: '不支持的过渡动画配置' }
  if (action.extraScrollOffset != null) {
    if (kind !== 'scroll-to') return { reason: 'extraScrollOffset 仅支持滚动至动作' }
    const offset = objectOf(action.extraScrollOffset)
    const x = numberOf(offset?.x), y = numberOf(offset?.y)
    if (x === undefined || y === undefined || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) {
      return { reason: '滚动偏移超出范围' }
    }
    mapped.scrollOffset = { x, y }
  }
  if (kind === 'overlay' || kind === 'swap-overlay') {
    const position = objectOf(action.overlayRelativePosition)
    const targetRec = ctx.recordsByNodeId.get(target)
    const frameOverlay = targetRec ? readFigOverlayFields(targetRec) : undefined
    const applyFrameOverlayBackdrop = (overlayPos: NonNullable<PrototypeAction['overlayPosition']>) => {
      if (!frameOverlay) return
      if (frameOverlay.overlayBackgroundAppearance?.backgroundType === 'NONE') {
        overlayPos.background = false
      } else if (frameOverlay.overlayBackgroundAppearance?.backgroundType === 'SOLID_COLOR') {
        const { r, g, b, a } = frameOverlay.overlayBackgroundAppearance.backgroundColor
        overlayPos.background = true
        overlayPos.backgroundColor = '#' + [r, g, b].map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
        overlayPos.backgroundOpacity = a
      }
      if (frameOverlay.overlayBackgroundInteraction !== undefined) {
        overlayPos.closeOnOutsideClick = frameOverlay.overlayBackgroundInteraction === 'CLOSE_ON_CLICK_OUTSIDE'
      }
    }
    if (position) {
      const x = numberOf(position.x), y = numberOf(position.y)
      if (x === undefined || y === undefined || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) {
        return { reason: '弹层坐标超出范围' }
      }
      const overlayPos: NonNullable<PrototypeAction['overlayPosition']> = {
        origin: 'manual',
        x,
        y,
        padding: 0,
        background: true,
      }
      applyFrameOverlayBackdrop(overlayPos)
      mapped.overlayPosition = overlayPos
    } else if (frameOverlay) {
      const originMap: Record<string, NonNullable<PrototypeAction['overlayPosition']>['origin']> = {
        CENTER: 'center',
        TOP_LEFT: 'top-left',
        TOP_CENTER: 'top-center',
        TOP_RIGHT: 'top-right',
        BOTTOM_LEFT: 'bottom-left',
        BOTTOM_CENTER: 'bottom-center',
        BOTTOM_RIGHT: 'bottom-right',
      }
      const rawOrigin = frameOverlay.overlayPositionType
      const origin = rawOrigin && rawOrigin !== 'MANUAL' && Object.hasOwn(originMap, rawOrigin)
        ? originMap[rawOrigin] : 'center'
      const overlayPos: NonNullable<PrototypeAction['overlayPosition']> = {
        origin,
        padding: 0,
        background: false,
      }
      applyFrameOverlayBackdrop(overlayPos)
      mapped.overlayPosition = overlayPos
    }
  }
  return { action: mapped }
}

function playableMediaRuntime(
  action: Record<string, unknown>,
  ctx: MapContext,
): { action: PrototypeAction } | { reason: string } {
  const rawCmd = stringOf(action.mediaAction) ?? ''
  const mediaActionMap: Record<string, PrototypeAction['mediaAction']> = {
    PLAY: 'play',
    play: 'play',
    PAUSE: 'pause',
    pause: 'pause',
    TOGGLE_PLAY_PAUSE: 'toggle',
    toggle: 'toggle',
    STOP: 'stop',
    stop: 'stop',
    MUTE: 'mute',
    mute: 'mute',
    UNMUTE: 'unmute',
    unmute: 'unmute',
    TOGGLE_MUTE_UNMUTE: 'toggle-mute',
    'toggle-mute': 'toggle-mute',
    SKIP_FORWARD: 'forward',
    forward: 'forward',
    SKIP_BACKWARD: 'rewind',
    rewind: 'rewind',
    SKIP_TO: 'seek',
    seek: 'seek',
  }
  const mediaAction = rawCmd && Object.hasOwn(mediaActionMap, rawCmd) ? mediaActionMap[rawCmd] : undefined
  if (rawCmd && !mediaAction) return { reason: '媒体运行时动作暂不支持' }
  const destRef = action.transitionNodeID ?? action.destinationId ?? action.destinationID ?? action.targetNodeId
  let target: string | undefined
  if (destRef !== undefined && destRef !== null) {
    const g = objectOf(destRef)
    const isNullGuid = g && g.sessionID === 4294967295 && g.localID === 4294967295
    if (!isNullGuid) {
      target = ctx.resolve(destRef)
      if (!target) return { reason: '目标节点不存在' }
    }
  }
  const validSec = (v: unknown): number | undefined | null => {
    if (v === undefined || v === null) return undefined
    const n = numberOf(v)
    if (n === undefined || n < 0 || n > 1e6) return null
    return n
  }
  const mediaSkipByAmount = validSec(action.mediaSkipByAmount ?? action.amountToSkip)
  const mediaSkipToTime = validSec(action.mediaSkipToTime ?? action.newTimestamp)
  if (mediaSkipByAmount === null || mediaSkipToTime === null) return { reason: '媒体时间参数超出范围' }
  if (!mediaAction && mediaSkipByAmount === undefined && mediaSkipToTime === undefined) {
    return { reason: '媒体运行时动作暂不支持' }
  }
  return {
    action: {
      kind: 'media',
      ...(target ? { target } : {}),
      ...(mediaAction ? { mediaAction } : {}),
      ...(mediaSkipByAmount !== undefined ? { mediaSkipByAmount } : {}),
      ...(mediaSkipToTime !== undefined ? { mediaSkipToTime } : {}),
    },
  }
}

function playableSetVariable(
  action: Record<string, unknown>,
  ctx: MapContext,
  budget: { nodes: number },
): { action: PrototypeAction } | { reason: string } {
  const targetRef = action.targetVariable ?? action.targetVariableID ?? action.variableId ?? action.target
  const resolved = ctx.catalog.resolveVariable(targetRef)
  if (!resolved) return { reason: '目标变量无法解析' }
  const rawMode = action.targetVariableModeID ?? action.targetVariableModeId
  let modeId: string | undefined
  if (rawMode !== undefined) {
    modeId = ctx.catalog.resolveMode(resolved.info.collection, rawMode)
    if (!modeId) return { reason: '目标变量模式不存在' }
  }
  const data = action.targetVariableData ?? action.targetVariableValue ?? action.value
  if (data === undefined) return { reason: '缺少变量赋值内容' }
  if (isExprOrAliasData(data)) {
    const exprResult = mapVariableExpr(data, ctx, 0, budget)
    if ('reason' in exprResult) return exprResult
    if (exprResult.kind !== resolved.info.kind && !(resolved.info.kind === 'color' && exprResult.kind === 'string')) {
      return { reason: '变量表达式类型不匹配' }
    }
    return {
      action: {
        kind: 'set-variable',
        target: resolved.id,
        ...(modeId ? { targetVariable: resolved.id, targetVariableModeId: modeId } : {}),
        expression: exprResult.expr,
      },
    }
  }
  const displayP3 = ctx.doc.colorManagement?.documentSpace === 'display-p3'
  const managed = Boolean(ctx.doc.colorManagement)
  const literal = extractLiteralForKind(data, resolved.info.kind, displayP3, managed)
  if (literal === undefined) return { reason: '变量字面量类型不匹配' }
  return {
    action: {
      kind: 'set-variable',
      target: resolved.id,
      ...(modeId ? { targetVariable: resolved.id, targetVariableModeId: modeId } : {}),
      value: literal,
    },
  }
}

function playableSetVariableMode(
  action: Record<string, unknown>,
  ctx: MapContext,
): { action: PrototypeAction } | { reason: string } {
  const setVal = action.targetVariableSetID ?? action.targetVariableSetId ?? action.variableCollectionId
  const setKey = stringOf(action.targetVariableSetKey)
  const collectionId = ctx.catalog.resolveCollection(setVal, setKey)
  if (!collectionId) return { reason: '目标变量集合不存在' }
  const modeVal = action.targetVariableModeID ?? action.targetVariableModeId ?? action.variableModeId
  const modeName = ctx.catalog.resolveMode(collectionId, modeVal)
  if (!modeName) return { reason: '目标变量集合模式不存在' }
  const targetRef = action.transitionNodeID ?? action.targetNodeId ?? action.targetNodeID
  let targetNodeId: string | undefined
  if (targetRef !== undefined && targetRef !== null) {
    const g = objectOf(targetRef)
    const isNullGuid = g && g.sessionID === 4294967295 && g.localID === 4294967295
    if (!isNullGuid) {
      targetNodeId = ctx.resolve(targetRef)
      if (!targetNodeId) return { reason: '目标节点不存在' }
    }
  }
  return {
    action: {
      kind: 'set-variable',
      targetVariableSetId: collectionId,
      targetVariableModeId: modeName,
      ...(targetNodeId ? { targetNodeId } : {}),
    },
  }
}

function playableConditional(
  action: Record<string, unknown>,
  ctx: MapContext,
  depth: number,
  budget: { nodes: number },
): { action: PrototypeAction } | { reason: string } {
  const rawBlocks = Array.isArray(action.conditionalActions)
    ? action.conditionalActions
    : Array.isArray(action.conditionalBlocks)
      ? action.conditionalBlocks
      : undefined
  if (!rawBlocks?.length) return { reason: '缺少条件分支定义' }
  if (depth + 1 > 16 || rawBlocks.length > 33) return { reason: '条件分支嵌套过深' }
  const arms: Array<{ expr: Expr; thenActions: PrototypeAction[] }> = []
  let elseActions: PrototypeAction[] = []
  for (let idx = 0; idx < rawBlocks.length; idx++) {
    const block = objectOf(rawBlocks[idx])
    if (!block) return { reason: '条件块格式无效' }
    const branchActions = Array.isArray(block.actions) ? block.actions : []
    if (block.condition != null) {
      const exprResult = mapVariableExpr(block.condition, ctx, 0, budget)
      if ('reason' in exprResult) return exprResult
      if (exprResult.kind !== 'boolean') return { reason: '条件表达式必须返回布尔值' }
      const mappedBranch = playableActionList(branchActions, ctx, depth + 1, budget)
      if ('reason' in mappedBranch) return mappedBranch
      arms.push({ expr: exprResult.expr, thenActions: mappedBranch.actions })
    } else {
      if (idx + 1 !== rawBlocks.length || !arms.length) return { reason: '无条件 else 分支位置无效' }
      const mappedElse = playableActionList(branchActions, ctx, depth + 1, budget)
      if ('reason' in mappedElse) return mappedElse
      elseActions = mappedElse.actions
    }
  }
  if (!arms.length) return { reason: '缺少有效条件表达式' }
  const [primary, ...rest] = arms
  const elseIf: ConditionalBranch[] = rest.map(arm => ({ condition: arm.expr, actions: arm.thenActions }))
  return {
    action: {
      kind: 'if',
      expression: primary.expr,
      thenActions: primary.thenActions,
      ...(elseIf.length ? { elseIf } : {}),
      elseActions,
    },
  }
}

function isExprOrAliasData(data: unknown): boolean {
  const obj = objectOf(data)
  if (!obj) return false
  if (obj.dataType === 'EXPRESSION' || obj.dataType === 'ALIAS') return true
  const inner = objectOf(obj.value) ?? obj
  return inner.expressionValue !== undefined || inner.alias !== undefined || inner.variableAlias !== undefined
}

function mapVariableExpr(
  data: unknown,
  ctx: MapContext,
  depth: number,
  budget: { nodes: number },
): { expr: Expr; kind: 'number' | 'string' | 'boolean' | 'color' } | { reason: string } {
  budget.nodes += 1
  if (depth > 16 || budget.nodes > 256) return { reason: '表达式深度或节点预算超限' }
  const obj = objectOf(data)
  const dt = stringOf(obj?.dataType)
  const inner = obj?.value !== undefined ? obj.value : data
  const innerObj = objectOf(inner)

  if (dt === 'ALIAS' || innerObj?.alias !== undefined || innerObj?.variableAlias !== undefined) {
    const aliasRef = innerObj?.alias ?? innerObj?.variableAlias ?? inner
    const resolved = ctx.catalog.resolveVariable(aliasRef)
    if (!resolved) return { reason: '表达式引用的变量不存在' }
    if (resolved.info.kind !== 'number' && resolved.info.kind !== 'string' &&
        resolved.info.kind !== 'boolean' && resolved.info.kind !== 'color') {
      return { reason: '表达式不支持该变量类型' }
    }
    return { expr: { kind: 'variable', id: resolved.id }, kind: resolved.info.kind }
  }

  if (dt === 'EXPRESSION' || innerObj?.expressionValue !== undefined) {
    const exprObj = objectOf(innerObj?.expressionValue) ?? innerObj
    const func = stringOf(exprObj?.expressionFunction)
    const args = Array.isArray(exprObj?.expressionArguments) ? exprObj.expressionArguments : undefined
    if (!func || !args) return { reason: '表达式函数结构不完整' }
    if (func === 'NOT' || func === 'NEGATE' || func === 'STRINGIFY') {
      if (args.length !== 1) return { reason: '一元表达式参数数量错误' }
      const arg = mapVariableExpr(args[0], ctx, depth + 1, budget)
      if ('reason' in arg) return arg
      if (func === 'STRINGIFY') {
        return { expr: { kind: 'unary', op: 'stringify', arg: arg.expr }, kind: 'string' }
      }
      const op = func === 'NOT' ? 'not' : 'negate'
      const expected = func === 'NOT' ? 'boolean' : 'number'
      if (arg.kind !== expected) return { reason: '一元表达式操作数类型不匹配' }
      return { expr: { kind: 'unary', op, arg: arg.expr }, kind: expected }
    }
    if (func === 'TERNARY') {
      if (args.length !== 3) return { reason: '三元表达式参数数量错误' }
      const cond = mapVariableExpr(args[0], ctx, depth + 1, budget)
      if ('reason' in cond) return cond
      if (cond.kind !== 'boolean') return { reason: '三元表达式条件必须是布尔值' }
      const thenExpr = mapVariableExpr(args[1], ctx, depth + 1, budget)
      if ('reason' in thenExpr) return thenExpr
      const elseExpr = mapVariableExpr(args[2], ctx, depth + 1, budget)
      if ('reason' in elseExpr) return elseExpr
      let outKind: 'number' | 'string' | 'boolean' | 'color'
      if (thenExpr.kind === elseExpr.kind) outKind = thenExpr.kind
      else if ((thenExpr.kind === 'color' && elseExpr.kind === 'string') ||
               (thenExpr.kind === 'string' && elseExpr.kind === 'color')) outKind = 'color'
      else return { reason: '三元表达式分支类型不一致' }
      return { expr: { kind: 'ternary', cond: cond.expr, thenExpr: thenExpr.expr, elseExpr: elseExpr.expr }, kind: outKind }
    }
    if ([
      'ADDITION', 'SUBTRACTION', 'MULTIPLY', 'DIVIDE',
      'EQUALS', 'NOT_EQUAL', 'LESS_THAN', 'LESS_THAN_OR_EQUAL',
      'GREATER_THAN', 'GREATER_THAN_OR_EQUAL', 'AND', 'OR',
    ].includes(func)) {
      if (args.length !== 2) return { reason: '二元表达式参数数量错误' }
      const left = mapVariableExpr(args[0], ctx, depth + 1, budget)
      if ('reason' in left) return left
      const right = mapVariableExpr(args[1], ctx, depth + 1, budget)
      if ('reason' in right) return right
      const colorStringEq = (func === 'EQUALS' || func === 'NOT_EQUAL') &&
        ((left.kind === 'color' && right.kind === 'string') || (left.kind === 'string' && right.kind === 'color'))
      if (left.kind !== right.kind && !colorStringEq) return { reason: '二元表达式左右类型不一致' }
      let op: Extract<Expr, { kind: 'binary' }>['op'] | undefined
      let outKind: 'number' | 'string' | 'boolean' | undefined
      if (func === 'ADDITION' && left.kind === 'string') { op = 'concat'; outKind = 'string' }
      else if (func === 'ADDITION' && left.kind === 'number') { op = 'add'; outKind = 'number' }
      else if (func === 'SUBTRACTION' && left.kind === 'number') { op = 'subtract'; outKind = 'number' }
      else if (func === 'MULTIPLY' && left.kind === 'number') { op = 'multiply'; outKind = 'number' }
      else if (func === 'DIVIDE' && left.kind === 'number') { op = 'divide'; outKind = 'number' }
      else if (func === 'LESS_THAN' && left.kind === 'number') { op = 'lt'; outKind = 'boolean' }
      else if (func === 'LESS_THAN_OR_EQUAL' && left.kind === 'number') { op = 'lte'; outKind = 'boolean' }
      else if (func === 'GREATER_THAN' && left.kind === 'number') { op = 'gt'; outKind = 'boolean' }
      else if (func === 'GREATER_THAN_OR_EQUAL' && left.kind === 'number') { op = 'gte'; outKind = 'boolean' }
      else if (func === 'AND' && left.kind === 'boolean') { op = 'and'; outKind = 'boolean' }
      else if (func === 'OR' && left.kind === 'boolean') { op = 'or'; outKind = 'boolean' }
      else if (func === 'EQUALS') { op = 'eq'; outKind = 'boolean' }
      else if (func === 'NOT_EQUAL') { op = 'ne'; outKind = 'boolean' }
      if (!op || !outKind) return { reason: `不支持的二元运算 ${func}` }
      return { expr: { kind: 'binary', op, left: left.expr, right: right.expr }, kind: outKind }
    }
    return { reason: `不支持的表达式函数 ${func}` }
  }

  const boolVal = typeof inner === 'boolean' ? inner : typeof innerObj?.boolValue === 'boolean' ? innerObj.boolValue : undefined
  if (boolVal !== undefined) return { expr: { kind: 'literal', value: boolVal }, kind: 'boolean' }

  const numVal = numberOf(inner) ?? numberOf(innerObj?.floatValue) ?? numberOf(innerObj?.numberValue)
  if (numVal !== undefined) {
    if (Math.abs(numVal) > 1e12) return { reason: '表达式数值超出上限' }
    return { expr: { kind: 'literal', value: numVal }, kind: 'number' }
  }

  const strVal = extractStringValue(inner)
  if (strVal !== undefined) {
    if (utf8ByteLength(strVal) > 4096) return { reason: '表达式字符串超出长度上限' }
    return { expr: { kind: 'literal', value: strVal }, kind: 'string' }
  }

  if (dt === 'COLOR' || innerObj?.colorValue !== undefined) {
    const displayP3 = ctx.doc.colorManagement?.documentSpace === 'display-p3'
    const managed = Boolean(ctx.doc.colorManagement)
    const colorLit = extractLiteralForKind(data, 'color', displayP3, managed)
    if (typeof colorLit === 'string') return { expr: { kind: 'literal', value: colorLit }, kind: 'color' }
  }

  return { reason: '不支持的表达式操作数' }
}

function extractStringValue(inner: unknown): string | undefined {
  if (typeof inner === 'string') return inner
  const obj = objectOf(inner)
  if (!obj) return undefined
  if (typeof obj.textValue === 'string') return obj.textValue
  const tv = objectOf(obj.textValue)
  if (typeof tv?.characters === 'string') return tv.characters
  const tdv = objectOf(obj.textDataValue)
  if (typeof tdv?.characters === 'string') return tdv.characters
  if (typeof obj.stringValue === 'string') return obj.stringValue
  return undefined
}

function extractLiteralForKind(
  data: unknown,
  kind: string,
  displayP3 = false,
  managed = displayP3,
): string | number | boolean | undefined {
  const outer = objectOf(data)
  const inner = outer?.value !== undefined ? outer.value : data
  const innerObj = objectOf(inner)
  if (kind === 'boolean') {
    if (typeof inner === 'boolean') return inner
    if (typeof innerObj?.boolValue === 'boolean') return innerObj.boolValue
    return undefined
  }
  if (kind === 'number') {
    const n = numberOf(inner) ?? numberOf(innerObj?.floatValue) ?? numberOf(innerObj?.numberValue)
    return n !== undefined && Math.abs(n) <= 1e12 ? n : undefined
  }
  if (kind === 'timing') {
    const raw = numberOf(inner) ?? numberOf(innerObj?.floatValue) ?? numberOf(innerObj?.numberValue) ?? numberOf(innerObj?.timingValue)
    if (raw === undefined || raw < 0) return undefined
    const rawMs = typeof inner === 'number' ? raw : raw * 1000
    const rounded = Math.round(rawMs)
    const ms = Math.abs(rawMs - rounded) < 1e-3 ? rounded : rawMs
    return ms >= 0 && ms <= 1e7 ? ms : undefined
  }
  if (kind === 'easing') {
    const ev = objectOf(innerObj?.easingValue)
    if (ev) {
      const et = stringOf(ev.easingType) ?? stringOf(ev.type)
      if (et === 'CUSTOM_CUBIC') {
        const nested = objectOf(ev.easingValue) ?? ev
        const bez = objectOf(nested.bezierEasing) ?? objectOf(nested.easingFunctionCubicBezier)
        const p1x = numberOf(bez?.p1x ?? bez?.x1), p1y = numberOf(bez?.p1y ?? bez?.y1)
        const p2x = numberOf(bez?.p2x ?? bez?.x2), p2y = numberOf(bez?.p2y ?? bez?.y2)
        if (p1x !== undefined && p1y !== undefined && p2x !== undefined && p2y !== undefined &&
            p1x >= 0 && p1x <= 1 && p2x >= 0 && p2x <= 1 && Math.abs(p1y) <= 10 && Math.abs(p2y) <= 10) {
          const pts = [p1x, p1y, p2x, p2y].map(v => {
            const r = Number(v.toPrecision(7))
            return String(Object.is(r, -0) ? 0 : r)
          })
          return `cubic-bezier(${pts.join(', ')})`
        }
      }
      const mapped = easingCurveForSource(et, ev)
      if (mapped) return mapped === 'gentle-spring' || mapped === 'custom-spring' ? 'spring' : mapped
    }
    const str = extractStringValue(inner)
    if (str !== undefined) {
      if (isPrototypeEasing(str)) return str === 'gentle-spring' || str === 'custom-spring' ? 'spring' : str
      const mapped = easingCurve(str)
      if (mapped) return mapped === 'gentle-spring' || mapped === 'custom-spring' ? 'spring' : mapped
    }
    return undefined
  }
  if (kind === 'color') {
    const str = extractStringValue(inner)
    if (str !== undefined && str.length > 0) return validColor(str, managed) ? str : undefined
    const c = objectOf(innerObj?.colorValue) ?? innerObj
    const r = numberOf(c?.r), g = numberOf(c?.g), b = numberOf(c?.b)
    const a = c?.a === undefined ? 1 : numberOf(c.a)
    if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined
    if ([r, g, b, a].some(v => v < 0 || v > 1)) return undefined
    if (displayP3) return `color(display-p3 ${r} ${g} ${b} / ${a})`
    if (Math.abs(a - 1) < 1e-6) {
      return '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
    }
    return `color(srgb ${r} ${g} ${b} / ${a})`
  }
  const str = extractStringValue(inner)
  if (str === undefined || utf8ByteLength(str) > 4096) return undefined
  return str
}

function springPresetForEasingType(kind: string | undefined): SpringPreset | undefined {
  switch (kind) {
    case 'GENTLE':
    case 'GENTLE_SPRING': return 'gentle'
    case 'QUICK':
    case 'SPRING_PRESET_ONE': return 'quick'
    case 'BOUNCY':
    case 'SPRING_PRESET_TWO': return 'bouncy'
    case 'SLOW':
    case 'SPRING_PRESET_THREE': return 'slow'
    case 'CUSTOM_SPRING': return 'custom'
    default: return undefined
  }
}

function springParamsForSource(kind: string | undefined, source: Record<string, unknown>): PrototypeAction['springParams'] | undefined {
  if (!kind || !['SPRING', 'CUSTOM_SPRING', 'GENTLE', 'GENTLE_SPRING', 'QUICK', 'SPRING_PRESET_ONE', 'BOUNCY', 'SPRING_PRESET_TWO', 'SLOW', 'SPRING_PRESET_THREE'].includes(kind)) {
    return undefined
  }
  const fn = source.easingFunction
  if (!Array.isArray(fn) || fn.length < 3) return undefined
  const mass = numberOf(fn[0]), stiffness = numberOf(fn[1]), damping = numberOf(fn[2])
  if (mass === undefined || stiffness === undefined || damping === undefined) return undefined
  if (mass < 0.01 || mass > 100 || stiffness < 1 || stiffness > 10000 || damping < 0.1 || damping > 1000) return undefined
  const clean = (v: number) => {
    const r = Number(v.toPrecision(7))
    return Object.is(r, -0) ? 0 : r
  }
  const rawVel = fn.length >= 4 ? numberOf(fn[3]) : undefined
  const initialVelocity = rawVel !== undefined && Math.abs(rawVel) <= 1e6 && rawVel !== 0 ? clean(rawVel) : undefined
  return {
    mass: clean(mass),
    stiffness: clean(stiffness),
    damping: clean(damping),
    ...(initialVelocity !== undefined ? { initialVelocity } : {}),
  }
}

function styled(action: PrototypeAction, source: Record<string, unknown>, ctx: MapContext): PrototypeAction | undefined {
  const nested = objectOf(source.transition)
  const transition = stringOf(source.transitionType) ?? (nested ? stringOf(nested.type) : undefined) ?? stringOf(source.transition)
  let style: PrototypeAction['transitionStyle']
  switch (transition) {
    case undefined:
    case 'SMART_ANIMATE':
    case 'MAGIC_MOVE':
    case 'SCROLL_ANIMATE':
      break
    case 'INSTANT_TRANSITION':
    case 'INSTANT':
      style = 'none'
      break
    case 'DISSOLVE':
    case 'FADE':
      style = 'dissolve'
      break
    case 'SLIDE_FROM_LEFT': style = 'slide-left'; break
    case 'SLIDE_FROM_RIGHT': style = 'slide-right'; break
    case 'SLIDE_FROM_TOP': style = 'slide-top'; break
    case 'SLIDE_FROM_BOTTOM': style = 'slide-bottom'; break
    case 'SLIDE_OUT_TO_LEFT': style = 'slide-out-left'; break
    case 'SLIDE_OUT_TO_RIGHT': style = 'slide-out-right'; break
    case 'SLIDE_OUT_TO_TOP': style = 'slide-out-top'; break
    case 'SLIDE_OUT_TO_BOTTOM': style = 'slide-out-bottom'; break
    case 'PUSH_FROM_LEFT': style = 'push-right'; break
    case 'PUSH_FROM_RIGHT': style = 'push-left'; break
    case 'PUSH_FROM_TOP': style = 'push-bottom'; break
    case 'PUSH_FROM_BOTTOM': style = 'push-top'; break
    case 'MOVE_FROM_LEFT': style = 'move-in-right'; break
    case 'MOVE_FROM_RIGHT': style = 'move-in-left'; break
    case 'MOVE_FROM_TOP': style = 'move-in-bottom'; break
    case 'MOVE_FROM_BOTTOM': style = 'move-in-top'; break
    case 'MOVE_OUT_TO_LEFT': style = 'move-out-left'; break
    case 'MOVE_OUT_TO_RIGHT': style = 'move-out-right'; break
    case 'MOVE_OUT_TO_TOP': style = 'move-out-top'; break
    case 'MOVE_OUT_TO_BOTTOM': style = 'move-out-bottom'; break
    default: return
  }
  if (action.kind === 'change-to' && style && style !== 'none' && style !== 'dissolve') return
  const duration = numberOf(source.transitionDuration) ?? (nested ? numberOf(nested.duration) : undefined)
  const durationMs = duration === undefined ? 0 : secondsToMs(duration)
  if (durationMs === undefined) return
  if (style && (
    action.kind === 'navigate' || action.kind === 'back' || action.kind === 'swap-with' || action.kind === 'swap-overlay' || action.kind === 'change-to' || action.kind === 'overlay'
  )) {
    action.transitionStyle = style
  }
  action.durationMs = style === 'none' ? 0 : durationMs
  if (style !== 'none' && source.easingType !== undefined) {
    const rawEasing = stringOf(source.easingType)
    const curve = easingCurveForSource(rawEasing, source)
    if (!curve) return
    action.easingCurve = curve
    const preset = springPresetForEasingType(rawEasing)
    if (preset) action.springPreset = preset
    const params = springParamsForSource(rawEasing, source)
    if (params) action.springParams = params
  }
  if (source.transitionDurationVar != null) {
    const varRef = objectOf(source.transitionDurationVar)
    const alias = varRef?.value !== undefined ? (objectOf(varRef.value)?.alias ?? varRef.value) : source.transitionDurationVar
    const resolved = ctx.catalog.resolveVariable(alias)
    if (resolved && (resolved.info.kind === 'number' || resolved.info.kind === 'timing')) {
      action.transitionDurationVar = resolved.id
    }
  }
  if (source.transitionEasingVar != null) {
    const varRef = objectOf(source.transitionEasingVar)
    const alias = varRef?.value !== undefined ? (objectOf(varRef.value)?.alias ?? varRef.value) : source.transitionEasingVar
    const resolved = ctx.catalog.resolveVariable(alias)
    if (resolved && (resolved.info.kind === 'easing' || resolved.info.kind === 'string')) {
      action.transitionEasingVar = resolved.id
    }
  }
  if (typeof source.transitionShouldSmartAnimate === 'boolean') {
    action.transitionShouldSmartAnimate = source.transitionShouldSmartAnimate
  }
  if (typeof source.transitionPreserveScroll === 'boolean') {
    action.transitionPreserveScroll = source.transitionPreserveScroll
  }
  if (typeof source.transitionResetScrollPosition === 'boolean') {
    action.transitionResetScrollPosition = source.transitionResetScrollPosition
  }
  if (typeof source.transitionResetInteractiveComponents === 'boolean') {
    action.transitionResetInteractiveComponents = source.transitionResetInteractiveComponents
  }
  if (typeof source.transitionResetVideoPosition === 'boolean') {
    action.transitionResetVideoPosition = source.transitionResetVideoPosition
  }
  return action
}

function secondsToMs(seconds: number): number | undefined {
  if (!Number.isFinite(seconds) || seconds < 0) return
  const ms = Math.round(seconds * 1000)
  if (ms < 0 || ms > 10000) return
  return ms
}

function easingCurve(kind: string | undefined): PrototypeAction['easingCurve'] | undefined {
  switch (kind) {
    case 'LINEAR':
    case 'HOLD': return 'linear'
    case 'EASE_IN':
    case 'IN_CUBIC': return 'ease-in'
    case 'OUT_CUBIC':
    case 'EASE_OUT': return 'ease-out'
    case 'INOUT_CUBIC':
    case 'EASE_IN_AND_OUT':
    case 'EASE_IN_OUT': return 'ease-in-out'
    case 'SPRING': return 'spring'
    case 'CUSTOM_SPRING': return 'custom-spring'
    case 'GENTLE':
    case 'GENTLE_SPRING': return 'gentle-spring'
    case 'QUICK':
    case 'SPRING_PRESET_ONE': return 'quick-spring'
    case 'BOUNCY':
    case 'SPRING_PRESET_TWO': return 'bouncy-spring'
    case 'SLOW':
    case 'SPRING_PRESET_THREE': return 'slow-spring'
    case 'IN_BACK_CUBIC': return 'cubic-bezier(0.3, -0.05, 0.7, -0.5)'
    case 'OUT_BACK_CUBIC': return 'cubic-bezier(0.45, 1.45, 0.8, 1)'
    case 'INOUT_BACK_CUBIC': return 'cubic-bezier(0.7, -0.4, 0.4, 1.4)'
    default: return
  }
}

function easingCurveForSource(kind: string | undefined, source: Record<string, unknown>): PrototypeAction['easingCurve'] | undefined {
  const named = easingCurve(kind)
  if (named) return named
  if (kind === 'CUSTOM_CUBIC') {
    const fn = source.easingFunction
    if (Array.isArray(fn) && fn.length === 4) {
      const pts = fn.map(Number)
      if (pts.every(Number.isFinite) && pts[0] >= 0 && pts[0] <= 1 && pts[2] >= 0 && pts[2] <= 1 &&
          Math.abs(pts[1]) <= 10 && Math.abs(pts[3]) <= 10) {
        const formatted = pts.map(value => {
          const rounded = Number(value.toPrecision(7))
          return String(Object.is(rounded, -0) ? 0 : rounded)
        })
        return `cubic-bezier(${formatted.join(', ')})`
      }
    }
    return 'ease-in-out'
  }
  return undefined
}

function mediaHitTimeMs(event: Record<string, unknown>): number | undefined {
  if (event.mediaHitTimeMs !== undefined) {
    const direct = numberOf(event.mediaHitTimeMs)
    return direct !== undefined && direct >= 0 && direct <= 3_600_000 ? Math.round(direct) : undefined
  }
  const raw = event.mediaHitTime !== undefined
    ? numberOf(event.mediaHitTime)
    : numberOf(event.mediaHitTimeSeconds)
  if (raw === undefined || raw < 0) return undefined
  const ms = Math.round(raw * 1000)
  return ms >= 0 && ms <= 3_600_000 ? ms : undefined
}

function delayMs(event: Record<string, unknown>): number | undefined {
  const raw = numberOf(event.transitionTimeout) ?? numberOf(event.interactionDuration)
  if (raw === undefined) return
  if (!Number.isFinite(raw) || raw < 0) return
  const ms = raw * 1000
  if (ms > 3_600_000) return
  return Math.round(ms)
}

function prototypeBaseKeyFromCode(code: number): string | undefined {
  if (code === 13) return 'Enter'
  if (code === 8) return 'Backspace'
  if (code === 9) return 'Tab'
  if (code === 27) return 'Escape'
  if (code === 32) return 'Space'
  if (code === 33) return 'PageUp'
  if (code === 34) return 'PageDown'
  if (code === 35) return 'End'
  if (code === 36) return 'Home'
  if (code === 37) return 'ArrowLeft'
  if (code === 38) return 'ArrowUp'
  if (code === 39) return 'ArrowRight'
  if (code === 40) return 'ArrowDown'
  if (code === 46) return 'Delete'
  if (code >= 112 && code <= 123) return `F${code - 111}`
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code)
  if (code === 189 || code === 173) return '-'
  if (code === 187 || code === 61) return '='
  if (code === 191) return '/'
  return undefined
}

function prototypeModifierFromCode(code: number): PrototypeKeyModifier | undefined {
  if (code === 16) return 'Shift'
  if (code === 17) return 'Ctrl'
  if (code === 18) return 'Alt'
  if (code === 91 || code === 92 || code === 93 || code === 224) return 'Cmd'
  return undefined
}

function prototypeKey(event: Record<string, unknown>): string | undefined {
  const trigger = objectOf(event.keyTrigger)
  if (!trigger) return
  const device = stringOf(trigger.triggerDevice) ?? 'KEYBOARD'
  const codes = Array.isArray(trigger.keyCodes) ? trigger.keyCodes.filter((value): value is number => Number.isInteger(value)) : []
  if (device !== 'KEYBOARD') {
    const button = codes[0] ?? 0
    return button >= 0 && button <= 16 ? `Gamepad:${button}` : undefined
  }
  if (!codes.length) return undefined
  const modifiers: PrototypeKeyModifier[] = []
  let baseKey: string | undefined
  for (const code of codes) {
    const mod = prototypeModifierFromCode(code)
    if (mod) {
      if (!modifiers.includes(mod)) modifiers.push(mod)
      continue
    }
    const key = prototypeBaseKeyFromCode(code)
    if (!key || baseKey !== undefined) return undefined
    baseKey = key
  }
  if (!baseKey) return undefined
  return composePrototypeKey(modifiers, baseKey)
}

function receiptAction(trigger: string, raw: unknown, resolve: Resolve): Record<string, unknown> {
  const action = objectOf(raw) ?? {}
  const destination = action.transitionNodeID
  const connection = stringOf(action.connectionType) ?? stringOf(action.connection)
  return {
    trigger,
    destinationId: destination ? (resolve(destination) ?? sourceKey(destination) ?? null) : null,
    navigation: stringOf(action.navigationType) ?? null,
    transition: stringOf(action.transitionType) ?? null,
    duration: numberOf(action.transitionDuration) ?? null,
    ...(connection && connection !== 'INTERNAL_NODE' ? { connectionType: connection } : {}),
  }
}

function sourceKey(value: unknown): string {
  let item = objectOf(value)
  let seen: Set<object> | undefined
  while (item?.guid) {
    if (seen?.has(item)) return ''
    seen ??= new Set()
    seen.add(item)
    item = objectOf(item.guid)
  }
  if (!item) return ''
  if (item.sessionID === undefined || item.localID === undefined) return ''
  return `${item.sessionID}:${item.localID}`
}

function objectOf(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined
}
function text(value: Record<string, unknown>, key: string): string {
  return typeof value[key] === 'string' ? value[key] : ''
}
function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
