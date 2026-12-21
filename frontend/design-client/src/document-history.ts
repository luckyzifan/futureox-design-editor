import type { DesignDocument } from './model'
import type { DesktopSession } from './desktop-session'
import {
  createMilestoneRevision,
  duplicateLocalRevision,
  getRevision,
  labelLocalRevision,
  listRevisions,
  restoreRevision,
  type LocalRevisionEntry,
  type LocalRecord,
} from './local-store'

/**
 * One revision history backend for the whole editor. A desktop session with a
 * workspace routes every call to the sidecar's SQLite revisions; the browser
 * falls back to the IndexedDB revision store. Both keep the same semantics:
 * saves append snapshots, restore writes a brand-new revision and never
 * rewrites existing history.
 */
export type HistoryRoute = 'desktop' | 'local'
export type HistoryEntry = {
  revision: number
  summary?: string
  milestoneTitle?: string
  milestoneNote?: string
  isMilestone?: boolean
  createdAt: number
}
export type HistoryPage = {
  entries: HistoryEntry[]
  hasMore: boolean
  nextBeforeRevision?: number
}
export type HistorySnapshot = { document: DesignDocument; revision: number; createdAt?: number }
/** `false` means the restore did not happen (declined or failed); failures are reported by the session. */
export type HistoryRestore =
  | { restored: true; document: DesignDocument; revision: number; adopted: boolean }
  | false

/** The session surface the desktop route needs; tests substitute plain objects. */
export type HistorySession = Pick<
  DesktopSession,
  'supportsWorkspace' | 'listRevisions' | 'restoreWorkspace' | 'readWorkspaceRevision'
> &
  Partial<
    Pick<
      DesktopSession,
      'supportsWorkspaceNodes' | 'readWorkspaceNodes' | 'labelWorkspaceRevision' | 'createWorkspaceMilestone' | 'duplicateWorkspaceRevision'
    >
  >
export interface DocumentHistoryApi {
  readonly route: HistoryRoute
  list(documentId: string, beforeRevision?: number, milestonesOnly?: boolean): Promise<HistoryPage>
  loadNodes?: DesktopSession['readWorkspaceNodes']
  load(documentId: string, revision: number): Promise<HistorySnapshot | null>
  restore(documentId: string, revision: number, expectedRevision?: number): Promise<HistoryRestore>
  createMilestone?(document: DesignDocument, expectedRevision: number | undefined, title: string, note?: string): Promise<{ revision: number; updatedAt: number }>
  labelRevision?(documentId: string, revision: number, title: string, note?: string): Promise<void>
  duplicateRevision?(documentId: string, revision: number, newName?: string): Promise<{ document: DesignDocument; revision: number; updatedAt: number }>
}

/** Pure routing decision so panels never branch on the transport themselves. */
export function selectHistoryRoute(
  session:
    | { supportsWorkspace: boolean }
    | { supportsWorkspace(): boolean }
    | null
    | undefined,
): HistoryRoute {
  const capable =
    typeof session?.supportsWorkspace === 'function'
      ? session.supportsWorkspace()
      : session?.supportsWorkspace
  return capable ? 'desktop' : 'local'
}

export function createDocumentHistory(session?: HistorySession | null): DocumentHistoryApi {
  if (selectHistoryRoute(session) === 'desktop') {
    const desktop = session!
    return {
      route: 'desktop',
      ...(desktop.supportsWorkspaceNodes && desktop.readWorkspaceNodes
        ? { loadNodes: desktop.readWorkspaceNodes.bind(desktop) } : {}),
      async list(documentId, beforeRevision, milestonesOnly) {
        const page = milestonesOnly
          ? await desktop.listRevisions(documentId, beforeRevision, true)
          : await desktop.listRevisions(documentId, beforeRevision)
        if (page.status !== 'ok')
          throw new Error(page.status === 'cancelled' ? '已取消' : page.message)
        return {
          entries: page.revisions.map((entry) => ({
            revision: entry.revision,
            ...(entry.milestoneTitle ? { milestoneTitle: entry.milestoneTitle } : {}),
            ...(entry.milestoneNote ? { milestoneNote: entry.milestoneNote } : {}),
            ...(entry.isMilestone ? { isMilestone: entry.isMilestone } : {}),
            createdAt: entry.updatedAt,
          })),
          hasMore: !!page.hasMore,
          nextBeforeRevision: page.hasMore ? page.nextBeforeRevision : undefined,
        }
      },
      async load(documentId, revision) {
        const snapshot = await desktop.readWorkspaceRevision(documentId, revision)
        return snapshot && { document: snapshot.document, revision, createdAt: snapshot.updatedAt }
      },
      async restore(documentId, revision, expectedRevision = 0) {
        const restored = await desktop.restoreWorkspace(documentId, revision, expectedRevision)
        // The session already adopted the document into the editor (or reported
        // the failure itself); the caller only needs the outcome.
        return restored && { restored: true, ...restored, adopted: true }
      },
      ...(desktop.createWorkspaceMilestone
        ? {
            async createMilestone(document, expectedRevision, title, note) {
              const saved = await desktop.createWorkspaceMilestone!(document, expectedRevision ?? null, title, note)
              return { revision: saved.revision, updatedAt: saved.updatedAt }
            },
          }
        : {}),
      ...(desktop.labelWorkspaceRevision
        ? {
            async labelRevision(documentId, revision, title, note) {
              await desktop.labelWorkspaceRevision!(documentId, revision, title, note)
            },
          }
        : {}),
      ...(desktop.duplicateWorkspaceRevision
        ? {
            async duplicateRevision(documentId, revision, newName) {
              const snapshot = await desktop.readWorkspaceRevision(documentId, revision)
              const fallbackName = snapshot ? `${snapshot.document.name} (r${revision} 副本)`.slice(0, 200) : `设计副本 r${revision}`
              return desktop.duplicateWorkspaceRevision!(documentId, revision, (newName?.trim() || fallbackName).slice(0, 200))
            },
          }
        : {}),
    }
  }
  return {
    route: 'local',
    async list(documentId, _beforeRevision, milestonesOnly) {
      const records: LocalRevisionEntry[] = milestonesOnly
        ? await listRevisions(documentId, true)
        : await listRevisions(documentId)
      return {
        entries: records.map(({ revision, summary, milestoneTitle, milestoneNote, isMilestone, createdAt }) => ({
          revision,
          summary,
          ...(milestoneTitle ? { milestoneTitle } : {}),
          ...(milestoneNote ? { milestoneNote } : {}),
          ...(isMilestone ? { isMilestone } : {}),
          createdAt,
        })),
        hasMore: false,
      }
    },
    async load(documentId, revision) {
      const record: LocalRecord | null = await getRevision(documentId, revision)
      return record && { document: record.document, revision, createdAt: record.updatedAt }
    },
    async restore(documentId, revision, expectedRevision) {
      // Compare the viewed head inside the same transaction as the new snapshot.
      const record = await restoreRevision(documentId, revision, expectedRevision)
      return { restored: true, document: record.document, revision: record.revision, adopted: false }
    },
    async createMilestone(document, expectedRevision, title, note) {
      const saved = await createMilestoneRevision(document, expectedRevision, title, note)
      return { revision: saved.revision, updatedAt: saved.updatedAt }
    },
    async labelRevision(documentId, revision, title, note) {
      await labelLocalRevision(documentId, revision, title, note)
    },
    async duplicateRevision(documentId, revision, newName) {
      return duplicateLocalRevision(documentId, revision, newName)
    },
  }
}
