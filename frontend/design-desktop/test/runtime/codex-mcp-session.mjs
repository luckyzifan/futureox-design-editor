// Drive Codex CLI's app-server against one private CODEX_HOME.
// thread/start does not start a model turn. Tool calls use mcpServer/tool/call.
// The bridge token stays in config.toml and is removed from this process's output.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : null
}

function tokenFromConfig(home) {
  let text = ''
  try { text = readFileSync(`${home}/config.toml`, 'utf8') } catch { return '' }
  const match = text.match(/^FUTUREOX_DESIGN_BRIDGE_TOKEN\s*=\s*"((?:\\.|[^"\\])*)"/m)
  if (!match) return ''
  return match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
}

function redact(value, token) {
  const text = String(value ?? '')
  const hidden = token ? text.split(token).join('[redacted]') : text
  return hidden.length > 500 ? `${hidden.slice(0, 500)}…` : hidden
}

function emit(value, token) {
  const text = redact(JSON.stringify(value), token)
  if (token && text.includes(token)) throw new Error('Codex session output included a credential')
  process.stdout.write(`${text}\n`)
}

function payloadOf(result) {
  if (!result || result.error) return null
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent
  const text = (result.content ?? []).find(item => item.type === 'text')?.text
  if (typeof text !== 'string') return null
  try { return JSON.parse(text) } catch { return null }
}

function hasPng(result) {
  for (const item of result?.content ?? []) {
    const data = typeof item?.data === 'string' ? item.data.replace(/\s/g, '') : ''
    const url = typeof item?.image_url?.url === 'string' ? item.image_url.url : ''
    const text = typeof item?.text === 'string' ? item.text : ''
    if (data.startsWith('iVBOR') || url.includes('base64,iVBOR') || text.includes('data:image/png;base64,iVBOR')) return true
  }
  return false
}

function captureNote(result) {
  return (result?.content ?? []).slice(0, 4).map(item => {
    const keys = item && typeof item === 'object' ? Object.keys(item).sort().join('+') : typeof item
    const data = typeof item?.data === 'string' ? item.data.slice(0, 8) : ''
    const text = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').slice(0, 80) : ''
    return `${item?.type || '?'}:${keys}:${data}:${text}`
  }).join(' | ') || 'no content'
}

function nodeOf(body) {
  return body?.result?.node ?? null
}

function startAppServer(codex, home) {
  const child = spawn(codex, ['app-server'], {
    env: { PATH: process.env.PATH ?? '', HOME: home, CODEX_HOME: home, LANG: process.env.LANG || 'C.UTF-8', TERM: 'dumb' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map()
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString(); if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return }
    const waiter = pending.get(String(message.id))
    if (waiter) { pending.delete(String(message.id)); waiter(message) }
  })
  let next = 1
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = next++
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 45000)
    pending.set(String(id), message => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ method, id, params })}\n`)
  })
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ method, params })}\n`)
  return { child, request, notify, stderr: () => stderr }
}

export async function exerciseCodex({ home, codex, revoke = false, revokeLive, send = emit }) {
  const token = tokenFromConfig(home)
  const active = startAppServer(codex, home)
  let summary = null
  try {
    await active.request('initialize', { clientInfo: { name: 'futureox-packaged-acceptance', title: 'Futureox packaged acceptance', version: '1' } })
    active.notify('initialized', {})
    const listed = await active.request('mcpServerStatus/list', {})
    const servers = listed.result?.data
    const tools = servers?.find(item => item.name === 'futureox_design')?.tools ?? null
    const names = tools ? Object.keys(tools) : []
    const server = servers?.find(item => item.name === 'futureox_design')
    if (listed.error || !names.includes('design_document_get')) {
      const toolsError = server?.toolsError
      const errorText = typeof toolsError === 'string' ? toolsError : toolsError ? JSON.stringify(toolsError) : ''
      const detail = listed.error?.message || errorText || 'futureox_design tools were not listed'
      send(revoke ? { accepted: false, evidence: detail } : { connected: false, evidence: detail }, token)
      return
    }
    const thread = await active.request('thread/start', { approvalPolicy: 'never' })
    const threadId = thread.result?.thread?.id
    if (!threadId) {
      const detail = 'thread/start did not return a thread id'
      send(revoke ? { accepted: false, evidence: detail } : { connected: false, evidence: detail }, token)
      return
    }
    const call = async (tool, arguments_) => {
      const response = await active.request('mcpServer/tool/call', { threadId, server: 'futureox_design', tool, arguments: arguments_ })
      if (response.error) throw new Error(response.error.message || 'mcpServer/tool/call failed')
      return response.result
    }
    const read = async () => {
      const result = await call('design_document_get', { params: {} })
      const body = payloadOf(result)
      if (result?.isError || !body?.documentId) throw new Error('design_document_get returned no document')
      return body
    }
    if (revoke) {
      try {
        await read()
        send({ accepted: true, evidence: 'the revoked config still read the document' }, token)
      } catch (error) {
        send({ accepted: false, evidence: error.message }, token)
      }
      return
    }
    const required = ['design_document_get', 'design_batch_apply', 'design_node_get', 'design_preview_capture', 'design_history_undo']
    const missing = required.filter(name => !names.includes(name))
    if (missing.length) {
      send({ connected: true, toolCount: names.length, read: false, edit: false, screenshot: false, undo: false, evidence: `missing tools: ${missing.join(',')}` }, token)
      return
    }
    summary = {
      connected: true,
      toolCount: names.length,
      read: false,
      edit: false,
      screenshot: null,
      undo: null,
      evidence: `codex app-server listed ${names.length} tools`,
    }
    await read()
    summary.read = true
    const fence = () => read().then(current => ({ documentId: current.documentId, session: current.session, expectedRevision: current.revision }))
    const nodeId = randomUUID()
    const created = await call('design_batch_apply', {
      params: { operations: [{ method: 'node.create', params: { id: nodeId, kind: 'rectangle', width: 120, height: 40, patch: { name: 'External Codex card' } } }] },
      ...(await fence()),
    })
    if (created?.isError) throw new Error('design_batch_apply failed')
    const createdNode = nodeOf(payloadOf(await call('design_node_get', { params: { id: nodeId } })))
    if (createdNode?.name !== 'External Codex card') throw new Error('created node is not readable')
    summary.edit = true
    const capture = await call('design_preview_capture', { params: { nodeIds: [nodeId], format: 'png' }, ...(await fence()) })
    if (!hasPng(capture)) {
      summary.screenshot = false
      throw new Error(`design_preview_capture did not return PNG bytes (${captureNote(capture)})`)
    }
    summary.screenshot = true
    summary.undo = false
    const moved = await call('design_batch_apply', {
      params: { operations: [{ method: 'node.update', params: { ids: [nodeId], patch: { transform: [1, 0, 0, 1, 100, 200] } } }] },
      ...(await fence()),
    })
    if (moved?.isError) throw new Error('moving the node failed')
    const positioned = nodeOf(payloadOf(await call('design_node_get', { params: { id: nodeId } })))?.transform ?? []
    if (positioned[4] !== 100 || positioned[5] !== 200) throw new Error('node move was not applied')
    const undone = await call('design_history_undo', { params: {}, ...(await fence()) })
    if (undone?.isError) throw new Error('design_history_undo failed')
    const restored = nodeOf(payloadOf(await call('design_node_get', { params: { id: nodeId } })))?.transform ?? []
    if (restored[4] !== 0 || restored[5] !== 0) throw new Error('undo did not restore the node transform')
    summary.undo = true
    if (revokeLive) {
      const uri = (capture.content ?? []).find(block => block.type === 'resource_link')?.uri
      const image = (capture.content ?? []).find(block => block.type === 'image' && block.mimeType === 'image/png')
      if (!uri || !image?.data) throw new Error('Codex did not receive the preview resource and PNG')
      const resource = () => active.request('mcpServer/resource/read', { server: 'futureox_design', threadId, uri })
      const allowed = await resource()
      summary.resourceBeforeRevoke = allowed.result?.contents?.some(item => item.uri === uri && item.mimeType === 'image/png' && item.blob === image.data) === true
      if (!summary.resourceBeforeRevoke) throw new Error('Codex could not read the captured PNG through its resource API')
      await revokeLive()
      const denied = await resource()
      summary.resourceRejected = !!denied.error && !denied.result
      if (!summary.resourceRejected) throw new Error('Codex retained access to the captured resource')
    }
    send(summary, token)
  } catch (error) {
    const evidence = error.message || String(error)
    if (revoke || !summary) send(revoke ? { accepted: false, evidence } : { connected: false, evidence }, token)
    else send({ ...summary, evidence }, token)
  } finally {
    active.child.kill('SIGTERM')
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const home = arg('--home'), codex = arg('--codex')
  if (!home || !codex) throw new Error('codex-mcp-session requires --home and --codex')
  await exerciseCodex({ home, codex, revoke: process.argv.includes('--revoke-check') })
}
