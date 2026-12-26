import { DOCUMENT_BYTE_LIMIT } from './document-capacity.mjs'
import { serializeDocumentJson } from './document-compact-json.mjs'

const NODE_CHUNK_SIZE = 256

function makeFragment(key, valueText, limit = Infinity) {
  const keyJson = JSON.stringify(key)
  const pairText = keyJson + ':' + valueText
  const utf8 = Buffer.from(pairText, 'utf8')
  if (utf8.byteLength - Buffer.byteLength(keyJson, 'utf8') - 1 > limit)
    throw Error('Document exceeds the available working-memory allowance')
  return { text: valueText, pairText, utf8, pairBytes: utf8.byteLength }
}

function sameStringOrder(a, b) {
  if (!a || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function validUniqueOrder(value, maxLen) {
  if (!Array.isArray(value) || value.length > maxLen) return null
  const seen = new Set()
  for (let i = 0; i < value.length; i++) {
    const key = value[i]
    if (typeof key !== 'string' || key === '__proto__') return null
    seen.add(key)
  }
  return seen.size === value.length ? seen : null
}

function buildChunkBuffer(entries, start, end) {
  let len = Math.max(0, end - start - 1)
  for (let i = start; i < end; i++) len += entries[i].pairBytes
  const buf = Buffer.allocUnsafe(len)
  let offset = 0
  for (let i = start; i < end; i++) {
    if (i > start) buf[offset++] = 0x2c
    const u = entries[i].utf8
    u.copy(buf, offset)
    offset += u.byteLength
  }
  return buf
}

function buildAllNodeChunks(entries) {
  const count = Math.ceil(entries.length / NODE_CHUNK_SIZE)
  const chunks = new Array(count)
  for (let c = 0; c < count; c++) {
    const start = c * NODE_CHUNK_SIZE
    const end = Math.min(start + NODE_CHUNK_SIZE, entries.length)
    chunks[c] = buildChunkBuffer(entries, start, end)
  }
  return chunks
}

// Encoding fragments only: no document semantics, edits, history or filesystem.
// One owner is retained per existing renderer-owned codec worker.
export class ResidentDocumentCodec {
  constructor(limit = DOCUMENT_BYTE_LIMIT) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > DOCUMENT_BYTE_LIMIT)
      throw new RangeError('Invalid resident codec limit')
    this.limit = limit
    this.state = undefined
  }

  reset() {
    this.state = undefined
  }

  retainedBytes() {
    const state = this.state
    if (!state) return 0
    let bytes = 0
    if (state.nodeEntries) for (const entry of state.nodeEntries) bytes += entry.utf8?.byteLength || 0
    // Compressed output keeps copied UTF-8 chunks in addition to the
    // per-node buffers. Replacement chunks supersede their old storage.
    if (state.nodeChunks) for (const chunk of state.nodeChunks) bytes += chunk.byteLength
    if (state.fields) for (const field of state.fields.values()) bytes += field.utf8?.byteLength || 0
    return bytes
  }

  encode(request, options) {
    const { owner, base, sequence, install, fieldOrder, nodeOrder, fields, nodes } = request || {}
    if (
      typeof owner !== 'string' ||
      owner.length < 1 ||
      owner.length > 128 ||
      !Number.isSafeInteger(base) ||
      base < 0 ||
      !Number.isSafeInteger(sequence) ||
      sequence <= base ||
      typeof install !== 'boolean' ||
      (install && base !== 0)
    ) {
      throw Error('Invalid codec sequence')
    }

    const fieldSet = validUniqueOrder(fieldOrder, 256)
    if (!fieldSet || !fieldSet.has('nodes')) throw Error('Invalid codec key order')

    if (!install && (!this.state || this.state.owner !== owner || this.state.sequence !== base)) {
      throw Error('CODEC_BASE_MISSING')
    }

    let prior = install ? undefined : this.state
    const canReuseNodeOrder = prior && request.installJson === undefined && sameStringOrder(prior.nodeOrder, nodeOrder)
    const nodeSet = canReuseNodeOrder ? null : validUniqueOrder(nodeOrder, 1000000)
    if (!canReuseNodeOrder && !nodeSet) throw Error('Invalid codec key order')

    const buildFieldState = (previousMap, replacements, keys, allowSet, prevalidated = false) => {
      if (!Array.isArray(replacements) || replacements.length > keys.length) {
        throw Error('Invalid codec replacements')
      }
      const changes = new Map()
      for (let i = 0; i < replacements.length; i++) {
        const entry = replacements[i]
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          !allowSet.has(entry[0]) ||
          changes.has(entry[0]) ||
          entry[0] === 'nodes'
        ) {
          throw Error('Invalid codec replacement')
        }
        const value = serializeDocumentJson(entry[1])
        if (typeof value !== 'string') throw Error('Invalid codec value')
        changes.set(entry[0], makeFragment(entry[0], value, this.limit))
      }
      const result = new Map()
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (key === 'nodes') continue
        const value = changes.get(key) || previousMap?.get(key)
        if (!value) throw Error('Incomplete codec install')
        result.set(key, value)
      }
      return result
    }

    const buildNodeStateFull = (previousState, replacements, keys, allowSet, prevalidated = false) => {
      if (!Array.isArray(replacements) || replacements.length > keys.length) {
        throw Error('Invalid codec replacements')
      }
      const changes = new Map()
      for (let i = 0; i < replacements.length; i++) {
        const entry = replacements[i]
        if (!Array.isArray(entry) || entry.length !== 2 || !allowSet.has(entry[0]) || changes.has(entry[0])) {
          throw Error('Invalid codec replacement')
        }
        const value = serializeDocumentJson(entry[1])
        if (typeof value !== 'string') throw Error('Invalid codec value')
        changes.set(entry[0], makeFragment(entry[0], value, this.limit))
      }
      const nodeIndex = new Map()
      const nodeEntries = new Array(keys.length)
      let nodePairBytes = 0
      const prevIndex = previousState?.nodeIndex
      const prevEntries = previousState?.nodeEntries
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        let frag = changes.get(key)
        if (!frag && prevIndex !== undefined) {
          const oldIdx = prevIndex.get(key)
          if (oldIdx !== undefined) frag = prevEntries[oldIdx]
        }
        if (!frag) throw Error('Incomplete codec install')
        nodeIndex.set(key, i)
        nodeEntries[i] = frag
        nodePairBytes += frag.pairBytes
      }
      return {
        nodeOrder: keys.slice(),
        nodeIndex,
        nodeEntries,
        nodePairBytes,
        nodeChunks: null,
      }
    }

    if (request.installJson !== undefined) {
      if (!install || typeof request.installJson !== 'string' || Buffer.byteLength(request.installJson) > this.limit) {
        throw Error('Invalid codec prepared base')
      }
      const document = JSON.parse(request.installJson)
      if (
        !document ||
        typeof document !== 'object' ||
        Array.isArray(document) ||
        !document.nodes ||
        typeof document.nodes !== 'object' ||
        Array.isArray(document.nodes)
      ) {
        throw Error('Invalid codec prepared document')
      }
      const prepFields = Object.keys(document)
      const prepNodes = Object.keys(document.nodes)
      const prepFieldSet = validUniqueOrder(prepFields, 256)
      const prepNodeSet = validUniqueOrder(prepNodes, 1000000)
      if (!prepFieldSet || !prepNodeSet) throw Error('Invalid codec prepared key order')
      // Stage the prepared base locally. A bad delta must retain the previously
      // acknowledged owner/sequence and its complete encoding fragments. JSON.parse
      // output is plain JSON, so the exact total byte check below replaces a second
      // full-tree serialization validation pass over the staged base.
      const stagedNodes = buildNodeStateFull(undefined, Object.entries(document.nodes), prepNodes, prepNodeSet, true)
      const stagedFields = buildFieldState(
        undefined,
        Object.entries(document).filter(([key]) => key !== 'nodes'),
        prepFields,
        prepFieldSet,
        true,
      )
      prior = {
        ...stagedNodes,
        fields: stagedFields,
      }
    }

    let nextNodeState
    let priorChunks = null
    let dirtyChunks = null
    if (canReuseNodeOrder) {
      if (!Array.isArray(nodes) || nodes.length > nodeOrder.length) {
        throw Error('Invalid codec replacements')
      }
      priorChunks = prior.nodeChunks
      if (nodes.length === 0) {
        nextNodeState = {
          nodeOrder: prior.nodeOrder,
          nodeIndex: prior.nodeIndex,
          nodeEntries: prior.nodeEntries,
          nodePairBytes: prior.nodePairBytes,
          nodeChunks: null,
        }
      } else {
        const seenChanges = new Set()
        const nextEntries = prior.nodeEntries.slice()
        let nextPairBytes = prior.nodePairBytes
        dirtyChunks = new Set()
        for (let i = 0; i < nodes.length; i++) {
          const entry = nodes[i]
          if (!Array.isArray(entry) || entry.length !== 2 || seenChanges.has(entry[0])) {
            throw Error('Invalid codec replacement')
          }
          const idx = prior.nodeIndex.get(entry[0])
          if (idx === undefined) throw Error('Invalid codec replacement')
          seenChanges.add(entry[0])
          const value = serializeDocumentJson(entry[1])
          if (typeof value !== 'string') throw Error('Invalid codec value')
          const frag = makeFragment(entry[0], value, this.limit)
          nextPairBytes += frag.pairBytes - nextEntries[idx].pairBytes
          nextEntries[idx] = frag
          dirtyChunks.add(Math.floor(idx / NODE_CHUNK_SIZE))
        }
        nextNodeState = {
          nodeOrder: prior.nodeOrder,
          nodeIndex: prior.nodeIndex,
          nodeEntries: nextEntries,
          nodePairBytes: nextPairBytes,
          nodeChunks: null,
        }
      }
    } else {
      nextNodeState = buildNodeStateFull(prior, nodes, nodeOrder, nodeSet)
    }

    const nextFields = buildFieldState(prior?.fields, fields, fieldOrder, fieldSet)
    const nodesKeyBytes = 7 // `"nodes"`
    const nodeBytes = 2 + nextNodeState.nodePairBytes + Math.max(0, nodeOrder.length - 1)
    let bytes = 2 + Math.max(0, fieldOrder.length - 1)
    for (let f = 0; f < fieldOrder.length; f++) {
      const key = fieldOrder[f]
      if (key === 'nodes') {
        bytes += nodesKeyBytes + 1 + nodeBytes
      } else {
        bytes += nextFields.get(key).pairBytes
      }
    }
    if (!Number.isSafeInteger(bytes) || bytes > this.limit) {
      throw Error('Document exceeds the available working-memory allowance')
    }

    const threshold = options?.compressThresholdBytes
    if (Number.isSafeInteger(threshold) && threshold > 0 && bytes >= threshold) {
      if (priorChunks) {
        if (!dirtyChunks || dirtyChunks.size === 0) {
          nextNodeState.nodeChunks = priorChunks
        } else {
          const updatedChunks = priorChunks.slice()
          for (const chunkIdx of dirtyChunks) {
            const start = chunkIdx * NODE_CHUNK_SIZE
            const end = Math.min(start + NODE_CHUNK_SIZE, nextNodeState.nodeEntries.length)
            updatedChunks[chunkIdx] = buildChunkBuffer(nextNodeState.nodeEntries, start, end)
          }
          nextNodeState.nodeChunks = updatedChunks
        }
      } else {
        nextNodeState.nodeChunks = buildAllNodeChunks(nextNodeState.nodeEntries)
      }
      const utf8 = Buffer.allocUnsafe(bytes)
      let offset = 0
      utf8[offset++] = 0x7b
      for (let f = 0; f < fieldOrder.length; f++) {
        if (f > 0) utf8[offset++] = 0x2c
        const key = fieldOrder[f]
        if (key === 'nodes') {
          offset += utf8.write('"nodes":{', offset, bytes - offset, 'utf8')
          const chunks = nextNodeState.nodeChunks
          for (let c = 0; c < chunks.length; c++) {
            if (c > 0) utf8[offset++] = 0x2c
            const chunk = chunks[c]
            chunk.copy(utf8, offset)
            offset += chunk.byteLength
          }
          utf8[offset++] = 0x7d
        } else {
          const fieldBuf = nextFields.get(key).utf8
          fieldBuf.copy(utf8, offset)
          offset += fieldBuf.byteLength
        }
      }
      utf8[offset++] = 0x7d
      if (offset !== bytes) throw Error('Invalid codec byte count')
      this.state = { owner, sequence, ...nextNodeState, fields: nextFields }
      return { owner, sequence, utf8 }
    }

    const entries = nextNodeState.nodeEntries
    const nodeParts = new Array(entries.length)
    for (let i = 0; i < entries.length; i++) nodeParts[i] = entries[i].pairText
    const nodeText = '"nodes":{' + nodeParts.join(',') + '}'
    const fieldParts = new Array(fieldOrder.length)
    for (let f = 0; f < fieldOrder.length; f++) {
      const key = fieldOrder[f]
      fieldParts[f] = key === 'nodes' ? nodeText : nextFields.get(key).pairText
    }
    const json = '{' + fieldParts.join(',') + '}'
    this.state = { owner, sequence, ...nextNodeState, fields: nextFields }
    return { owner, sequence, json }
  }
}
