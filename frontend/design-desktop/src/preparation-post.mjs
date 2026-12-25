import { MessageChannel } from 'node:worker_threads'

/** Detach transferable ArrayBuffers synchronously when the transport had to
 * clone them (e.g. Electron utilityProcess ParentPort), so multi-MB FGSC slabs
 * are reclaimed immediately rather than lingering until GC. */
export function releaseTransfers(transfers) {
  if (!Array.isArray(transfers) || !transfers.length) return
  let fallback
  for (let i = 0; i < transfers.length; i++) {
    const buffer = transfers[i]
    if (typeof buffer?.transfer === 'function') {
      try {
        buffer.transfer(0)
        continue
      } catch {
        // Fall through to detached sink channel.
      }
    }
    if (buffer instanceof ArrayBuffer) (fallback ??= []).push(buffer)
  }
  if (!fallback) return
  const sink = new MessageChannel()
  try {
    sink.port1.postMessage(null, fallback)
  } catch {
    // Peer already received its copy; keep running safely.
  } finally {
    sink.port1.close()
    sink.port2.close()
  }
}

/** Probe once with a 1-byte buffer whether a utilityProcess parentPort accepts
 * ArrayBuffer transfer lists without rejecting or discarding multi-MB payloads. */
function probeUtilityPortMovesBuffers(port) {
  const probe = new Uint8Array(1)
  try {
    port.postMessage({ transferProbe: true }, [probe.buffer])
    return probe.byteLength === 0
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return false
  }
}

/** Unified poster for worker_threads `parentPort` and Electron `utilityProcess`
 * `process.parentPort`: moves ArrayBuffers zero-copy whenever supported, and
 * immediately releases cloned slabs when the host port cannot transfer buffers. */
export function createHostPoster(parentPort, utilityPort) {
  if (parentPort) {
    return (message, transfers) => {
      if (transfers?.length) parentPort.postMessage(message, transfers)
      else parentPort.postMessage(message)
    }
  }
  let probed = false
  let movesBuffers = false
  return (message, transfers) => {
    if (!transfers?.length) {
      utilityPort.postMessage(message)
      return
    }
    if (!probed) {
      probed = true
      movesBuffers = probeUtilityPortMovesBuffers(utilityPort)
    }
    if (movesBuffers) {
      utilityPort.postMessage(message, transfers)
    } else {
      utilityPort.postMessage(message)
      releaseTransfers(transfers)
    }
  }
}
