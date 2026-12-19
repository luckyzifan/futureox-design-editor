import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'

// Poll against elapsed time. Counting event-loop turns can exhaust the
// entire timeout before the filesystem reports a single directory entry.
export async function waitForDialog(predicate, label) {
  const end = performance.now() + 5000
  while (!predicate()) {
    if (performance.now() >= end) assert.fail(`Timed out waiting for ${label}`)
    await pause(5)
  }
}
