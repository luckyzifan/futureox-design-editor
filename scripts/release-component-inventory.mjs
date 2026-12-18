#!/usr/bin/env node
// Top-level entrypoint for packaged and staged desktop release component & notice inventory (#88).
import { isMainScript } from './lib/invoked.mjs'
import { runComponentInventoryCli } from '../frontend/design-desktop/scripts/release-component-inventory.mjs'

export * from '../frontend/design-desktop/scripts/release-component-inventory.mjs'

const invoked = isMainScript(import.meta.url)
if (invoked) {
  const { exitCode } = runComponentInventoryCli(process.argv)
  process.exit(exitCode)
}
