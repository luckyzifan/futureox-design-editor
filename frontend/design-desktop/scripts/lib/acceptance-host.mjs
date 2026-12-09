// Shared host rules for the Sketch acceptance scripts.
// The editor's primary modifier is Meta on macOS and Control on every other host.
// Sketch.app's sketchtool is a macOS executable; other hosts record it as not-run.

const DARWIN_SKETCHTOOL = '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const NOT_RUN_REASON = 'Native Sketch.app diff and migrate run on macOS only'

export function commandModifier(platform = process.platform) {
  return platform === 'darwin' ? 'Meta' : 'Control'
}

export function sketchAcceptanceLaunchArgs(desktop, profile, platform = process.platform) {
  const args = [desktop, `--desktop-acceptance-profile=${profile}`]
  return platform === 'linux' ? ['--force-device-scale-factor=1', ...args, '--core-cpu-only'] : args
}

export function acceptanceChord(tail, platform = process.platform) {
  if (typeof tail !== 'string') throw new Error('Invalid acceptance chord')
  const parts = tail.split('+')
  if (parts.length === 0 || parts.some(part => !/^[A-Za-z0-9]+$/.test(part) || part === 'Meta' || part === 'Control'))
    throw new Error('Invalid acceptance chord')
  return `${commandModifier(platform)}+${tail}`
}

export function nativeSketchToolInvocation({
  platform = process.platform,
  envPath = process.env.SKETCHTOOL,
} = {}) {
  if (platform !== 'darwin') {
    return { run: false, nativeSketchTool: 'not-run', reason: NOT_RUN_REASON }
  }
  const executable = typeof envPath === 'string' && envPath.length > 0 ? envPath : DARWIN_SKETCHTOOL
  return { run: true, nativeSketchTool: 'checked', executable }
}

export function nativeSketchToolReport(plan) {
  if (plan?.run) return { nativeSketchTool: 'checked' }
  return { nativeSketchTool: 'not-run', nativeSketchToolReason: plan?.reason || NOT_RUN_REASON }
}

export async function invokeNativeSketchTool(plan, command) {
  if (!plan?.run) return
  if (typeof command !== 'function') throw new Error('Native sketchtool command is missing')
  if (typeof plan.executable !== 'string' || plan.executable.length === 0)
    throw new Error('Native sketchtool executable is missing')
  await command(plan.executable)
}
