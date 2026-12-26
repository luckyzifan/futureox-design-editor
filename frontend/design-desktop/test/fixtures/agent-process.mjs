import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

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
