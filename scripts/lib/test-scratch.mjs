import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function createTestScratch(prefix = 'futureox-test-run-') {
  if (!/^[a-z0-9-]+-$/.test(prefix)) throw new Error('Invalid test scratch prefix')
  const root = await mkdtemp(join(await realpath(tmpdir()), prefix))
  const identity = await lstat(root)
  const tmp = join(root, 'tmp')
  const assertOwned = async () => {
    const current = await lstat(root).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!current) return false
    if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino)
      throw new Error(`Test scratch directory was replaced: ${root}`)
    return true
  }
  const remove = async () => {
    if (await assertOwned()) await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
  try {
    await mkdir(tmp, { mode: 0o700 })
  } catch (error) {
    await remove()
    throw error
  }
  return {
    root, tmp, assertOwned, remove,
    environment: (env = process.env) => ({
      ...env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, FUTUREOX_TEST_RUN_DIR: root,
    }),
  }
}

export const detachedTestProcess = process.platform !== 'win32'

function signalTestTree(child, signal) {
  if (!child?.pid) return false
  if (!detachedTestProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return false
    return signal === 0 || child.kill(signal)
  }
  try {
    process.kill(-child.pid, signal)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    // Darwin can report EPERM between termination and reaping the last member.
    // Treat it as still present until the kernel confirms the group is gone.
    if (error.code === 'EPERM' && (signal === 0 || child.exitCode !== null || child.signalCode !== null)) return true
    throw error
  }
}

async function waitForTestTree(child, milliseconds) {
  const until = performance.now() + milliseconds
  while (signalTestTree(child, 0)) {
    if (performance.now() >= until) return false
    await delay(25)
  }
  return true
}

export function windowsTaskkillArgs(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('taskkill requires a positive process id')
  return ['/PID', String(pid), '/T', '/F']
}

function killWindowsTree(pid) {
  return new Promise(resolve => {
    // False when taskkill could not run or found no such process, so the caller
    // still stops the direct process itself.
    execFile('taskkill', windowsTaskkillArgs(pid), { windowsHide: true, timeout: 10_000 }, error => resolve(!error))
  })
}

// The CLI and Playwright each launch a private process group on POSIX.
// On Windows, `child.kill()` only stops the direct process and orphans Electron/
// sidecar grandchildren holding locks on scratch directories; use `taskkill /T /F`.
// That command walks the parent links, so it has to run while the direct process
// is alive: once a signal has stopped it, the command finds nothing to walk and
// the grandchildren it exists for stay running.
export async function stopTestTree(child, signal = 'SIGTERM', graceMs = 2000) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) {
      if (!(await killWindowsTree(child.pid))) {
        try { child.kill(signal) } catch {}
      }
      await waitForTestTree(child, 2000)
    }
    return
  }
  if (!signalTestTree(child, signal) || await waitForTestTree(child, graceMs)) return
  signalTestTree(child, 'SIGKILL')
  if (!(await waitForTestTree(child, 2000))) throw new Error(`Test process tree ${child.pid} did not stop`)
}

// Keep the failed assertion as the thrown error. A close timeout is its cause,
// or the next AggregateError entry when the assertion already has a cause.
export function preserveAcceptanceError(priorError, closeError) {
  if (priorError == null) return closeError
  if (closeError == null) return priorError
  if (priorError instanceof Error && !Object.hasOwn(priorError, 'cause') && !Object.isFrozen(priorError)) {
    priorError.cause = closeError
    return priorError
  }
  const message = priorError instanceof Error && priorError.message ? priorError.message : String(priorError)
  const nested = closeError instanceof AggregateError ? [...closeError.errors] : [closeError]
  return new AggregateError([priorError, ...nested], message)
}

export async function closeTestElectron(scratch, app, child, { closeTimeoutMs = 30_000, priorError } = {}) {
  // Playwright drops its dispatcher during close(). Keep the ChildProcess
  // handle while the application is still connected.
  let timer
  let closeError
  let resolvedChild = child
  try {
    if (resolvedChild === undefined) resolvedChild = app?.process()
    if (app) await Promise.race([
      app.close(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Owned Electron close timed out')), closeTimeoutMs)
      }),
    ])
  } catch (error) {
    closeError = error
    if (!priorError) throw error
  } finally {
    clearTimeout(timer)
    if (priorError) {
      try {
        await stopTestTree(resolvedChild)
        await scratch.remove()
      } catch (cleanupError) {
        closeError = preserveAcceptanceError(closeError, cleanupError)
      }
    } else {
      await stopTestTree(resolvedChild)
      await scratch.remove()
    }
  }
  if (priorError) {
    const preserved = preserveAcceptanceError(priorError, closeError)
    if (preserved) throw preserved
  }
  return resolvedChild
}

export async function closePackagedElectron(app, timeoutMs = 12_000) {
  if (!app) return
  const child = app.process()
  let timer
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
    await stopTestTree(child).catch(() => {})
  }
}
