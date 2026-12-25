import { dispatchEditorCommand } from './editor-commands'
import { pageDivider } from './fig-document'
import { interfacePreference } from './interface-preference'
import { editableOwnsKeyboard } from './modal-keyboard'
import type { Editor } from './engine'
import type { DesktopSession } from './desktop-session'

export type DeepLinkTarget = { documentId: string; pageId?: string; nodeId?: string }

const MISSING_DESIGN_MESSAGE = {
  en: 'Could not find the linked design in the local library',
  'zh-CN': '未在本机文档库中找到该链接对应的设计',
} as const
const missingDesignMessage = () => MISSING_DESIGN_MESSAGE[interfacePreference.getSnapshot().locale] ?? MISSING_DESIGN_MESSAGE['zh-CN']

/** Opens the linked local document when needed. Busy sessions wait for their
 * in-flight operation instead of misreporting a missing document. */
export async function openDeepLink(
  link: DeepLinkTarget,
  { editor, session, notify }: {
    editor: Editor
    session: DesktopSession | undefined
    notify: (message: string) => void
  },
) {
  if (!link || typeof link.documentId !== 'string') return false
  if (editor.state.doc.id === link.documentId) return true
  if (!session?.supportsWorkspace) {
    notify(missingDesignMessage())
    return false
  }
  const opened = await session.openWorkspaceAndWait(link.documentId)
  if (!opened) {
    if (session.consumeUnavailableWorkspaceTab(link.documentId)) {
      notify(missingDesignMessage())
    } else if (session.status.error) {
      notify(session.status.error)
    }
    return false
  }
  return editor.state.doc.id === link.documentId
}

/** Applies page/node navigation once the linked document is mounted. */
export async function applyDeepLinkNavigation(link: DeepLinkTarget, editor: Editor) {
  if (!link || editor.state.doc.id !== link.documentId) return false
  const { doc } = editor.state
  let targetPage = link.pageId
  if (link.nodeId && doc.nodes[link.nodeId]) {
    const parents = editor.parentMap()
    let root = link.nodeId
    while (parents.get(root) && doc.nodes[parents.get(root)!]) root = parents.get(root)!
    const owningPage = parents.get(root)
    if (owningPage && doc.pages.some(page => page.id === owningPage)) targetPage = owningPage
  }
  if (targetPage && doc.pages.some(page => page.id === targetPage && !pageDivider(page)) &&
      editor.state.page !== targetPage && !editor.switchPage(targetPage)) return false
  if (link.nodeId && editor.state.doc.nodes[link.nodeId]) {
    const active = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null
    if (active && editableOwnsKeyboard(active)) active.blur?.()
    await dispatchEditorCommand(editor, 'jump-to-node', { nodeId: link.nodeId, navigation: true })
    return true
  }
  if (link.nodeId && !link.pageId && doc.pages.some(page => page.id === link.nodeId && !pageDivider(page))) {
    if (editor.state.page !== link.nodeId) editor.switchPage(link.nodeId)
  }
  return true
}
