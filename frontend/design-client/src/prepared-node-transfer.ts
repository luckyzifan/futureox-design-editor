import type { DesignDocument } from './model'
import { freezeTrustedJsonDocumentInTasks } from './immutable-document'

const maxRows = 1024
const targetBytes = 512 * 1024
type Prepared = { document: DesignDocument; validatedJson: string }
type Stream = { nodeCount: number; port: MessagePort }

/** A fresh, single-use worker owns the validated graph. Send the root once
 * and allow one batch of rows per receiver credit. The port is outside the
 * document, so authored fields can never select the transport. */
export function postPrepared<T extends Prepared>(result: T, wrap: (value: T) => unknown) {
  const { document, validatedJson } = result
  const ids = Object.keys(document.nodes)
  if (ids.length <= maxRows) {
    self.postMessage(wrap(result))
    return
  }
  const { port1, port2 } = new MessageChannel()
  // Estimate from the validated wire for image-heavy documents. A large
  // individual node still travels intact. Limits are owned by this worker.
  const rows = Math.min(maxRows, Math.max(32, Math.floor(targetBytes * ids.length / validatedJson.length)))
  let offset = 0
  port1.onmessage = ({ data }) => {
    if (data !== offset || offset >= ids.length) {
      port1.postMessage(null)
      port1.close()
      return
    }
    const end = Math.min(offset + rows, ids.length)
    const block: DesignDocument['nodes'] = Object.create(null)
    for (let i = offset; i < end; i++) block[ids[i]] = document.nodes[ids[i]]
    port1.postMessage({ offset, block })
    offset = end
    if (offset === ids.length) port1.close()
  }
  const header = { ...result, document: { ...document, nodes: {} } }
  const stream: Stream = { nodeCount: ids.length, port: port2 }
  self.postMessage({ kind: 'prepared-rows', header: wrap(header), stream }, { transfer: [port2] })
}

/** Decode the existing header (including identity and runtime checks) before
 * granting credit. No incomplete graph is published, even after cancellation. */
export function receivePrepared(
  stream: Stream, document: DesignDocument, complete: () => void, reject: (error: Error) => void,
) {
  const invalid = () => new Error('文档准备分批响应无效')
  if (!stream || !(stream.port instanceof MessagePort) || !Number.isSafeInteger(stream.nodeCount) ||
      stream.nodeCount <= maxRows || !document.nodes || Object.keys(document.nodes).length) throw invalid()
  const { port, nodeCount } = stream
  const nodes: DesignDocument['nodes'] = Object.create(null)
  let offset = 0, closed = false, reading = false
  const close = () => {
    closed = true
    port.onmessage = port.onmessageerror = null
    port.close()
  }
  port.onmessageerror = () => reject(invalid())
  port.onmessage = async ({ data }) => {
    if (closed) return
    try {
      if (reading || data?.offset !== offset || !data.block || typeof data.block !== 'object' || Array.isArray(data.block)) throw invalid()
      reading = true
      const keys = Object.keys(data.block)
      if (!keys.length || keys.length > maxRows || offset + keys.length > nodeCount) throw invalid()
      for (const id of keys) {
        if (Object.hasOwn(nodes, id) || data.block[id]?.id !== id) throw invalid()
        nodes[id] = data.block[id]
      }
      if (!await freezeTrustedJsonDocumentInTasks(data.block, () => !closed)) throw invalid()
      if (closed) return
      offset += keys.length
      reading = false
      if (offset === nodeCount) {
        close()
        document.nodes = Object.setPrototypeOf(nodes, Object.prototype)
        complete()
      } else port.postMessage(offset)
    } catch (error) {
      if (!closed) reject(error instanceof Error ? error : invalid())
    }
  }
  port.postMessage(0)
  return close
}
