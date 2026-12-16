// Launch a Python 3 script with a platform-appropriate interpreter: Windows
// installers ship `py` or `python`, POSIX systems usually only ship `python3`.
// Set PYTHON to override the search.
import { spawnSync } from 'node:child_process'

const [script, ...args] = process.argv.slice(2)
if (!script) {
  console.error('Usage: node scripts/run-python.mjs <script.py> [args...]')
  process.exit(2)
}

const utf8Environment = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }

function run(interpreter, launcher = []) {
  const child = spawnSync(interpreter, [...launcher, script, ...args], { stdio: 'inherit', env: utf8Environment })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

if (process.platform !== 'win32') run('python3')

const candidates = process.env.PYTHON ? [process.env.PYTHON] : ['py', 'python', 'python3']

for (const candidate of candidates) {
  const launcher = candidate === 'py' ? ['-3'] : []
  if (spawnSync(candidate, [...launcher, '--version'], { stdio: 'ignore', env: utf8Environment }).status !== 0) continue
  run(candidate, launcher)
}

console.error('Python 3 is required; set PYTHON to its executable')
process.exit(1)
