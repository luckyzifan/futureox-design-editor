import { useEffect, useRef, useState } from 'react'
import type { DesktopBridge } from './desktop'
import type { DesktopSession, LeaveDecision, LeaveReason } from './desktop-session'
import type { Editor } from './engine'
import { recordLocalError } from './local-diagnostics'
import { recordClosedWorkspaceTab } from './WorkspaceTabs'

export type DesktopPrompt = {
  reason: LeaveReason
  targetName?: string
  targetRevision?: number
  settled: boolean
  resolve: (decision: LeaveDecision) => void
  rawResolve: (decision: LeaveDecision) => void
}

/** Owns the single visible leave-confirmation prompt. Replacing a prompt must
 * settle the previous caller (cancel) so tab busy state/callers never hang. */
export function useDesktopPromptController() {
  const [desktopPrompt, setDesktopPrompt] = useState<DesktopPrompt | null>(null)
  const desktopPromptRef = useRef<DesktopPrompt | null>(null)
  const desktopSessionRef = useRef<DesktopSession | undefined>(undefined)
  const cancelDesktopPromptRef = useRef<() => void>(() => {})
  const dismissForLeaveRef = useRef<() => void>(() => {})
  cancelDesktopPromptRef.current = () => {
    const pending = desktopPromptRef.current
    if (!pending) return
    desktopPromptRef.current = null
    setDesktopPrompt(null)
    if (!pending.settled) {
      pending.settled = true
      pending.rawResolve('cancel')
    }
  }
  useEffect(() => () => {
    const pending = desktopPromptRef.current
    desktopPromptRef.current = null
    if (pending && !pending.settled) {
      pending.settled = true
      pending.rawResolve('cancel')
    }
  }, [])
  const confirmLeave = (reason: LeaveReason) => new Promise<LeaveDecision>((rawResolve) => {
    dismissForLeaveRef.current()
    const previous = desktopPromptRef.current
    if (previous) {
      desktopPromptRef.current = null
      if (!previous.settled) {
        previous.settled = true
        previous.rawResolve('cancel')
      }
    }
    let entry: DesktopPrompt | undefined
    const resolve = (decision: LeaveDecision) => {
      if (!entry || entry.settled) return
      entry.settled = true
      if (desktopPromptRef.current === entry) {
        desktopPromptRef.current = null
        setDesktopPrompt(null)
      }
      rawResolve(decision)
    }
    entry = {
      reason,
      targetName: desktopSessionRef.current?.pendingLeaveDocumentName,
      targetRevision: desktopSessionRef.current?.pendingLeaveTargetRevision,
      settled: false,
      rawResolve,
      resolve,
    }
    desktopPromptRef.current = entry
    setDesktopPrompt(entry)
  })
  return { desktopPrompt, desktopSessionRef, confirmLeave, cancelDesktopPromptRef, dismissForLeaveRef }
}

export type DesktopCloseContext = {
  ready: boolean
  startupError: string
  switching: boolean
  desktopBusy: boolean
  desktopTransitioning: boolean
  editor: Editor
  desktop: DesktopBridge
  desktopSession?: DesktopSession
  multipleWorkspaceTabs: boolean
  documentChooser: { current: unknown }
  isModalActive: () => boolean
  commitEdits: () => boolean
  resumeEditor: () => void
  cancelPrompt: () => void
  dismissForLeave: () => void
}

/** Serializes native close/tab-close handshakes. A real window close upgrades an
 * in-flight single-tab prompt to the newest request ID; startup failures allow
 * the window to close instead of silently refusing forever. */
export class DesktopCloseFlow {
  private pendingStartupClose?: { requestId: string; intent?: 'tab' }
  private windowCloseFlow?: { requestId: string }
  private tabCloseFlow?: { task: Promise<void>; superseded: boolean }

  hasPendingStartupClose() { return !!this.pendingStartupClose }
  resumePending(ctx: DesktopCloseContext) {
    if (!this.pendingStartupClose || (!ctx.ready && !ctx.startupError)) return
    const pending = this.pendingStartupClose
    this.pendingStartupClose = undefined
    this.handle(pending, ctx)
  }

  handle(request: { requestId: string; intent?: 'tab' }, ctx: DesktopCloseContext) {
    const { requestId, intent } = request
    if (!ctx.ready) {
      if (!ctx.startupError) {
        // Keep the host request pending; its 20s native fallback stays a fail-safe.
        this.pendingStartupClose = request
        return
      }
      // Startup failed before any editable document was admitted.
      void ctx.desktop.respondToClose({ allow: true, requestId }).catch(error => { recordLocalError('desktop', error) })
      return
    }
    const activeWindowClose = this.windowCloseFlow
    if (activeWindowClose) {
      if (intent === 'tab') {
        void ctx.desktop.respondToClose({ allow: false, requestId }).catch(error => { recordLocalError('desktop', error) })
        return
      }
      // A real window close supersedes the pending tab-scoped request (⌘W).
      // Upgrade the same prompt/flow so its decision settles the newest ID.
      if (activeWindowClose.requestId !== requestId) {
        activeWindowClose.requestId = requestId
        void ctx.desktop.acknowledgeClose?.({ requestId, state: 'awaiting-user' }).catch(error => { recordLocalError('desktop', error) })
      }
      return
    }
    // Tab-scoped close (⌘W) never closes the window while another workspace
    // tab is open, in both Figma and Sketch layouts. The last tab falls
    // through to the window close handshake with its dirty confirmation.
    if (intent === 'tab' && ctx.multipleWorkspaceTabs && ctx.desktopSession) {
      if (this.tabCloseFlow) {
        void ctx.desktop.respondToClose({ allow: false, requestId }).catch(error => { recordLocalError('desktop', error) })
        return
      }
      const session = ctx.desktopSession
      const flow = { task: Promise.resolve(), superseded: false }
      this.tabCloseFlow = flow
      const id = ctx.editor.state.doc.id, generation = ctx.editor.sessionGeneration, name = ctx.editor.state.doc.name
      flow.task = (async () => {
        try {
          const result = await ctx.desktop.respondToClose({ allow: false, requestId })
          if (!result.accepted || flow.superseded || !ctx.ready || ctx.switching || ctx.editor.state.busy || ctx.editor.interactionActive ||
              ctx.isModalActive() || ctx.editor.sessionGeneration !== generation ||
              ctx.editor.state.doc.id !== id || !ctx.commitEdits()) return
          const closed = await session.closeWorkspaceTab(id)
          if (closed) recordClosedWorkspaceTab(session, { id, name })
        } catch (error) { ctx.editor.notify(String(error)) }
      })().finally(() => { if (this.tabCloseFlow === flow) this.tabCloseFlow = undefined })
      return
    }
    if (intent === 'tab' && ctx.documentChooser.current) {
      const dismiss = ctx.ready && !ctx.switching && !ctx.desktopBusy && !ctx.desktopTransitioning && !ctx.isModalActive()
      void ctx.desktop.respondToClose({ allow: false, requestId }).then(result => {
        if (result.accepted && dismiss && ctx.documentChooser.current) ctx.resumeEditor()
      }).catch(error => { ctx.editor.notify(String(error)) })
      return
    }
    const flow = { requestId }
    this.windowCloseFlow = flow
    ctx.dismissForLeave()
    // Pause the host's 20s unresponsive-renderer watchdog while the user
    // reads the save-confirmation dialog or waits for a large save to finish.
    void ctx.desktop.acknowledgeClose?.({ requestId, state: 'awaiting-user' }).catch(error => { recordLocalError('desktop', error) })
    let responded = false
    void (async () => {
      const tabFlow = this.tabCloseFlow
      if (tabFlow) {
        tabFlow.superseded = true
        ctx.cancelPrompt()
        try { await tabFlow.task } catch (error) { recordLocalError('desktop', error) }
      }
      const approved = ctx.ready && ctx.desktopSession ? await ctx.desktopSession.requestClose() : false
      const allow = approved && !!ctx.desktopSession?.closeReady
      const answeredRequestId = flow.requestId
      responded = true
      let response = await ctx.desktop.respondToClose({ allow, requestId: answeredRequestId })
      if (!response.accepted && flow.requestId !== answeredRequestId)
        response = await ctx.desktop.respondToClose({ allow, requestId: flow.requestId })
      if (!allow || !response.accepted) ctx.desktopSession?.cancelClose()
    })().catch((error) => {
      ctx.desktopSession?.cancelClose()
      if (!responded) {
        // Release the host's closePending fence so future close/Cmd+Q requests
        // never stay permanently wedged after an unexpected close-flow failure.
        void ctx.desktop.respondToClose({ allow: false, requestId: flow.requestId })
          .catch(replyError => { recordLocalError('desktop', replyError) })
      }
      const detail = String(error)
      ctx.editor.notify(`关闭请求失败，设计已保留：${detail}`, { key: 'closeFailedDocumentRetained', error: detail })
    }).finally(() => {
      if (this.windowCloseFlow === flow) this.windowCloseFlow = undefined
    })
  }
}
