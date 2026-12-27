import { MessageChannel } from 'node:worker_threads'

/** Detach transferable ArrayBuffers synchronously when the transport had to
 * clone them (e.g. Electron utilityProcess ParentPort), so multi-MB FGSC slabs
 * are reclaimed immediately rather than lingering until GC. */
export function releaseTransfers(transfers) {
  if (!Array.isArray(transfers) || !transfers.length) return
  let fallback
  for (let i = 0; i < transfers.length; i++) {
    const buffer = transfers[i]
    if (!(buffer instanceof ArrayBuffer) || buffer.detached) continue
    if (typeof buffer.transfer === 'function') {
      try {
        buffer.transfer(0)
        continue
      } catch {
        // Fall through to detached sink channel.
      }
    }
    (fallback ??= []).push(buffer)
  }
  if (!fallback) return
  const seen = new Set()
  const unique = []
  for (const buffer of fallback) {
    if (buffer.detached || seen.has(buffer)) continue
    seen.add(buffer)
    unique.push(buffer)
  }
  if (!unique.length) return
  const sink = new MessageChannel()
  try {
    try {
      sink.port1.postMessage(null, unique)
    } catch {
      // A detached or non-transferable entry must not poison live buffers behind it.
      for (const buffer of unique) {
        if (buffer.detached) continue
        try {
          sink.port1.postMessage(null, [buffer])
        } catch {
          // Already detached or non-transferable; keep reclaiming remaining buffers.
        }
      }
    }
  } finally {
    sink.port1.close()
    sink.port2.close()
  }
}

function isTransferUnsupportedError(error) {
  if (error instanceof TypeError) return true
  if (error && typeof error === 'object') {
    const { name } = error
    if (name === 'DataCloneError' || name === 'TypeError' || name === 'NotSupportedError') return true
  }
  return false
}

/** Probe once with a 1-byte buffer whether a utilityProcess parentPort accepts
 * ArrayBuffer transfer lists without rejecting or discarding multi-MB payloads. */
function probeUtilityPortMovesBuffers(port) {
  const probe = new Uint8Array(1)
  try {
    port.postMessage({ transferProbe: true }, [probe.buffer])
    return probe.byteLength === 0
  } catch (error) {
    if (!isTransferUnsupportedError(error)) throw error
    return false
  } finally {
    if (probe.byteLength > 0) releaseTransfers([probe.buffer])
  }
}

/** Unified poster for worker_threads `parentPort` and Electron `utilityProcess`
 * `process.parentPort`: moves ArrayBuffers zero-copy whenever supported, and
 * immediately releases cloned slabs when the host port cannot transfer buffers. */
export function createHostPoster(parentPort, utilityPort) {
  if (parentPort !== null && parentPort !== undefined) {
    if (typeof parentPort.postMessage !== 'function') {
      throw new TypeError('Invalid host parentPort')
    }
    return (message, transfers) => {
      if (transfers?.length) parentPort.postMessage(message, transfers)
      else parentPort.postMessage(message)
    }
  }
  if (!utilityPort || typeof utilityPort.postMessage !== 'function') {
    throw new TypeError('Invalid host utilityPort')
  }
  let probed = false
  let movesBuffers = false
  return (message, transfers) => {
    if (!transfers?.length) {
      utilityPort.postMessage(message)
      return
    }
    if (!probed) {
      const supported = probeUtilityPortMovesBuffers(utilityPort)
      movesBuffers = supported
      probed = true
    }
    if (movesBuffers) {
      utilityPort.postMessage(message, transfers)
    } else {
      utilityPort.postMessage(message)
      releaseTransfers(transfers)
    }
  }
}
