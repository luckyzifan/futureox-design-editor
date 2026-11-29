import type { DesignDocument } from './model'
import type { Interaction, PrototypeAction } from './prototype'

/** Desktop FIG import. Mirrors `fig_prototype::install_fig_prototype`: named
 * `prototypeStartingPoint` / `flowStartingPoints` become flows, and a basic
 * Click → Navigate becomes a playable interaction instead of a source receipt. */
export type FigPrototypeStatus = 'absent' | 'playable' | 'partial' | 'unplayable'
type Start = { node: string; name: string; order: string }
type Resolve = (value: unknown) => string | undefined

export function assembleFigPrototype(doc: DesignDocument, records: Map<string, unknown>, ids: Map<string, string>): {
  status: FigPrototypeStatus
  receipts: Array<{ id: string; prototypeFlow: string }>
  notes: string[]
} {
  const notes: string[] = []
  const resolve: Resolve = value => {
    const key = sourceKey(value)
    return key ? ids.get(key) : undefined
  }
  const pageStarts: Start[] = []
  const nodeStarts: Start[] = []
  for (const [source, raw] of records) {
    const record = objectOf(raw)
    if (!record) continue
    const points = record.flowStartingPoints
    if (Array.isArray(points)) {
      points.forEach((point, index) => {
        const item = objectOf(point)
        const node = item && resolve(item.nodeID ?? item.nodeId)
        if (node) pageStarts.push({ node, name: text(item, 'name'), order: String(index).padStart(6, '0') })
      })
    }
    if (record.prototypeStartingPoint && ids.get(source)) {
      const point = objectOf(record.prototypeStartingPoint) ?? {}
      nodeStarts.push({
        node: ids.get(source)!,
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

  const interactions: Record<string, Interaction[]> = {}
  const receipts: Array<{ id: string; prototypeFlow: string }> = []
  let seenInteractions = 0
  let failed = 0
  for (const [source, raw] of records) {
    const record = objectOf(raw)
    const id = ids.get(source)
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
      const played = playableInteraction(interaction, triggerName, actions, resolve)
      if (played) (interactions[id] ??= []).push(played)
      else {
        failed += 1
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
  const status: FigPrototypeStatus = seenInteractions === 0 && !flows.length && !startNode
    ? 'absent'
    : failed === 0
      ? 'playable'
      : failed === seenInteractions
        ? 'unplayable'
        : 'partial'
  return { status, receipts, notes }
}

function playableInteraction(interaction: Record<string, unknown>, triggerName: string, actions: unknown[], resolve: Resolve): Interaction | undefined {
  const event = objectOf(interaction.event) ?? {}
  const maintained = event.interactionMaintained === true
  const trigger = classifyTrigger(triggerName, maintained)
  if (!trigger) return
  const mapped: PrototypeAction[] = []
  for (const raw of actions) {
    const action = objectOf(raw)
    const played = action && playableAction(action, resolve)
    if (!played) return
    mapped.push(played)
  }
  const result: Interaction = { trigger, actions: mapped }
  if (trigger === 'key') {
    const key = prototypeKey(event)
    if (!key) return
    result.key = key
  }
  if (trigger === 'after-delay') {
    const delay = delayMs(event)
    if (delay === undefined && (event.transitionTimeout !== undefined || event.interactionDuration !== undefined)) return
    result.delayMs = delay ?? 0
  }
  if (maintained && (trigger === 'while-hovering' || trigger === 'while-pressing')) {
    if (mapped.some(action => action.kind === 'overlay')) result.endActions = [{ kind: 'close-overlay' }]
    else if (mapped.some(action => action.kind === 'navigate')) result.endActions = [{ kind: 'back' }]
  }
  return result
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

function playableAction(action: Record<string, unknown>, resolve: Resolve): PrototypeAction | undefined {
  const connection = stringOf(action.connectionType) ?? stringOf(action.connection) ?? 'INTERNAL_NODE'
  if (connection === 'BACK') return styled({ kind: 'back' }, action)
  if (connection === 'CLOSE') return { kind: 'close-overlay' }
  if (connection !== 'INTERNAL_NODE' && connection !== 'NONE') return
  const navigation = stringOf(action.navigationType) ?? stringOf(action.navigation) ?? 'NAVIGATE'
  const kind = navigation === 'NAVIGATE' ? 'navigate' : navigation === 'OVERLAY' ? 'overlay' : navigation === 'SCROLL_TO' ? 'scroll-to' : undefined
  if (!kind) return
  const target = resolve(action.transitionNodeID ?? action.destinationId ?? action.destinationID)
  if (!target) return
  const mapped = styled({ kind, target }, action)
  if (!mapped) return
  if (kind === 'overlay') {
    const position = objectOf(action.overlayRelativePosition)
    if (position) {
      const x = numberOf(position.x), y = numberOf(position.y)
      if (x === undefined || y === undefined || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) return
      mapped.overlayPosition = { origin: 'manual', x, y, padding: 0, background: true }
    }
  }
  return mapped
}

function styled(action: PrototypeAction, source: Record<string, unknown>): PrototypeAction | undefined {
  const nested = objectOf(source.transition)
  const transition = stringOf(source.transitionType) ?? (nested ? stringOf(nested.type) : undefined) ?? stringOf(source.transition)
  let style: PrototypeAction['transitionStyle']
  switch (transition) {
    case undefined:
    case 'SMART_ANIMATE':
    case 'MAGIC_MOVE':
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
    default: return
  }
  const duration = numberOf(source.transitionDuration) ?? (nested ? numberOf(nested.duration) : undefined)
  const durationMs = duration === undefined ? 0 : secondsToMs(duration)
  if (durationMs === undefined) return
  if (style && (action.kind === 'navigate' || action.kind === 'back')) action.transitionStyle = style
  action.durationMs = style === 'none' ? 0 : durationMs
  if (style !== 'none' && source.easingType !== undefined) {
    const curve = easingCurve(stringOf(source.easingType))
    if (!curve) return
    action.easingCurve = curve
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
    case 'LINEAR': return 'linear'
    case 'EASE_IN':
    case 'IN_CUBIC': return 'ease-in'
    case 'OUT_CUBIC':
    case 'EASE_OUT': return 'ease-out'
    case 'INOUT_CUBIC':
    case 'EASE_IN_AND_OUT':
    case 'EASE_IN_OUT': return 'ease-in-out'
    case 'SPRING':
    case 'GENTLE_SPRING': return 'spring'
    default: return
  }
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
  return {
    trigger,
    destinationId: destination ? (resolve(destination) ?? sourceKey(destination) ?? null) : null,
    navigation: stringOf(action.navigationType) ?? null,
    transition: stringOf(action.transitionType) ?? null,
    duration: numberOf(action.transitionDuration) ?? null,
  }
}

function sourceKey(value: unknown): string {
  const item = objectOf(value)
  if (!item) return ''
  if (item.guid) return sourceKey(item.guid)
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
