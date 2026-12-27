// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { interactionExtensions, validatePrototype } from '../automation/interactions'
import { createScssColorSession } from '../automation/scss-export'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node, paint, uid, type DesignDocument } from '../model'
import {
  AI_CHECKPOINTS_KEY,
  checkpointPreviewBounds,
  clearAiCheckpoints,
  listAiCheckpoints,
  restoreAiCheckpoint,
  type AiCheckpoint,
} from './ai-checkpoints'
import {
  addAnnotation,
  addAnnotationsForSelection,
  annotationQueueSnapshot,
  locateAnnotation,
  resetAnnotationQueueForTests,
  updateAnnotation,
} from './annotation-queue'
import {
  applyWorkflowTemplate,
  listWorkflowTemplates,
  type WorkflowTemplate,
} from './workflow-templates'

afterEach(() => {
  resetAnnotationQueueForTests()
  clearAiCheckpoints()
  window.localStorage.clear()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
})

describe('Issue #8184 (R83-G7): offline automation & local Design AI regressions', () => {
  describe('scss-export.ts', () => {
    it('resolves extended-collection parent fallback via active parent mode and handles literal NUL in CSS body', () => {
      const doc = blank('SCSS Extended Mode & NUL')
      doc.schemaVersion = 4
      doc.designSystem = emptySystem()
      doc.designSystem.collections.parent = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      doc.designSystem.collections.child = {
        name: 'Brand',
        modes: ['Default'],
        defaultMode: 'Default',
        extendsCollectionId: 'parent',
      }
      doc.designSystem.activeModes = { parent: 'Dark', child: 'Default' }
      doc.designSystem.variables.accent = {
        name: 'Accent',
        collection: 'parent',
        kind: 'color',
        values: { Light: '#ffffff', Dark: '#112233' },
      }
      const box = node('rectangle', 0, 0, 100, 100)
      box.fills = [paint('#112233')]
      box.bindings = { 'fills.0.color': 'accent' }
      box.variableModes = { child: 'Default' }
      doc.nodes[box.id] = box
      doc.pages[0].children.push(box.id)

      let colorMismatches = 0
      const session = createScssColorSession(
        doc,
        value => value.toLowerCase(),
        { colorMismatch: () => { colorMismatches += 1 }, numberMismatch: () => undefined },
        value => String(value),
      )
      const token = session.color(box, 'fills.0.color', '#112233')
      expect(colorMismatches).toBe(0)
      expect(token).not.toBe('#112233')

      // Render CSS body containing a literal NUL character without colliding with internal substitution marker.
      const rendered = session.render(
        [{ nodeId: box.id, scss: `.box { content: "a\u0000b"; color: ${token}; }` }],
        [{ node: box, parentId: null }],
      )
      expect(rendered.scss).toContain('a\u0000b')
      expect(rendered.scss).toContain('$Accent: #112233;')
      expect(rendered.scss).toContain('color: $Accent;')
    })
  })

  describe('interactions.ts', () => {
    it('rejects prototype-chain owner/target keys, validates springParams physics fields, and prunes prototype clip refs on animation.delete', () => {
      const doc = blank('Prototype & Animation')
      const btn = node('rectangle', 0, 0, 100, 40)
      const dest = node('frame', 200, 0, 300, 300)
      doc.nodes[btn.id] = btn
      doc.nodes[dest.id] = dest
      doc.pages[0].children.push(btn.id, dest.id)

      // 1. Prototype-chain owner & target keys rejected.
      expect(() =>
        validatePrototype(doc, {
          interactions: {
            toString: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
          },
        }),
      ).toThrow(/Invalid interaction owner/)

      expect(() =>
        validatePrototype(doc, {
          interactions: {
            [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: 'toString' }] }],
          },
        }),
      ).toThrow(/Action target not found/)

      // 2. springParams validates mass (>0), stiffness (>0), damping (>=0), and rejects NaN/negatives/unknown fields.
      for (const badSpring of [
        { mass: -1, stiffness: 100, damping: 10 },
        { mass: 0, stiffness: 100, damping: 10 },
        { mass: Number.NaN, stiffness: 100, damping: 10 },
        { mass: 1, stiffness: -10, damping: 10 },
        { mass: 1, stiffness: 100, damping: -1 },
        { mass: 1, stiffness: 100, damping: Number.NaN },
        { mass: 1, stiffness: 100, damping: 10, unknown: 1 },
      ]) {
        expect(() =>
          validatePrototype(doc, {
            interactions: {
              [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id, springParams: badSpring }] }],
            },
          }),
        ).toThrow()
      }

      const validProto = validatePrototype(doc, {
        interactions: {
          [btn.id]: [
            {
              trigger: 'click',
              actions: [{ kind: 'navigate', target: dest.id, springParams: { mass: 1, stiffness: 120, damping: 14 } }],
            },
          ],
        },
      })
      expect(validProto.interactions[btn.id]).toHaveLength(1)

      // 3. animation.delete prunes play/pause/stop-animation prototype references so validatePrototype stays green.
      const clipId = 'clip-1'
      doc.animations = [{ id: clipId, name: 'Fade', pageId: doc.pages[0].id, durationMs: 300, delayMs: 0, repeat: 'once', tracks: [] }]
      doc.prototype = {
        interactions: {
          [btn.id]: [
            {
              trigger: 'click',
              actions: [{ kind: 'play-animation', clipId }],
            },
          ],
        },
      }
      const deleteAnim = interactionExtensions.find(ext => ext.name === 'animation.delete')
      expect(deleteAnim).toBeDefined()
      deleteAnim?.execute(doc, { id: clipId }, { pageId: doc.pages[0].id, selection: [], createdIds: [] })
      expect(doc.animations).toHaveLength(0)
      expect(() => validatePrototype(doc, doc.prototype)).not.toThrow()
      expect(doc.prototype.interactions[btn.id]).toBeUndefined()
    })
  })

  describe('workflow-templates.ts', () => {
    it('offsets only root transforms, remaps instanceOrigin owner/source, and rejects null nodes from persisted templates', () => {
      const doc = blank('Template Placement')
      const existing = node('frame', 0, 0, 200, 100)
      doc.nodes[existing.id] = existing
      doc.pages[0].children.push(existing.id)
      const editor = new Editor(doc)

      const rootFrame = node('frame', 0, 0, 120, 80)
      const childRect = node('rectangle', 10, 12, 40, 20)
      const comp = node('frame', 0, 0, 50, 50)
      comp.component = { description: '', variants: {}, properties: {} }
      const compChild = node('rectangle', 4, 5, 10, 10)
      comp.children.push(compChild.id)
      const inst = node('frame', 20, 30, 50, 50)
      inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
      const instChild = node('rectangle', 4, 5, 10, 10)
      instChild.instanceOrigin = { owner: inst.id, source: compChild.id, key: compChild.id }
      inst.children.push(instChild.id)
      rootFrame.children.push(childRect.id, inst.id)

      const template: WorkflowTemplate = {
        id: 'tpl-1',
        name: 'Card',
        description: '',
        promptBlueprint: 'Make card',
        makeKit: { skillName: '', libraries: [] },
        skeleton: {
          pageName: 'Page 1',
          roots: [rootFrame.id, comp.id],
          nodes: {
            [rootFrame.id]: rootFrame,
            [childRect.id]: childRect,
            [comp.id]: comp,
            [compChild.id]: compChild,
            [inst.id]: inst,
            [instChild.id]: instChild,
          },
        },
        createdAt: 1,
        updatedAt: 1,
        useCount: 0,
      }

      const applied = applyWorkflowTemplate(editor, template)
      expect(applied.ok).toBe(true)
      expect(applied.insertedRootIds).toHaveLength(2)
      const insertedRoot = editor.state.doc.nodes[applied.insertedRootIds[0]]
      const insertedComp = editor.state.doc.nodes[applied.insertedRootIds[1]]
      expect(insertedRoot.transform[4]).toBeGreaterThanOrEqual(320)

      // Nested child local transform is NOT shifted by dx/dy.
      const insertedChild = editor.state.doc.nodes[insertedRoot.children[0]]
      expect(insertedChild.transform[4]).toBe(10)
      expect(insertedChild.transform[5]).toBe(12)

      // Cloned instance & instanceOrigin owner/source are remapped to new IDs.
      const insertedInst = editor.state.doc.nodes[insertedRoot.children[1]]
      const insertedInstChild = editor.state.doc.nodes[insertedInst.children[0]]
      expect(insertedInst.instance?.componentId).toBe(insertedComp.id)
      expect(insertedInstChild.instanceOrigin?.owner).toBe(insertedInst.id)
      expect(insertedInstChild.instanceOrigin?.source).toBe(insertedComp.children[0])

      // Persisted templates with null node entries are rejected by normalizeTemplate.
      window.localStorage.setItem(
        'futureox.design.workflowTemplates.v1',
        JSON.stringify([
          {
            id: 'corrupt-tpl',
            name: 'Corrupt',
            description: '',
            promptBlueprint: 'Broken',
            makeKit: { skillName: '', libraries: [] },
            skeleton: { pageName: 'Page 1', roots: ['r1'], nodes: { r1: null } },
            createdAt: 1,
            updatedAt: 1,
            useCount: 0,
          },
        ]),
      )
      expect(listWorkflowTemplates().find(t => t.id === 'corrupt-tpl')).toBeUndefined()
    })
  })

  describe('annotation-queue.ts', () => {
    it('rejects orphaned nodes, guards non-string notes in updateAnnotation, and blocks locateAnnotation during active interaction or on protected pages', () => {
      const doc = blank('Annotations')
      doc.schemaVersion = 4
      doc.designSystem = emptySystem()
      const liveRect = node('rectangle', 0, 0, 50, 50)
      const orphanRect = node('rectangle', 60, 0, 50, 50)
      const protectedRect = node('rectangle', 0, 0, 50, 50)
      doc.nodes[liveRect.id] = liveRect
      doc.nodes[protectedRect.id] = protectedRect
      doc.pages[0].children.push(liveRect.id)
      const protectedPageId = uid()
      doc.pages.push({ id: protectedPageId, name: 'External Library', background: '#f5f5f5', children: [protectedRect.id] })
      doc.designSystem.libraries.lib1 = {
        name: 'External Library',
        pageId: protectedPageId,
        version: 1,
        digest: 'sha256-test',
        componentIds: [],
        nodeMap: {},
      }
      const editor = new Editor(doc)
      // Inject an orphaned node directly into editor.state.doc.nodes (not reachable from any page).
      editor.state.doc.nodes[orphanRect.id] = orphanRect

      // Orphaned node is never silently attached to editor.state.page.
      expect(addAnnotation(editor, orphanRect.id, 'orphan')).toBeNull()
      editor.select([orphanRect.id])
      expect(addAnnotationsForSelection(editor)).toEqual({ added: 0, skipped: 1 })

      // Valid annotation + non-string updateAnnotation note does not throw TypeError.
      const added = addAnnotation(editor, liveRect.id, 'initial')
      expect(added).not.toBeNull()
      if (added) {
        expect(() => updateAnnotation(added.id, { note: 123 as unknown as string })).not.toThrow()
        expect(annotationQueueSnapshot().items[0].note).toBe('initial')

        // locateAnnotation blocked while an interactive transaction is active.
        editor.begin('Drag')
        expect(editor.interactionActive).toBe(true)
        expect(locateAnnotation(editor, added)).toBe(false)
        editor.cancel()
        expect(editor.interactionActive).toBe(false)
        expect(locateAnnotation(editor, added)).toBe(true)
      }

      // locateAnnotation refuses navigating onto protected page.
      const fakeProtectedItem = {
        id: 'ann-prot',
        pageId: protectedPageId,
        nodeId: protectedRect.id,
        nodeName: 'Protected',
        position: { x: 0, y: 0 },
        note: 'x',
        createdAt: 1,
      }
      expect(locateAnnotation(editor, fakeProtectedItem)).toBe(false)
      expect(editor.state.page).toBe(doc.pages[0].id)
    })
  })

  describe('ai-checkpoints.ts', () => {
    it('fails closed atomically when a fallback target is locked, skips protected pages on snapshot fallback, allowlists changeType, and guards preview bounds overflow', () => {
      // 1. Atomic fallback rollback: 1 unlocked + 1 locked => fails closed, neither mutated.
      const doc = blank('Checkpoint Atomic')
      const unlocked = node('rectangle', 10, 10, 40, 40)
      unlocked.name = 'AfterUnlocked'
      const locked = node('rectangle', 80, 10, 40, 40)
      locked.name = 'AfterLocked'
      locked.locked = true
      doc.nodes[unlocked.id] = unlocked
      doc.nodes[locked.id] = locked
      doc.pages[0].children.push(unlocked.id, locked.id)
      const editor = new Editor(doc)

      const beforeUnlocked = { ...unlocked, name: 'BeforeUnlocked' }
      const beforeLocked = { ...locked, name: 'BeforeLocked', locked: false }
      const fallbackCheckpoint: AiCheckpoint = {
        id: 'cp-fallback',
        documentId: doc.id,
        sessionId: 'sess-1',
        turnId: 'turn-1',
        prompt: 'edit two',
        createdAt: 1,
        favorite: false,
        summary: { added: 0, modified: 2, deleted: 0, total: 2 },
        changes: [
          {
            id: 'c1',
            nodeId: unlocked.id,
            pageId: doc.pages[0].id,
            name: 'AfterUnlocked',
            nodeKind: 'rectangle',
            changeType: 'modified',
            timestamp: 1,
            props: [],
            beforeNode: beforeUnlocked,
            reverted: false,
          },
          {
            id: 'c2',
            nodeId: locked.id,
            pageId: doc.pages[0].id,
            name: 'AfterLocked',
            nodeKind: 'rectangle',
            changeType: 'modified',
            timestamp: 1,
            props: [],
            beforeNode: beforeLocked,
            reverted: false,
          },
        ],
        preview: [],
      }

      const res = restoreAiCheckpoint(editor, fallbackCheckpoint, 'en')
      expect(res.ok).toBe(false)
      // Unlocked node must NOT have been partially reverted!
      expect(editor.state.doc.nodes[unlocked.id].name).toBe('AfterUnlocked')
      expect(editor.state.doc.nodes[locked.id].name).toBe('AfterLocked')

      // 2. Snapshot fallback picks first non-protected page when active page is missing.
      const snapDoc = blank('Snapshot Fallback')
      snapDoc.schemaVersion = 4
      snapDoc.designSystem = emptySystem()
      const libPageId = uid()
      const editablePageId = snapDoc.pages[0].id
      const activeExtraPageId = uid()
      snapDoc.pages = [
        { id: libPageId, name: 'Library', background: '#f5f5f5', children: [] },
        { id: editablePageId, name: 'Editable', background: '#f5f5f5', children: [] },
        { id: activeExtraPageId, name: 'Temp', background: '#f5f5f5', children: [] },
      ]
      snapDoc.designSystem.libraries.lib1 = {
        name: 'Library',
        pageId: libPageId,
        version: 1,
        digest: 'sha256-test',
        componentIds: [],
        nodeMap: {},
      }
      const snapEditor = new Editor(snapDoc)
      snapEditor.switchPage(activeExtraPageId)

      const targetSnapshot: DesignDocument = JSON.parse(JSON.stringify(snapDoc)) as DesignDocument
      targetSnapshot.pages = targetSnapshot.pages.filter(p => p.id !== activeExtraPageId)
      const snapCheckpoint: AiCheckpoint = {
        id: 'cp-snap',
        documentId: snapDoc.id,
        sessionId: 'sess-1',
        turnId: 'turn-2',
        prompt: 'snap',
        createdAt: 2,
        favorite: false,
        summary: { added: 0, modified: 0, deleted: 0, total: 0 },
        changes: [],
        preview: [],
        snapshot: targetSnapshot,
      }
      const snapRes = restoreAiCheckpoint(snapEditor, snapCheckpoint, 'en')
      expect(snapRes.ok).toBe(true)
      expect(snapEditor.state.page).toBe(editablePageId)

      // 3. normalizeCheckpoint allowlists changeType in persisted storage.
      window.localStorage.setItem(
        AI_CHECKPOINTS_KEY,
        JSON.stringify([
          {
            id: 'cp-norm',
            documentId: doc.id,
            sessionId: 'sess-1',
            turnId: 'turn-3',
            prompt: 'p',
            createdAt: 3,
            favorite: false,
            summary: { added: 1, modified: 0, deleted: 0, total: 1 },
            changes: [],
            preview: [
              { nodeId: 's1', name: 'Bad', nodeKind: 'rectangle', x: 0, y: 0, width: 10, height: 10, fill: '#fff', changeType: 'arbitrary-invalid' },
              { nodeId: 's2', name: 'Good', nodeKind: 'rectangle', x: 0, y: 0, width: 10, height: 10, fill: '#fff', changeType: 'added' },
            ],
          },
        ]),
      )
      const loaded = listAiCheckpoints(doc.id).find(c => c.id === 'cp-norm')
      expect(loaded?.preview).toHaveLength(1)
      expect(loaded?.preview[0].nodeId).toBe('s2')

      // 4. checkpointPreviewBounds guards against Infinity overflow on extreme coordinates.
      const bounds = checkpointPreviewBounds([
        { nodeId: 'a', name: 'A', nodeKind: 'rectangle', x: -1e308, y: -1e308, width: 10, height: 10, fill: '#fff', changeType: 'added' },
        { nodeId: 'b', name: 'B', nodeKind: 'rectangle', x: 1e308, y: 1e308, width: 10, height: 10, fill: '#fff', changeType: 'added' },
      ])
      if (bounds !== null) {
        expect(Number.isFinite(bounds.width)).toBe(true)
        expect(Number.isFinite(bounds.height)).toBe(true)
        expect(Number.isFinite(bounds.minX)).toBe(true)
        expect(Number.isFinite(bounds.minY)).toBe(true)
      }
    })
  })
})
