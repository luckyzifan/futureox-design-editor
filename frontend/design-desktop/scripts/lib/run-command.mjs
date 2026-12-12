// Spawn a build tool without a shell. On Windows, npm-installed CLIs are .cmd
// shims that CreateProcess cannot start, so resolve the real executable first
// (bun ships bun.exe beside bun.cmd). A .cmd shim is only used through cmd.exe
// when no executable variant exists, and arguments that cmd.exe would expand
// (percent signs) are rejected instead of silently mangled. The resolver lives
// in scripts/lib so repository runners and the desktop build share it.
import { spawn as spawnAsync, spawnSync } from 'node:child_process'
import { spawnPlan } from '../../../../scripts/lib/resolve-tool.mjs'

export { quoteForCmd, resolveCommand, spawnPlan } from '../../../../scripts/lib/resolve-tool.mjs'

export function runBuildCommand(command, args, cwd, { env = process.env, platform = process.platform, spawn = spawnSync } = {}) {
  const plan = spawnPlan(command, args, { env, platform })
  const child = spawn(plan.command, plan.args, {
    cwd,
    stdio: 'inherit',
    shell: false,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    env,
  })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`${command} failed (${child.status ?? child.signal})`)
  return child
}

export function runBuildCommandAsync(command, args, cwd, { env = process.env, platform = process.platform } = {}) {
  const plan = spawnPlan(command, args, { env, platform })
  return new Promise((resolve, reject) => {
    const child = spawnAsync(plan.command, plan.args, {
      cwd,
      stdio: 'inherit',
      shell: false,
      ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      env,
    })
    child.once('error', reject)
    child.once('close', (status, signal) => {
      if (status !== 0) reject(new Error(`${command} failed (${status ?? signal})`))
      else resolve({ status, signal })
    })
  })
}