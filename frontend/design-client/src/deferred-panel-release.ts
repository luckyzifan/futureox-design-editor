import { startTransition, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { shallowEqual, useEditorPanelSlice, type PanelSnapshot } from './editor-selectors'
import { isOptInFlagEnabled } from './kernel/render-flag-policy'

const EMPTY_DEPS: readonly unknown[] = []

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

/** The snapshot a panel reads. It is exactly editor.panelSnapshot, except under
 * the opt-in VITE_DESIGN_DEFERRED_PANEL_RELEASE flag: there a canvas gesture
 * release is adopted in a transition. The render on the release commit keeps
 * the pre-release snapshot, so the canvas takes the committed state and can
 * paint before the panel renders the release, and that render stays
 * interruptible by the next input. Every other change, including a property
 * commit typed into a panel, is adopted by the render that observed it.
 *
 * The flag is a build-time constant, so a component always takes one path.
 * With the flag off this is the plain store subscription and nothing else. */
export const usePanelSnapshot: (editor: Editor) => PanelSnapshot = isOptInFlagEnabled(
  import.meta.env, 'VITE_DESIGN_DEFERRED_PANEL_RELEASE') ? useDeferredRelease : useCommitted

function useCommitted(editor: Editor): PanelSnapshot {
  return useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
}

function useDeferredRelease(editor: Editor): PanelSnapshot {
  const snapshot = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const release = editor.isPanelRelease(snapshot)
  // What a release shows until its transition lands: the last snapshot that
  // was not a release still waiting for it.
  const settled = useRef<PanelSnapshot>(snapshot)
  const [adoptedVersion, adopt] = useState(snapshot.version)
  useLayoutEffect(() => {
    if (!release || adoptedVersion === snapshot.version) settled.current = snapshot
  }, [adoptedVersion, release, snapshot])
  useEffect(() => {
    if (!release || settled.current === snapshot) return
    const frame = requestAnimationFrame(() => {
      // Give pending input and the release frame a turn before work on the
      // stale layer list. Adoption itself is interruptible.
      if (editor.panelSnapshot() === snapshot && editor.isPanelRelease(snapshot))
        startTransition(() => adopt(snapshot.version))
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, release, snapshot])
  return release && adoptedVersion !== snapshot.version ? settled.current : snapshot
}

type DeferredSliceBox<T> = {
  editor: Editor
  deps: readonly unknown[]
  select: (panel: PanelSnapshot) => T
  isEqual: (prev: T, next: T) => boolean
  panel: PanelSnapshot | undefined
  value: T | undefined
  hasValue: boolean
  settledValue: T | undefined
  hasSettled: boolean
  adoptedVersion: number
  pendingRelease: PanelSnapshot | undefined
  frame: number | undefined
  notifying: boolean
  subscribed: boolean
  microtask: boolean
  adopt: (version: number) => void
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => T
}

function scheduleRelease<T>(box: DeferredSliceBox<T>, editor: Editor, raw: PanelSnapshot) {
  if (box.pendingRelease === raw) return
  if (box.frame !== undefined) cancelAnimationFrame(box.frame)
  box.pendingRelease = raw
  box.frame = requestAnimationFrame(() => {
    box.frame = undefined
    if (box.pendingRelease !== raw) return
    if (editor.panelSnapshot() !== raw || !editor.isPanelRelease(raw)) return
    box.pendingRelease = undefined
    startTransition(() => box.adopt(raw.version))
  })
}

function cancelRelease<T>(box: DeferredSliceBox<T>) {
  box.pendingRelease = undefined
  if (box.frame !== undefined) {
    cancelAnimationFrame(box.frame)
    box.frame = undefined
  }
}

function createDeferredSubscribe<T>(box: DeferredSliceBox<T>): (listener: () => void) => () => void {
  return (listener) => {
    const editor = box.editor
    box.subscribed = true
    const inspect = () => {
      box.microtask = false
      if (!box.subscribed || box.editor !== editor) return
      const current = editor.panelSnapshot()
      if (editor.isPanelRelease(current) && current.version !== box.adoptedVersion) {
        scheduleRelease(box, editor, current)
      } else if (box.pendingRelease) {
        cancelRelease(box)
      }
    }
    const stop = editor.subscribe(() => {
      box.notifying = true
      try { listener() } finally { box.notifying = false }
      if (!box.microtask) {
        box.microtask = true
        queueMicrotask(inspect)
      }
    })
    return () => {
      box.subscribed = false
      cancelRelease(box)
      stop()
    }
  }
}

function createDeferredSnapshot<T>(box: DeferredSliceBox<T>): () => T {
  return () => {
    const editor = box.editor
    const panel = editor.panelSnapshot()
    if (editor.isPanelRelease(panel) && panel.version !== box.adoptedVersion) {
      return (box.hasSettled ? box.settledValue : box.value) as T
    }
    if (!box.hasValue || box.panel !== panel) {
      const next = box.select(panel)
      if (!box.hasValue || !box.isEqual(box.value as T, next)) {
        box.value = next
        box.hasValue = true
      }
      box.panel = panel
    }
    if (!box.notifying) {
      box.settledValue = box.value
      box.hasSettled = true
    }
    return box.value as T
  }
}

function useDeferredReleaseSlice<T>(
  editor: Editor,
  select: (panel: PanelSnapshot) => T,
  isEqual: (prev: T, next: T) => boolean,
  deps: readonly unknown[],
): T {
  const [adopted, setAdopted] = useState(() => ({ editor, version: editor.panelSnapshot().version }))
  const boxRef = useRef<DeferredSliceBox<T> | null>(null)
  let box = boxRef.current
  if (!box) {
    const created: DeferredSliceBox<T> = {
      editor,
      deps,
      select,
      isEqual,
      panel: undefined,
      value: undefined,
      hasValue: false,
      settledValue: undefined,
      hasSettled: false,
      adoptedVersion: adopted.version,
      pendingRelease: undefined,
      frame: undefined,
      notifying: false,
      subscribed: false,
      microtask: false,
      adopt: (version) => {
        const current = boxRef.current
        if (!current || current.adoptedVersion === version) return
        setAdopted({ editor: current.editor, version })
      },
      subscribe: () => () => {},
      getSnapshot: () => undefined as T,
    }
    created.subscribe = createDeferredSubscribe(created)
    created.getSnapshot = createDeferredSnapshot(created)
    boxRef.current = created
    box = created
  } else {
    const editorChanged = box.editor !== editor
    const depsChanged = !sameDeps(box.deps, deps)
    box.select = select
    box.isEqual = isEqual
    if (editorChanged) {
      box.subscribed = false
      cancelRelease(box)
      box.editor = editor
      box.deps = deps
      box.panel = undefined
      box.value = undefined
      box.hasValue = false
      box.settledValue = undefined
      box.hasSettled = false
      box.subscribe = createDeferredSubscribe(box)
    } else if (depsChanged) {
      box.deps = deps
      box.panel = undefined
      box.hasValue = false
      box.settledValue = undefined
      box.hasSettled = false
    }
  }
  box.adoptedVersion = adopted.editor === editor ? adopted.version : editor.panelSnapshot().version
  return useSyncExternalStore(box.subscribe, box.getSnapshot, box.getSnapshot)
}

const usePanelSnapshotSliceImpl: <T>(
  editor: Editor,
  select: (panel: PanelSnapshot) => T,
  isEqual: (prev: T, next: T) => boolean,
  deps: readonly unknown[],
) => T = isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_DEFERRED_PANEL_RELEASE')
  ? useDeferredReleaseSlice
  : useEditorPanelSlice

/**
 * `useEditorPanelSlice`, except the opt-in deferred-panel-release flag delays
 * canvas gesture release adoption for slice-based panels too. Unrelated
 * publications still compare equal in the selector and skip a render.
 */
export function usePanelSnapshotSlice<T>(
  editor: Editor,
  select: (panel: PanelSnapshot) => T,
  isEqual: (prev: T, next: T) => boolean = shallowEqual,
  deps: readonly unknown[] = EMPTY_DEPS,
): T {
  return usePanelSnapshotSliceImpl(editor, select, isEqual, deps)
}
