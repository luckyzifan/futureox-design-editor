import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function builtAgent() {
  const name = 'futureox-design-agent' + (process.platform === 'win32' ? '.exe' : '')
  return [
    process.env.DESIGN_AGENT_BIN,
    ...['../../dist/bin', ...['desktop-dev', 'release', 'debug'].map(profile =>
      '../../../../design-studio/target/' + profile)].map(dir => fileURLToPath(new URL(dir + '/' + name, import.meta.url))),
  ].find(file => file && existsSync(file))
}

// Launch a real child with the same pipes, environment, bind address and
// cancellation path as the packaged agent. Windows cannot execute a shebang.
export async function agentScript(dir, name, body) {
  const file = path.join(dir, name)
  await writeFile(file, body)
  return file
}

export function spawnScript(file, args, options) {
  return spawn(process.execPath, [file, ...args], options)
}
