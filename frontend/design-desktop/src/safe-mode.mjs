import { execFileSync } from 'node:child_process'

/** Safe Mode disables every local plugin for this launch only. Explicit flags
 * or environment values are host-owned; a macOS launch while Shift is held is
 * probed once before the plugin folder is scanned. */
export function safeModeRequested({
  argv = [],
  env = {},
  platform = process.platform,
  shiftHeld,
  probeShift,
} = {}) {
  if (shiftHeld === true) return true
  if (argv.includes('--safe-mode') || env.FUTUREOX_SAFE_MODE === '1' || env.FUTUREOX_SAFE_MODE_SHIFT === '1') return true
  if (typeof shiftHeld === 'boolean') return false
  if (platform !== 'darwin' && platform !== 'mac') return false
  if (env.NODE_TEST_CONTEXT || env.FUTUREOX_DISABLE_SHIFT_PROBE === '1') return false
  try {
    if (probeShift) return !!probeShift()
    const result = execFileSync('/usr/bin/osascript', [
      '-l', 'JavaScript', '-e',
      'ObjC.import("AppKit"); ($.NSEvent.modifierFlags & $.NSEventModifierFlagShift) !== 0',
    ], { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] })
    return result.trim() === 'true'
  } catch {
    return false
  }
}
