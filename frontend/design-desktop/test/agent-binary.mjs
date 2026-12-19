import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function builtAgent() {
  const executable = process.platform === 'win32' ? 'futureox-design-agent.exe' : 'futureox-design-agent'
  const directories = ['../dist/bin/', ...['desktop-dev', 'release', 'debug'].map(profile => '../../../design-studio/target/' + profile + '/')]
  const paths = directories.map(directory => fileURLToPath(new URL(directory + executable, import.meta.url)))
  return [process.env.DESIGN_AGENT_BIN, ...paths].find(file => file && existsSync(file))
}
