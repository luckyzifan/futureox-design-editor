#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  locateStagedArtifacts,
  runStagedReleaseAcceptance,
  runStagedReleaseAcceptanceCli,
  verifySourceFixturesImmutable,
} from '../frontend/design-desktop/scripts/verify-staged-release-acceptance.mjs'

export {
  locateStagedArtifacts,
  runStagedReleaseAcceptance,
  runStagedReleaseAcceptanceCli,
  verifySourceFixturesImmutable,
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirect) {
  runStagedReleaseAcceptanceCli().catch(error => {
    process.stderr.write(`[verify-staged-release-acceptance] ${error?.message ?? String(error)}\n`)
    process.exitCode = error?.code === 'MISSING_STAGED_ARTIFACTS' ? 2 : 1
  })
}
