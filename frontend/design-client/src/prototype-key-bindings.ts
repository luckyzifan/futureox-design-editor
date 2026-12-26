/** Kernel-compatible storage & UI helpers for extended prototype key triggers
 * (Cmd/Ctrl/Alt/Shift combos, F1-F12, -, =, /, Delete, Home, End, PageUp, PageDown).
 * Base Rust-validated keys remain in `interaction.key`; extended keys store a
 * valid kernel fallback in `interaction.key` plus the exact canonical string in
 * `sketchContainers.nodeMetadata[nodeId].bindings.prototypeExtendedKeys`. */
import type { DesignDocument } from './model'
import type { Interaction } from './prototype'
import {
  composePrototypeKey,
  formatPrototypeKeyDisplay,
  isKernelPrototypeKey,
  normalizePrototypeKey,
  PROTOTYPE_KEY_MODIFIERS,
  splitPrototypeKey,
  type PrototypeKeyModifier,
} from './prototype-triggers'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export const PROTOTYPE_EXTENDED_KEYS_BINDING = 'prototypeExtendedKeys'

function parseExtendedKeyMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [indexKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^\d+$/.test(indexKey)) continue
      const normalized = normalizePrototypeKey(value)
      if (normalized && !isKernelPrototypeKey(normalized)) out[indexKey] = normalized
    }
    return out
  } catch (error) {
    void error
    return {}
  }
}

function writeExtendedKeyMap(doc: DesignDocument, nodeId: string, map: Record<string, string>) {
  const node = doc.nodes[nodeId]
  if (!node) return
  if (Object.keys(map).length) {
    setSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING, JSON.stringify(map))
  } else {
    deleteSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  }
}

export function readPrototypeExtendedKey(doc: DesignDocument, nodeId: string, index: number): string | undefined {
  const node = doc.nodes[nodeId]
  if (!node || !Number.isInteger(index) || index < 0) return undefined
  const map = parseExtendedKeyMap(readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING))
  return map[String(index)]
}

export function resolvePrototypeInteractionKey(
  doc: DesignDocument,
  nodeId: string,
  event: Pick<Interaction, 'trigger' | 'key'> | undefined,
  index: number,
): string | undefined {
  if (!event || event.trigger !== 'key') return undefined
  const extended = readPrototypeExtendedKey(doc, nodeId, index)
  if (extended) return extended
  return normalizePrototypeKey(event.key)
}

/** Hydrate extended key strings onto a node's interaction list copy for runtime
 * matching and inspection without mutating the authored document. */
export function hydratePrototypeExtendedKeys(
  doc: DesignDocument,
  nodeId: string,
  events: readonly Interaction[],
): Interaction[] {
  const node = doc.nodes[nodeId]
  if (!node || !events.length) return [...events]
  const raw = readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  if (!raw) return [...events]
  const map = parseExtendedKeyMap(raw)
  if (!Object.keys(map).length) return [...events]
  return events.map((event, index) => {
    if (event.trigger !== 'key') return event
    const extended = map[String(index)]
    return extended ? { ...event, key: extended } : event
  })
}

/** Write a canonical key (base, gamepad, function/punctuation, or modifier combo)
 * onto `doc.prototype.interactions[nodeId][index]` while guaranteeing that
 * `event.key` always satisfies Rust `validate_document_json`. */
export function writePrototypeInteractionKey(
  doc: DesignDocument,
  nodeId: string,
  index: number,
  rawKey: string,
  explicitEvent?: Interaction,
): boolean {
  const canonical = normalizePrototypeKey(rawKey)
  if (!canonical) return false
  const node = doc.nodes[nodeId]
  const list = doc.prototype?.interactions[nodeId]
  const event = explicitEvent ?? list?.[index]
  if (!node || !event || event.trigger !== 'key') return false
  const resolvedIndex = list ? list.indexOf(event) : index
  const map = parseExtendedKeyMap(readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING))
  if (isKernelPrototypeKey(canonical)) {
    event.key = canonical
    if (resolvedIndex >= 0) delete map[String(resolvedIndex)]
    writeExtendedKeyMap(doc, nodeId, map)
    return true
  }
  const split = splitPrototypeKey(canonical)
  event.key = split && isKernelPrototypeKey(split.baseKey) ? split.baseKey : 'Enter'
  if (resolvedIndex >= 0) {
    map[String(resolvedIndex)] = canonical
    writeExtendedKeyMap(doc, nodeId, map)
  }
  return true
}

export function clearPrototypeExtendedKeyAt(doc: DesignDocument, nodeId: string, index: number) {
  const node = doc.nodes[nodeId]
  if (!node || index < 0) return
  const raw = readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  if (!raw) return
  const map = parseExtendedKeyMap(raw)
  if (!Object.hasOwn(map, String(index))) return
  delete map[String(index)]
  writeExtendedKeyMap(doc, nodeId, map)
}

export function clearAllPrototypeExtendedKeys(doc: DesignDocument, nodeId: string) {
  const node = doc.nodes[nodeId]
  if (!node) return
  deleteSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
}

export function remapPrototypeExtendedKeys(
  doc: DesignDocument,
  nodeId: string,
  keptOriginalIndices: readonly number[],
) {
  const node = doc.nodes[nodeId]
  if (!node) return
  const raw = readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  if (!raw) return
  const map = parseExtendedKeyMap(raw)
  const next: Record<string, string> = {}
  keptOriginalIndices.forEach((oldIndex, newIndex) => {
    const value = map[String(oldIndex)]
    if (value !== undefined) next[String(newIndex)] = value
  })
  writeExtendedKeyMap(doc, nodeId, next)
}

export function shiftPrototypeExtendedKeysAfterRemove(doc: DesignDocument, nodeId: string, removedIndex: number) {
  const node = doc.nodes[nodeId]
  if (!node || removedIndex < 0) return
  const raw = readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  if (!raw) return
  const map = parseExtendedKeyMap(raw)
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(map)) {
    const idx = Number(key)
    if (idx === removedIndex) continue
    next[String(idx > removedIndex ? idx - 1 : idx)] = value
  }
  writeExtendedKeyMap(doc, nodeId, next)
}

export function togglePrototypeKeyModifier(
  currentKey: string | undefined,
  modifier: PrototypeKeyModifier,
): string | undefined {
  const split = splitPrototypeKey(currentKey ?? 'Enter')
  if (!split) return undefined
  const set = new Set(split.modifiers)
  if (set.has(modifier)) set.delete(modifier)
  else set.add(modifier)
  return composePrototypeKey([...set], split.baseKey)
}

export const KEY_MODIFIER_LABELS: Record<PrototypeKeyModifier, string> = {
  Cmd: '⌘',
  Ctrl: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
}

export { formatPrototypeKeyDisplay, PROTOTYPE_KEY_MODIFIERS, splitPrototypeKey, type PrototypeKeyModifier }
