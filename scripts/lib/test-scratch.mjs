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

export function killWindowsProcessTree(pid, {
  platform = process.platform,
  execFileImpl = execFile,
  env = process.env,
  timeoutMs = 5_000,
} = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(false)
  const systemRoot = env.SystemRoot || env.windir
  const executable = systemRoot ? `${systemRoot}\\System32\\taskkill.exe` : 'taskkill'
  return new Promise(resolve => {
    execFileImpl(executable, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: timeoutMs,
    }, error => resolve(!error))
  })
}

function signalTestTree(child, signal, { platform = process.platform, killImpl = process.kill } = {}) {
  if (!child?.pid) return false
  if (platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return false
    return signal === 0 || child.kill(signal)
  }
  try {
    killImpl(-child.pid, signal)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    // Darwin can report EPERM between termination and reaping the last member.
    // Treat it as still present until the kernel confirms the group is gone.
    if (error.code === 'EPERM' && (signal === 0 || child.exitCode !== null || child.signalCode !== null)) return true
    throw error
  }
}

async function waitForTestTree(child, milliseconds, options) {
  const until = performance.now() + milliseconds
  while (signalTestTree(child, 0, options)) {
    if (performance.now() >= until) return false
    await delay(25)
  }
  return true
}

// On POSIX each test spawns a detached process group and we signal `-child.pid`.
// On Windows `child.kill()` only terminates the direct PID and orphans Chromium,
// Electron, and Rust sidecar children, so we invoke `taskkill /PID <pid> /T /F`
// before falling back to `child.kill()`.
export async function stopTestTree(child, signal = 'SIGTERM', graceMs = 2000, options = {}) {
  if (!child?.pid) return
  const platform = options.platform ?? process.platform
  if (platform === 'win32') {
    const killedTree = await killWindowsProcessTree(child.pid, {
      platform,
      execFileImpl: options.execFileImpl ?? execFile,
      env: options.env ?? process.env,
      timeoutMs: Math.max(graceMs, 3_000),
    })
    if (child.exitCode === null && child.signalCode === null) {
      if (!killedTree) {
        try { child.kill(signal) } catch {}
      }
      if (await waitForTestTree(child, graceMs, { platform })) return
      await killWindowsProcessTree(child.pid, {
        platform,
        execFileImpl: options.execFileImpl ?? execFile,
        env: options.env ?? process.env,
        timeoutMs: 3_000,
      })
      try { child.kill('SIGKILL') } catch {}
      if (!(await waitForTestTree(child, 2000, { platform }))) {
        throw new Error(`Test process tree ${child.pid} did not stop`)
      }
    }
    return
  }
  const signalOptions = { platform, killImpl: options.killImpl ?? process.kill }
  if (!signalTestTree(child, signal, signalOptions) || await waitForTestTree(child, graceMs, signalOptions)) return
  signalTestTree(child, 'SIGKILL', signalOptions)
  if (!(await waitForTestTree(child, 2000, signalOptions))) throw new Error(`Test process tree ${child.pid} did not stop`)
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
