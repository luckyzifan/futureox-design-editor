import { useEffect, useState, useSyncExternalStore } from 'react'
import { jumpToNode } from './canvas-navigation'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { subscribeSketchUnlinkMove, type SketchUnlinkMoveNotice } from './sketch-library-links'

export function SketchLibraryUnlinkBanner({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [notice, setNotice] = useState<SketchUnlinkMoveNotice>()
  const documentId = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument.id)
  useEffect(() => subscribeSketchUnlinkMove(next => setNotice(next)), [])
  if (!notice || notice.documentId !== documentId || !editor.authoredDocument.nodes[notice.nodeId]) return null
  const go = () => {
    if (!editor.switchPage(notice.pageId)) return
    editor.select([notice.nodeId])
    const host = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    jumpToNode(editor, notice.nodeId, { width: host?.clientWidth || 800, height: host?.clientHeight || 600 })
    document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
    setNotice(undefined)
  }
  return (
    <div className="desktop-conflict sketch-library-unlink-banner" role="status" data-testid="sketch-library-unlink-banner">
      <span>{en ? `“${notice.name}” was moved to the Components page.` : `“${notice.name}”已移至组件页面。`}</span>
      <button type="button" data-testid="sketch-library-unlink-go" onClick={go}>{en ? 'Go to Components' : '前往组件页面'}</button>
      <button type="button" aria-label={en ? 'Dismiss' : '关闭'} onClick={() => setNotice(undefined)}>×</button>
    </div>
  )
}
