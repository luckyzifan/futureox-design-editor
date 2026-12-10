/**
 * Explicit local-first collaboration scope & fail-closed branching/merge guard
 * for the thin MCP adapter (#2176).
 *
 * Futureox Design is local-first: document branching, cloud merge, and conflict
 * resolution are explicit non-goals. Callers never get silent conflict-winner
 * guesses; any unsupported branching/merge request fails closed with
 * `code: 'unsupported_feature'`, `feature: 'document_branching_merge'`.
 */

export const LOCAL_COLLABORATION_SCOPE = Object.freeze({
  backend: false,
  branching: false,
  authenticatedActors: false,
  remoteApply: false,
  conflictMerge: false,
  authorityFromLocalProfile: false,
  workflowBoundary: 'local-first-external-git-or-copy',
  nonGoals: Object.freeze([
    'cloud-branching',
    'cloud-merge',
    'automatic-conflict-resolution',
  ]),
})

const BRANCHING_MERGE_TOOL_RE =
  /^(?:(?:design_)?(?:branch[._][A-Za-z0-9_.-]+|merge[._][A-Za-z0-9_.-]+|conflict[._][A-Za-z0-9_.-]+|collaboration[._](?:branch|merge|resolveConflict|resolve_conflict)(?:[._][A-Za-z0-9_.-]+)?))$/

export function isUnsupportedBranchingMergeTool(name) {
  return typeof name === 'string' && BRANCHING_MERGE_TOOL_RE.test(name)
}

export function unsupportedBranchingMergeFailure(requestedName) {
  return {
    ok: false,
    error: {
      code: 'unsupported_feature',
      feature: 'document_branching_merge',
      ...(typeof requestedName === 'string' && requestedName ? { method: requestedName } : {}),
      message:
        'Document branching, cloud merge, and conflict resolution are explicitly out of scope for local-first Futureox Design. Never guess conflict winners; export/copy independent .fd files or coordinate through external Git instead.',
      scope: LOCAL_COLLABORATION_SCOPE,
      retry: 'do-not-guess-conflict-winner',
    },
  }
}
