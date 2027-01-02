import type { DesignDocument } from './model'
import { directInteractionsOwnKeys, remapPrototypeExtendedKeys } from './prototype-key-bindings'
import type { Interaction } from './prototype'

export type SketchVisibility = { mode: 'show' | 'hide' | 'toggle'; trigger: 'hover' | 'press' | 'both' }

/** Native visibility is a self-targeted reaction, independent of navigation.
 * Other (e.g. conditional, cross-layer) reactions are left untouched. */
export function isSketchVisibility(id: string, event: Interaction) {
  if (event.condition || event.actions.length !== 1 || event.endActions?.length || event.delayMs) return false
  const [action] = event.actions
  if (action.kind !== 'set-visibility' || action.target !== id) return false
  return event.trigger === 'click' ? action.value === 'toggle'
    : (event.trigger === 'while-hovering' || event.trigger === 'while-pressing') &&
      (action.value === 'show' || action.value === 'hide')
}

export function sketchVisibility(doc: DesignDocument, id: string): SketchVisibility | undefined {
  const events = doc.prototype?.interactions[id]?.filter(event => isSketchVisibility(id, event))
  if (!events?.length || events.some(event => event.actions[0].value !== events[0].actions[0].value)) return
  const mode = events[0].actions[0].value as SketchVisibility['mode']
  const hover = events.some(event => event.trigger === 'while-hovering')
  const press = events.some(event => event.trigger === 'while-pressing')
  return { mode, trigger: hover && press ? 'both' : press ? 'press' : 'hover' }
}

export function setSketchVisibility(doc: DesignDocument, id: string, rule?: SketchVisibility) {
  const prototype = doc.prototype ??= { interactions: {} }
  const events = prototype.interactions[id] ?? []
  const list: Interaction[] = [], kept: number[] = []
  for (const [index, event] of events.entries()) {
    if (isSketchVisibility(id, event)) continue
    list.push(event)
    kept.push(index)
  }
  if (list.length !== events.length && directInteractionsOwnKeys(doc, id)) remapPrototypeExtendedKeys(doc, id, kept)
  if (rule) {
    if (doc.schemaVersion < 38) doc.schemaVersion = 38
    const triggers: Interaction['trigger'][] = rule.mode === 'toggle' ? ['click']
      : rule.trigger === 'both' ? ['while-hovering', 'while-pressing']
      : [rule.trigger === 'press' ? 'while-pressing' : 'while-hovering']
    for (const trigger of triggers)
      list.push({ trigger, actions: [{ kind: 'set-visibility', target: id, value: rule.mode }] })
  }
  if (list.length) prototype.interactions[id] = list
  else delete prototype.interactions[id]
}
