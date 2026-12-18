#!/usr/bin/env node
import { isMainScript } from './lib/invoked.mjs'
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

const isDirect = isMainScript(import.meta.url)
if (isDirect) {
  runStagedReleaseAcceptanceCli().catch(error => {
    process.stderr.write(`[verify-staged-release-acceptance] ${error?.message ?? String(error)}\n`)
    process.exitCode = error?.code === 'MISSING_STAGED_ARTIFACTS' ? 2 : 1
  })
}
