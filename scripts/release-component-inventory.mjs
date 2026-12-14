#!/usr/bin/env node
// Top-level entrypoint for packaged and staged desktop release component & notice inventory (#88).
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runComponentInventoryCli } from '../frontend/design-desktop/scripts/release-component-inventory.mjs'

export * from '../frontend/design-desktop/scripts/release-component-inventory.mjs'

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const { exitCode } = runComponentInventoryCli(process.argv)
  process.exit(exitCode)
}
