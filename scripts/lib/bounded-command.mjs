import { spawn } from 'node:child_process'
import { detachedTestProcess, stopTestTree } from './test-scratch.mjs'
import { spawnPlan } from './resolve-tool.mjs'

export async function runBoundedCommand(command, args, { timeoutMs, captureOutput = false, ...options }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('A positive command deadline is required')
  // bun and other npm-installed CLIs are .cmd shims on Windows; the plan resolves
  // the real executable or routes a shim through cmd.exe with quoted argv.
  const plan = spawnPlan(command, args, { env: options.env ?? process.env })
  const child = spawn(plan.command, plan.args, {
    ...options,
    ...(captureOutput ? { stdio: ['ignore', 'pipe', 'pipe'] } : {}),
    shell: false,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    detached: detachedTestProcess,
  })
  const captured = captureOutput
    ? new Promise(resolve => {
        const chunks = { stdout: [], stderr: [] }
        let fallback
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(fallback)
          resolve({
            stdout: Buffer.concat(chunks.stdout).toString('utf8'),
            stderr: Buffer.concat(chunks.stderr).toString('utf8'),
          })
        }
        child.stdout?.on('data', chunk => chunks.stdout.push(chunk))
        child.stderr?.on('data', chunk => chunks.stderr.push(chunk))
        child.once('close', finish)
        child.once('error', finish)
        // The deadline/cleanup kills the whole owned tree; bound the stream wait
        // so a pipe held outside the tree cannot keep the caller alive.
        child.once('exit', () => { if (!settled) fallback = setTimeout(finish, 250) })
      })
    : null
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
    let final
    if (stopping) {
      final = await stopping
    } else {
      await stopTestTree(child)
      final = result
    }
    if (!captured) return final
    return { ...final, ...(await captured) }
  } finally {
    clearTimeout(deadline)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  }
}
