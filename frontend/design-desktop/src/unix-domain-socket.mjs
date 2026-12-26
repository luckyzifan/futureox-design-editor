import net from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// errno values that mean the host refuses AF_UNIX socket creation or binding.
// Unknown failures stay inconclusive so callers keep their exact existing behavior.
export const AF_UNIX_UNAVAILABLE_CODES = Object.freeze(['EPERM', 'EACCES', 'ENOSYS', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'])
const PROBE_TIMEOUT_MS = 2_000

function probeFailure(error) {
  const code = error?.code
  return AF_UNIX_UNAVAILABLE_CODES.includes(code) ? { available: false, code } : { available: true }
}

/** Probe whether this host can bind a Unix-domain socket. Result carries only a boolean and an allowlisted errno. */
export async function probeUnixDomainSocket({
  platform = process.platform,
  createServer = () => net.createServer(),
  makeDirectory = () => mkdtemp(path.join(tmpdir(), 'futureox-af-unix-')),
  removeDirectory = directory => rm(directory, { recursive: true, force: true }),
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  if (platform !== 'linux') return { available: true }
  let directory
  let server
  let timer
  try {
    directory = await makeDirectory()
    const endpoint = path.join(directory, 'probe.sock')
    server = createServer()
    return await new Promise(resolve => {
      timer = setTimeout(() => resolve({ available: true }), timeoutMs)
      timer.unref?.()
      server.once('error', error => resolve(probeFailure(error)))
      server.listen(endpoint, () => resolve({ available: true }))
    })
  } catch (error) {
    return probeFailure(error)
  } finally {
    clearTimeout(timer)
    if (server) await new Promise(resolve => { try { server.close(() => resolve()) } catch { resolve() } })
    if (directory) await removeDirectory(directory).catch(() => {})
  }
}
