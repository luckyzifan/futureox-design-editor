import { spawn } from 'node:child_process'
import { detachedTestProcess, stopTestTree } from './test-scratch.mjs'

export async function runBoundedCommand(command, args, { timeoutMs, ...options }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('A positive command deadline is required')
  const child = spawn(command, args, { ...options, shell: false, detached: detachedTestProcess })
  const exit = new Promise(resolve => {
    child.once('exit', (status, signal) => resolve({ status: status ?? 1, signal }))
    child.once('error', error => resolve({ status: 1, error }))
  })
  let stopping
  let resolveStop
  const stopped = new Promise(resolve => { resolveStop = resolve })
  const stop = (signal, status, timedOut = false) => {
    stopping ??= stopTestTree(child, signal, 2000).then(
      () => ({ status, timedOut }),
      error => ({ status, timedOut, error }),
    )
    void stopping.then(resolveStop)
  }
  const interrupt = () => stop('SIGINT', 130)
  const terminate = () => stop('SIGTERM', 143)
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  const deadline = setTimeout(() => stop('SIGTERM', 124, true), timeoutMs)
  try {
    const result = await Promise.race([exit, stopped])
    if (stopping) return await stopping
    await stopTestTree(child)
    return result
  } finally {
    clearTimeout(deadline)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  }
}
