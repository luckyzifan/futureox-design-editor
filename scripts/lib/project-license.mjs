// Shared by the source audit, desktop packager and release inventories.
// The MIT text covers historical portions and specifically licensed assets.
export const PROJECT_LICENSE = 'AGPL-3.0-only'
export const LEGACY_LICENSE_PATH = 'LICENSES/MIT.txt'
export const PROJECT_NOTICES = Object.freeze(['LICENSE', 'NOTICE', LEGACY_LICENSE_PATH])
// https://www.gnu.org/licenses/agpl-3.0.txt, verbatim FSF distribution.
export const AGPL_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0'
export const MIT_SHA256 = '93d12ad55771e65d422db6171a02bfbe6e53e1209a6ce790a7f3915f0f31cf29'

// The release auditor also runs against historical source checkouts. Never
// infer current licensing from a file name or relabel a shipped MIT build.
export function projectTerms(sha256) {
  if (sha256 === MIT_SHA256) return { license: 'MIT', paths: ['LICENSE'] }
  if (sha256 === AGPL_SHA256) return { license: PROJECT_LICENSE, paths: PROJECT_NOTICES }
  throw new Error('Unrecognized Futureox project license')
}
