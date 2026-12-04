// Launch a Python 3 script with a platform-appropriate interpreter: Windows
// installers ship `py` or `python`, POSIX systems usually only ship `python3`.
// Set PYTHON to override the search.
import { spawnSync } from 'node:child_process'

const [script, ...args] = process.argv.slice(2)
if (!script) {
  console.error('Usage: node scripts/run-python.mjs <script.py> [args...]')
  process.exit(2)
}

const candidates = process.env.PYTHON
  ? [process.env.PYTHON]
  : process.platform === 'win32'
    ? ['py', 'python', 'python3']
    : ['python3', 'python']

for (const candidate of candidates) {
  const launcher = candidate === 'py' ? ['-3'] : []
  if (spawnSync(candidate, [...launcher, '--version'], { stdio: 'ignore' }).status !== 0) continue
  const child = spawnSync(candidate, [...launcher, script, ...args], { stdio: 'inherit' })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

console.error('Python 3 is required; set PYTHON to its executable')
process.exit(1)