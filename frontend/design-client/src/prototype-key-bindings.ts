/** Kernel-compatible storage & UI helpers for extended prototype key triggers
 * (Cmd/Ctrl/Alt/Shift combos, F1-F12, -, =, /, Delete, Home, End, PageUp, PageDown).
 * Base Rust-validated keys remain in `interaction.key`; extended keys store a
 * valid kernel fallback in `interaction.key` plus the exact canonical string in
 * `sketchContainers.nodeMetadata[nodeId].bindings.prototypeExtendedKeys`. */
import { emptySystem } from './design-system'
import { cloneValue } from './draft'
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
    const serialized = JSON.stringify(map)
    if (readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING) === serialized) return
    setSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING, serialized)
  } else {
    deleteSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  }
}

export function writePrototypeExtendedKeysMap(
  doc: DesignDocument,
  nodeId: string,
  entries: Readonly<Record<string, string>>,
) {
  const sanitized: Record<string, string> = {}
  for (const [indexKey, value] of Object.entries(entries)) {
    if (!/^\d+$/.test(indexKey)) continue
    const normalized = normalizePrototypeKey(value)
    if (normalized && !isKernelPrototypeKey(normalized)) sanitized[indexKey] = normalized
  }
  writeExtendedKeyMap(doc, nodeId, sanitized)
}

export function collectDetachedExtendedKey(
  doc: DesignDocument,
  sourceId: string,
  sourceIndex: number,
  event: Interaction,
  outIndex: number,
  outMap: Record<string, string>,
) {
  if (event.trigger !== 'key') return
  const ext = readPrototypeExtendedKey(doc, sourceId, sourceIndex)
  if (ext) {
    outMap[String(outIndex)] = ext
    return
  }
  const canonical = normalizePrototypeKey(event.key)
  if (canonical && !isKernelPrototypeKey(canonical)) {
    const split = splitPrototypeKey(canonical)
    event.key = split && isKernelPrototypeKey(split.baseKey) ? split.baseKey : 'Enter'
    outMap[String(outIndex)] = canonical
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

function ownedPrototypeInteractionList(doc: DesignDocument, nodeId: string): Interaction[] | undefined {
  const node = doc.nodes[nodeId]
  if (node) {
    const origin = node.instanceOrigin
    const fields = origin
      ? (doc.nodes[origin.owner]?.instance?.overrides?.[origin.key] ?? doc.nodes[origin.owner]?.instance?.overrides?.[origin.source])
      : node.instance?.overrides?.['$root']
    const raw = fields && Object.hasOwn(fields, 'prototypeInteractions') ? fields.prototypeInteractions : undefined
    if (Array.isArray(raw)) return raw as Interaction[]
  }
  return doc.prototype?.interactions[nodeId]
}

// A materialized child or nonempty root override owns the binding map
// even when the node also has direct interactions. Empty root overrides
// fall back to the direct list, as in effectivePrototypeInteractions.
export function directInteractionsOwnKeys(doc: DesignDocument, id: string) {
  const owned = ownedPrototypeInteractionList(doc, id)
  return owned === doc.prototype?.interactions[id] || (!doc.nodes[id]?.instanceOrigin && !owned?.length)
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
  const list = ownedPrototypeInteractionList(doc, nodeId)
  const event = explicitEvent ?? list?.[index]
  if (!node || !event || event.trigger !== 'key') return false
  const listIndex = list ? list.indexOf(event) : -1
  const resolvedIndex = listIndex >= 0 ? listIndex : index
  if (!Number.isInteger(resolvedIndex) || resolvedIndex < 0) return false
  const map = parseExtendedKeyMap(readSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING))
  if (isKernelPrototypeKey(canonical)) {
    event.key = canonical
    delete map[String(resolvedIndex)]
    writeExtendedKeyMap(doc, nodeId, map)
    return true
  }
  const split = splitPrototypeKey(canonical)
  event.key = split && isKernelPrototypeKey(split.baseKey) ? split.baseKey : 'Enter'
  map[String(resolvedIndex)] = canonical
  writeExtendedKeyMap(doc, nodeId, map)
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
  if (node) deleteSketchNodeBinding(doc, node, PROTOTYPE_EXTENDED_KEYS_BINDING)
  const containerMap = containerExtendedKeysMap(doc)
  if (containerMap && Object.hasOwn(containerMap, nodeId)) {
    delete containerMap[nodeId]
  }
}

function containerExtendedKeysMap(doc: DesignDocument): Record<string, unknown> | undefined {
  const raw = doc.designSystem?.sketchContainers?.[PROTOTYPE_EXTENDED_KEYS_BINDING]
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
}

/** Migrate extended prototype key bindings (both canonical `nodeMetadata` and
 * direct `sketchContainers.prototypeExtendedKeys`) from `oldId` to `newId`,
 * optionally reindexing inherited interactions appended after `existingCount`. */
export function migratePrototypeExtendedKeys(
  doc: DesignDocument,
  oldId: string,
  newId: string,
  options?: { existingCount?: number; keptOldIndices?: readonly number[] },
) {
  if (oldId === newId) return
  const existingCount = options?.existingCount ?? 0
  const keptOldIndices = options?.keptOldIndices
  const oldNode = doc.nodes[oldId]
  const newNode = doc.nodes[newId]
  if (oldNode && newNode) {
    const oldRaw = readSketchNodeBinding(doc, oldNode, PROTOTYPE_EXTENDED_KEYS_BINDING)
    if (oldRaw !== undefined) {
      const oldMap = parseExtendedKeyMap(oldRaw)
      const nextMap: Record<string, string> = {}
      if (existingCount > 0) {
        const existingMap = parseExtendedKeyMap(readSketchNodeBinding(doc, newNode, PROTOTYPE_EXTENDED_KEYS_BINDING))
        for (const [key, value] of Object.entries(existingMap)) {
          if (Number(key) < existingCount) nextMap[key] = value
        }
      }
      if (keptOldIndices) {
        keptOldIndices.forEach((oldIdx, pos) => {
          const val = oldMap[String(oldIdx)]
          if (val !== undefined) nextMap[String(existingCount + pos)] = val
        })
      } else {
        for (const [key, value] of Object.entries(oldMap)) {
          nextMap[String(existingCount + Number(key))] = value
        }
      }
      writeExtendedKeyMap(doc, newId, nextMap)
      deleteSketchNodeBinding(doc, oldNode, PROTOTYPE_EXTENDED_KEYS_BINDING)
    }
  }
  const containerMap = containerExtendedKeysMap(doc)
  if (containerMap && Object.hasOwn(containerMap, oldId)) {
    const oldEntry = containerMap[oldId]
    if (typeof oldEntry === 'string') {
      if (existingCount === 0 || !Object.hasOwn(containerMap, newId)) {
        containerMap[newId] = oldEntry
      }
    } else if (oldEntry && typeof oldEntry === 'object' && !Array.isArray(oldEntry)) {
      const oldRecord = oldEntry as Record<string, unknown>
      const nextEntry: Record<string, unknown> = {}
      if (existingCount > 0 && Object.hasOwn(containerMap, newId)) {
        const currentNew = containerMap[newId]
        if (currentNew && typeof currentNew === 'object' && !Array.isArray(currentNew)) {
          for (const [key, value] of Object.entries(currentNew as Record<string, unknown>)) {
            if (/^\d+$/.test(key) && Number(key) < existingCount) nextEntry[key] = cloneValue(value)
          }
        }
      }
      if (keptOldIndices) {
        keptOldIndices.forEach((oldIdx, pos) => {
          if (Object.hasOwn(oldRecord, String(oldIdx))) {
            nextEntry[String(existingCount + pos)] = cloneValue(oldRecord[String(oldIdx)])
          }
        })
      } else {
        for (const [key, value] of Object.entries(oldRecord)) {
          const mappedKey = /^\d+$/.test(key) ? String(existingCount + Number(key)) : key
          nextEntry[mappedKey] = cloneValue(value)
        }
      }
      if (Object.keys(nextEntry).length) containerMap[newId] = nextEntry
      else delete containerMap[newId]
    }
    delete containerMap[oldId]
  }
}

/** Copy extended prototype key bindings from `source[sourceId]` to
 * `target[targetId]` across same- or cross-document duplication/paste. */
export function copyPrototypeExtendedKeys(
  source: DesignDocument,
  sourceId: string,
  target: DesignDocument,
  targetId: string,
) {
  const sourceNode = source.nodes[sourceId]
  const targetNode = target.nodes[targetId]
  if (sourceNode && targetNode) {
    const binding = readSketchNodeBinding(source, sourceNode, PROTOTYPE_EXTENDED_KEYS_BINDING)
    if (binding !== undefined) {
      setSketchNodeBinding(target, targetNode, PROTOTYPE_EXTENDED_KEYS_BINDING, binding)
    }
  }
  const sourceContainerMap = containerExtendedKeysMap(source)
  if (sourceContainerMap && Object.hasOwn(sourceContainerMap, sourceId)) {
    const system = (target.designSystem ??= emptySystem())
    const containers = (system.sketchContainers ??= {})
    const rawTarget = containers[PROTOTYPE_EXTENDED_KEYS_BINDING]
    const targetMap = (
      rawTarget && typeof rawTarget === 'object' && !Array.isArray(rawTarget)
        ? rawTarget
        : (containers[PROTOTYPE_EXTENDED_KEYS_BINDING] = {})
    ) as Record<string, unknown>
    targetMap[targetId] = cloneValue(sourceContainerMap[sourceId])
    if (target.schemaVersion < 4) target.schemaVersion = 4
  }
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

/** Reindex `prototypeExtendedKeys` after pruning an instance override interaction list
 * (`$root` lives on `ownerId`; child keys live on materialized `instanceOrigin` nodes). */
export function remapInstanceOverrideExtendedKeys(
  doc: DesignDocument,
  ownerId: string,
  overrideKey: string,
  keptOriginalIndices: readonly number[],
) {
  if (overrideKey === '$root') {
    remapPrototypeExtendedKeys(doc, ownerId, keptOriginalIndices)
    return
  }
  for (const candidate of Object.values(doc.nodes)) {
    const origin = candidate.instanceOrigin
    if (!origin || origin.owner !== ownerId) continue
    if (origin.key === overrideKey || origin.source === overrideKey) {
      remapPrototypeExtendedKeys(doc, candidate.id, keptOriginalIndices)
    }
  }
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
