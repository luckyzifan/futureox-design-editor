import { readFigOverlayFields } from './fig-overlay-settings'
import type { DesignDocument } from './model'
import { hasSchemaExtras, isPrototypeEasing, normalizeSafePrototypeUrl, type Interaction, type PrototypeAction } from './prototype'
import type { Expr } from './prototype-logic'
import { prototypeInteractionNeedsSchema38 } from './schema-features'

/** Desktop FIG import. Mirrors `fig_prototype::install_fig_prototype`: named
 * `prototypeStartingPoint` / `flowStartingPoints` become flows, and playable
 * Figma prototype actions (`NAVIGATE`, `OVERLAY`, `SWAP` / `SWAP_OVERLAY`,
 * `SWAP_STATE` / `CHANGE_TO`, `SCROLL_TO`, `BACK`, `CLOSE`, safe `URL`,
 * `SET_VARIABLE`, `SET_VARIABLE_MODE`, `CONDITIONAL`) become live interactions
 * while unsupported/unsafe actions stay inert `prototypeFlow` receipts. */
export type FigPrototypeStatus = 'absent' | 'playable' | 'partial' | 'unplayable'
type Start = { node: string; name: string; order: string }
type Resolve = (value: unknown) => string | undefined

type VariableInfo = { kind: string; collection: string }

class VariableCatalog {
  readonly variables = new Map<string, VariableInfo>()
  readonly keyToVar = new Map<string, string>()
  readonly setToCollection = new Map<string, string>()
  readonly collectionModes = new Map<string, string[]>()
  readonly modeGuidToName = new Map<string, string>()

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
      if (Array.isArray(record.variableSetModes)) {
        for (const modeItem of record.variableSetModes) {
          const mode = objectOf(modeItem)
          const name = typeof mode?.name === 'string' && mode.name ? mode.name : 'Mode'
          const modeGuid = mode ? sourceKey(mode.id) : ''
          if (modeGuid) this.modeGuidToName.set(modeGuid, name)
          if (!modes.includes(name)) modes.push(name)
        }
      }
      if (!modes.length) modes.push('Default')
      if (modes.length > 32) modes.length = 32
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
    if (typeof modeVal === 'string' && modeVal) {
      if (modes.includes(modeVal)) return modeVal
      const named = this.modeGuidToName.get(modeVal)
      if (named && modes.includes(named)) return named
    }
    const guid = sourceKey(modeVal)
    if (!guid) return undefined
    const named = this.modeGuidToName.get(guid)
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
    if (typeof value === 'string' && value) {
      return ids.get(value) ?? (doc.nodes[value] ? value : undefined)
    }
    const key = sourceKey(value)
    return key ? (ids.get(key) ?? (doc.nodes[key] ? key : undefined)) : undefined
  }
  const pageStarts: Start[] = []
  const nodeStarts: Start[] = []
  const frameOverlays: Array<{ id: string; settings: string }> = []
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
    const points = record.flowStartingPoints
    if (Array.isArray(points)) {
      points.forEach((point, index) => {
        const item = objectOf(point)
        const node = item && resolve(item.nodeID ?? item.nodeId)
        if (node) pageStarts.push({ node, name: text(item, 'name'), order: String(index).padStart(6, '0') })
      })
    }
    if (record.prototypeStartingPoint && mappedId) {
      const point = objectOf(record.prototypeStartingPoint) ?? {}
      nodeStarts.push({
        node: mappedId,
        name: text(point, 'name'),
        order: typeof point.position === 'string' ? point.position : '',
      })
    }
  }
  const chosen = pageStarts.length
    ? pageStarts
    : nodeStarts.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.node < b.node ? -1 : a.node > b.node ? 1 : 0)
  const flows: Array<{ id: string; name: string; startNode: string }> = []
  const seen = new Set<string>()
  let sequence = 1
  for (const start of chosen) {
    const node = doc.nodes[start.node]
    if (!node || node.kind !== 'frame' || node.instanceOrigin) {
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
    flows.push({ id: `fig-flow-${start.node}`, name, startNode: start.node })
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
      if (node?.kind === 'frame' && !node.instanceOrigin) {
        startNode = id
        break
      }
    }
  }
  if (Object.keys(interactions).length || flows.length || startNode) {
    doc.prototype = {
      ...(startNode ? { startNode } : {}),
      interactions,
      ...(flows.length ? { flows } : {}),
    }
  }
  let schemaFloor = 1
  if (Object.keys(interactions).length || flows.length || startNode) {
    schemaFloor = 4
    if (flows.length) schemaFloor = Math.max(schemaFloor, 35)
    for (const events of Object.values(interactions)) {
      for (const event of events) {
        if (prototypeInteractionNeedsSchema38(event)) schemaFloor = Math.max(schemaFloor, 38)
        if (['drag', 'key', 'mouse-down', 'mouse-up', 'while-hovering', 'while-pressing'].includes(event.trigger) || event.key || event.endActions?.length) {
          schemaFloor = Math.max(schemaFloor, 37)
        }
        const stack = [...event.actions, ...(event.endActions ?? [])]
        while (stack.length) {
          const a = stack.pop()!
          if (a.thenActions) stack.push(...a.thenActions)
          if (a.elseActions) stack.push(...a.elseActions)
          if (a.kind === 'media' || a.kind === 'set-visibility') {
            schemaFloor = Math.max(schemaFloor, 38)
          }
          if (a.kind === 'if' || a.expression !== undefined || a.thenActions !== undefined || a.elseActions !== undefined) {
            schemaFloor = Math.max(schemaFloor, 15)
          }
          if (a.transitionStyle !== undefined) schemaFloor = Math.max(schemaFloor, 20)
          if (a.easingCurve !== undefined || a.overlayPosition !== undefined || hasSchemaExtras(a)) {
            schemaFloor = Math.max(schemaFloor, 12)
          }
        }
      }
    }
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
  return undefined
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
  if (trigger === 'after-delay') {
    const delay = delayMs(event)
    if (delay === undefined && (event.transitionTimeout !== undefined || event.interactionDuration !== undefined)) {
      return { reason: '延迟时间超出范围' }
    }
    result.delayMs = delay ?? 0
  }
  if (maintained && (trigger === 'while-hovering' || trigger === 'while-pressing')) {
    if (mapped.actions.some(action => action.kind === 'overlay')) result.endActions = [{ kind: 'close-overlay' }]
    else if (mapped.actions.some(action => action.kind === 'navigate')) result.endActions = [{ kind: 'back' }]
    else {
      const change = mapped.actions.find(action => action.kind === 'change-to')
      const originVariant = change ? owningComponentId(ctx, sourceNodeId) : undefined
      if (change && originVariant && originVariant !== change.target) {
        result.endActions = [{
          kind: 'change-to',
          target: originVariant,
          ...(change.transitionStyle ? { transitionStyle: change.transitionStyle } : {}),
          ...(change.durationMs !== undefined ? { durationMs: change.durationMs } : {}),
          ...(change.easingCurve ? { easingCurve: change.easingCurve } : {}),
          ...(change.transitionShouldSmartAnimate !== undefined ? { transitionShouldSmartAnimate: change.transitionShouldSmartAnimate } : {}),
        }]
      }
    }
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
    case 'DRAG':
    case 'ON_DRAG': return 'drag'
    case 'ON_HOVER': return 'while-hovering'
    case 'ON_PRESS': return 'while-pressing'
    case 'ON_KEY_DOWN': return 'key'
    case 'AFTER_TIMEOUT': return 'after-delay'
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
    const mapped = styled({ kind: 'back' }, action)
    return mapped ? { action: mapped } : { reason: '不支持的返回过渡类型' }
  }
  if (connection === 'CLOSE') return { action: { kind: 'close-overlay' } }
  if (connection === 'URL' || connection === 'OPEN_URL' || connection === 'OPEN_LINK') {
    if (action.linkParam != null && action.connectionURL === undefined && action.url === undefined) {
      return { reason: '动态 linkParam 链接暂不支持' }
    }
    const rawUrl = stringOf(action.connectionURL) ?? stringOf(action.url) ?? stringOf(action.destinationUrl)
    if (!rawUrl) return { reason: '缺少外部链接地址' }
    const safeUrl = normalizeSafePrototypeUrl(rawUrl)
    if (!safeUrl) return { reason: '不安全或不支持的外部链接协议' }
    const openInNewTab = typeof action.openUrlInNewTab === 'boolean'
      ? action.openUrlInNewTab
      : typeof action.openInNewTab === 'boolean'
        ? action.openInNewTab
        : undefined
    return {
      action: {
        kind: 'open-link',
        url: safeUrl,
        ...(openInNewTab !== undefined ? { openInNewTab } : {}),
      },
    }
  }
  if (connection === 'SET_VARIABLE') return playableSetVariable(action, ctx, budget)
  if (connection === 'SET_VARIABLE_MODE') return playableSetVariableMode(action, ctx)
  if (connection === 'CONDITIONAL') return playableConditional(action, ctx, depth, budget)
  if (connection === 'UPDATE_MEDIA_RUNTIME') return playableMediaRuntime(action, ctx)
  if (connection === 'OBJECT_ANIMATION' || connection === 'UPDATE_ANIMATION_TIMELINE_STATE') {
    return { reason: '时间轴动画动作暂不支持' }
  }
  if (connection !== 'INTERNAL_NODE' && connection !== 'NONE') {
    return { reason: `不支持的连接类型 ${connection}` }
  }
  const navigation = stringOf(action.navigationType) ?? stringOf(action.navigation) ?? 'NAVIGATE'
  const kind: PrototypeAction['kind'] | undefined =
    navigation === 'NAVIGATE' ? 'navigate'
      : navigation === 'OVERLAY' ? 'overlay'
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
  const mapped = styled({ kind, target }, action)
  if (!mapped) return { reason: '不支持的过渡动画配置' }
  if (kind === 'overlay' || kind === 'swap-overlay') {
    const position = objectOf(action.overlayRelativePosition)
    if (position) {
      const x = numberOf(position.x), y = numberOf(position.y)
      if (x === undefined || y === undefined || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) {
        return { reason: '弹层坐标超出范围' }
      }
      mapped.overlayPosition = { origin: 'manual', x, y, padding: 0, background: true }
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
  const mediaAction = rawCmd ? mediaActionMap[rawCmd] : undefined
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
  const literal = extractLiteralForKind(data, resolved.info.kind)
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
  return {
    action: {
      kind: 'set-variable',
      targetVariableSetId: collectionId,
      targetVariableModeId: modeName,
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
  const hasElse = objectOf(rawBlocks.at(-1))?.condition == null
  const armCount = rawBlocks.length - Number(hasElse)
  if (depth + armCount > 16) return { reason: '条件分支嵌套过深' }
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
      const mappedBranch = playableActionList(branchActions, ctx, depth + 1 + idx, budget)
      if ('reason' in mappedBranch) return mappedBranch
      arms.push({ expr: exprResult.expr, thenActions: mappedBranch.actions })
    } else {
      if (idx + 1 !== rawBlocks.length || !arms.length) return { reason: '无条件 else 分支位置无效' }
      const mappedElse = playableActionList(branchActions, ctx, depth + idx, budget)
      if ('reason' in mappedElse) return mappedElse
      elseActions = mappedElse.actions
    }
  }
  if (!arms.length) return { reason: '缺少有效条件表达式' }
  let currentElse = elseActions
  while (arms.length) {
    const arm = arms.pop()!
    const folded: PrototypeAction = {
      kind: 'if',
      expression: arm.expr,
      thenActions: arm.thenActions,
      elseActions: currentElse,
    }
    if (!arms.length) return { action: folded }
    budget.nodes += 1
    if (budget.nodes > 256) return { reason: '动作节点预算超限' }
    currentElse = [folded]
  }
  return { reason: '空条件动作' }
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
      if (left.kind !== right.kind) return { reason: '二元表达式左右类型不一致' }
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
    if (new TextEncoder().encode(strVal).length > 4096) return { reason: '表达式字符串超出长度上限' }
    return { expr: { kind: 'literal', value: strVal }, kind: 'string' }
  }

  if (dt === 'COLOR' || innerObj?.colorValue !== undefined) {
    const colorLit = extractLiteralForKind(data, 'color')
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

function extractLiteralForKind(data: unknown, kind: string): string | number | boolean | undefined {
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
    const ms = typeof inner === 'number' ? raw : raw * 1000
    return ms >= 0 && ms <= 1e7 ? ms : undefined
  }
  if (kind === 'easing') {
    if (typeof inner === 'string') {
      if (isPrototypeEasing(inner)) return inner
      return easingCurve(inner)
    }
    const ev = objectOf(innerObj?.easingValue)
    return easingCurve(stringOf(ev?.easingType) ?? stringOf(ev?.type))
  }
  if (kind === 'color') {
    if (typeof inner === 'string' && inner) return inner
    const c = objectOf(innerObj?.colorValue) ?? innerObj
    const r = numberOf(c?.r), g = numberOf(c?.g), b = numberOf(c?.b)
    const a = c?.a === undefined ? 1 : numberOf(c.a)
    if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined
    if ([r, g, b, a].some(v => v < 0 || v > 1)) return undefined
    if (Math.abs(a - 1) < 1e-6) {
      return '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
    }
    return `color(srgb ${r} ${g} ${b} / ${a})`
  }
  const str = extractStringValue(inner)
  if (str === undefined || new TextEncoder().encode(str).length > 4096) return undefined
  return str
}

function styled(action: PrototypeAction, source: Record<string, unknown>): PrototypeAction | undefined {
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
    case 'SLIDE_FROM_LEFT':
    case 'PUSH_FROM_LEFT':
    case 'MOVE_FROM_LEFT':
    case 'SLIDE_OUT_TO_RIGHT':
    case 'MOVE_OUT_TO_RIGHT':
      style = 'slide-left'
      break
    case 'SLIDE_FROM_RIGHT':
    case 'PUSH_FROM_RIGHT':
    case 'MOVE_FROM_RIGHT':
    case 'SLIDE_OUT_TO_LEFT':
    case 'MOVE_OUT_TO_LEFT':
      style = 'slide-right'
      break
    case 'SLIDE_FROM_TOP':
    case 'PUSH_FROM_TOP':
    case 'MOVE_FROM_TOP':
    case 'SLIDE_OUT_TO_BOTTOM':
    case 'MOVE_OUT_TO_BOTTOM':
      style = 'slide-top'
      break
    case 'SLIDE_FROM_BOTTOM':
    case 'PUSH_FROM_BOTTOM':
    case 'MOVE_FROM_BOTTOM':
    case 'SLIDE_OUT_TO_TOP':
    case 'MOVE_OUT_TO_TOP':
      style = 'slide-bottom'
      break
    default: return
  }
  if (action.kind === 'change-to' && style && style !== 'none' && style !== 'dissolve') return
  const duration = numberOf(source.transitionDuration) ?? (nested ? numberOf(nested.duration) : undefined)
  const durationMs = duration === undefined ? 0 : secondsToMs(duration)
  if (durationMs === undefined) return
  if (style && (
    action.kind === 'navigate' || action.kind === 'back' || action.kind === 'swap-overlay' || action.kind === 'change-to' ||
    (action.kind === 'overlay' && style !== 'none' && style !== 'dissolve')
  )) {
    action.transitionStyle = style
  }
  action.durationMs = style === 'none' ? 0 : durationMs
  if (style !== 'none' && source.easingType !== undefined) {
    const curve = easingCurveForSource(stringOf(source.easingType), source)
    if (!curve) return
    action.easingCurve = curve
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
    case 'GENTLE_SPRING': return 'gentle-spring'
    case 'CUSTOM_SPRING': return 'custom-spring'
    case 'SPRING_PRESET_ONE': return 'quick-spring'
    case 'SPRING_PRESET_TWO': return 'bouncy-spring'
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

function delayMs(event: Record<string, unknown>): number | undefined {
  const raw = numberOf(event.transitionTimeout) ?? numberOf(event.interactionDuration)
  if (raw === undefined) return
  if (!Number.isFinite(raw) || raw < 0) return
  const ms = raw === 0 ? 0 : raw < 20 ? raw * 1000 : raw
  if (ms > 3_600_000) return
  return Math.round(ms)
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
  const code = codes[0]
  if (code === 13) return 'Enter'
  if (code === 8) return 'Backspace'
  if (code === 9) return 'Tab'
  if (code === 27) return 'Escape'
  if (code === 32) return 'Space'
  if (code === 37) return 'ArrowLeft'
  if (code === 38) return 'ArrowUp'
  if (code === 39) return 'ArrowRight'
  if (code === 40) return 'ArrowDown'
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code)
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
