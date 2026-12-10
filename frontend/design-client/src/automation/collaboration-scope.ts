/**
 * Explicit local-first collaboration scope & fail-closed contract (#2176).
 *
 * Futureox Design is local-first: document branching, cloud merge, and
 * automatic conflict resolution are explicit non-goals. Any unsupported
 * branching/merge request must fail closed with a structured
 * `unsupported_feature` error instead of silently dropping edits or guessing
 * conflict winners. Authenticated actors, remote apply, and permissions may
 * only ever come from trusted host/server policy, never document or caller fields.
 */

export const LOCAL_COLLABORATION_SCOPE = Object.freeze({
  backend: false,
  branching: false,
  authenticatedActors: false,
  remoteApply: false,
  conflictMerge: false,
  authorityFromLocalProfile: false,
  workflowBoundary: 'local-first-external-git-or-copy' as const,
  nonGoals: Object.freeze([
    'cloud-branching',
    'cloud-merge',
    'automatic-conflict-resolution',
  ] as const),
})

export const UNSUPPORTED_BRANCHING_MERGE_METHODS = Object.freeze([
  'branch.create',
  'branch.list',
  'branch.switch',
  'branch.merge',
  'branch.resolveConflict',
  'collaboration.branch',
  'collaboration.merge',
  'collaboration.resolveConflict',
] as const)

const BRANCHING_MERGE_METHOD_RE =
  /^(?:(?:design_)?(?:branch[._][A-Za-z0-9_.-]+|merge[._][A-Za-z0-9_.-]+|conflict[._][A-Za-z0-9_.-]+|collaboration[._](?:branch|merge|resolveConflict|resolve_conflict)(?:[._][A-Za-z0-9_.-]+)?))$/

export function isUnsupportedBranchingMergeMethod(name: unknown): boolean {
  return typeof name === 'string' && BRANCHING_MERGE_METHOD_RE.test(name)
}

export interface UnsupportedBranchingMergeFailure {
  readonly ok: false
  readonly error: {
    readonly code: 'unsupported_feature'
    readonly feature: 'document_branching_merge'
    readonly method?: string
    readonly message: string
    readonly scope: typeof LOCAL_COLLABORATION_SCOPE
    readonly retry: 'do-not-guess-conflict-winner'
  }
}

export function createUnsupportedBranchingMergeError(method?: string): UnsupportedBranchingMergeFailure {
  return {
    ok: false,
    error: {
      code: 'unsupported_feature',
      feature: 'document_branching_merge',
      ...(method ? { method } : {}),
      message:
        'Document branching, cloud merge, and conflict resolution are explicitly out of scope for local-first Futureox Design. Never guess conflict winners; export/copy independent .fd files or coordinate through external Git instead.',
      scope: LOCAL_COLLABORATION_SCOPE,
      retry: 'do-not-guess-conflict-winner',
    },
  }
}
