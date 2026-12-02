// The external process is the MCP client. This loopback endpoint only chooses
// the next approved tool and inspects the result that process sends to a model.
import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function imageSize(bytes) {
  if (bytes.length < 24) return null
  if (bytes.subarray(0, 8).equals(pngHeader)) {
    return { type: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8L': {
      if (bytes[20] !== 0x2f) return null
      const size = bytes.readUInt32LE(21)
      return { type: 'image/webp', width: (size & 0x3fff) + 1, height: ((size >>> 14) & 0x3fff) + 1 }
    }
    case 'VP8X': return { type: 'image/webp', width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
    case 'VP8 ': return { type: 'image/webp', width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    default: return null
  }
}

export function previewUri(value) {
  return JSON.stringify(value).match(/futureox-design:\/\/artifacts\/[a-f0-9-]{36}\/[A-Za-z0-9_.%~-]+/i)?.[0]
}

export function unfetchedResourceUrlBlock(value, uri) {
  if (typeof uri !== 'string' || !uri || !value || typeof value !== 'object') return false
  if (value.type === 'image' && value.source?.type === 'url' && value.source.url === uri) return true
  if (value.type === 'image_url' && (value.image_url === uri || value.image_url?.url === uri)) return true
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object' && unfetchedResourceUrlBlock(child, uri)) return true
  }
  return false
}

export function toolResult(messages, id) {
  for (const message of [...messages].reverse()) {
    if (message.role === 'tool' && message.tool_call_id === id) return message
    if (message.role !== 'user' || !Array.isArray(message.content)) continue
    const block = message.content.find(item => item.type === 'tool_result' && item.tool_use_id === id)
    if (block) return block
  }
}

export function inlinePngMatches(value, expected) {
  const encoded = JSON.stringify(value).match(/iVBORw0KGgo[A-Za-z0-9+/=]+/)?.[0]
  return !!encoded && Buffer.from(encoded, 'base64').equals(expected)
}

function resourceContents(value) {
  if (value && typeof value === 'object') {
    if (Array.isArray(value.contents)) return value.contents
    for (const child of Object.values(value)) {
      const found = resourceContents(child)
      if (found) return found
    }
  } else if (typeof value === 'string') {
    // Clients may prefix or annotate their JSON projection with a display note.
    const start = value.indexOf('{'), end = value.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try { return resourceContents(JSON.parse(value.slice(start, end + 1))) } catch {}
    }
  }
}

export async function checkLiveResource(value, uri, expected, privateDirectory) {
  const record = resourceContents(value)?.find(item => item.uri === uri && item.mimeType === 'image/png')
  if (!record) return false
  if (typeof record.blobSavedTo === 'string') {
    const file = await realpath(record.blobSavedTo)
    if (!file.startsWith(await realpath(privateDirectory) + path.sep) || (await stat(file)).size !== expected.length) return false
    return (await readFile(file)).equals(expected)
  }
  if (typeof record.blob !== 'string') return false
  // DSH preserves the resource for programmatic use and gives its model a
  // bounded MIME/length description instead of base64 tokens.
  if (record.blob.startsWith('[binary resource: ')) return record.blob.includes(4 * Math.ceil(expected.length / 3) + ' base64 characters')
  return Buffer.from(record.blob, 'base64').equals(expected)
}

export function refused(value) {
  if (resourceContents(value)?.length) return false
  const description = JSON.stringify(value)
  if (/user denied|requires approval|not approved|approval request/i.test(description)) return false
  return value?.is_error === true || /backend unavailable|connection (?:closed|failed|lost)|not connected|disconnected|MCP error|resource.*(?:denied|unavailable|not found)|tool.*(?:unavailable|not found)/i.test(description)
}

export function sendModelResponse(response, body, call) {
  const part = call ? { type: 'tool_use', id: call.id, name: call.name, input: call.args } : { type: 'text', text: 'Acceptance run complete.' }
  const stop = call ? 'tool_use' : 'end_turn'
  const message = { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: body.model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
  if (!body.stream) return response.end(JSON.stringify({ ...message, content: [part], stop_reason: stop }))
  response.setHeader('content-type', 'text/event-stream')
  const emit = event => response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  emit({ type: 'message_start', message })
  emit({ type: 'content_block_start', index: 0, content_block: call ? { ...part, input: {} } : { type: 'text', text: '' } })
  emit({ type: 'content_block_delta', index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.args) } : { type: 'text_delta', text: part.text } })
  emit({ type: 'content_block_stop', index: 0 })
  emit({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 8 } })
  emit({ type: 'message_stop' })
  response.end()
}
