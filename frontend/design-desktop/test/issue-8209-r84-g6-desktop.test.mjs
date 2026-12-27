import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DEFAULT_FIGMA_REVIEW,
  DEFAULT_FIGMA_VIEW,
  parseEditHistory,
  parseInterfaceModeUpdate,
  parseSketchViewOptions,
} from '../src/interface-menu-state.mjs'
import {
  acceleratorSignature,
  forwardNativeEditorShortcut,
  nativeSettingsAccelerator,
  nativeShortcutRoute,
  sketchPixelPreviewShortcut,
} from '../src/keyboard-shortcuts.mjs'
import {
  WORKSPACE_DIRECTORY,
  WorkspaceRoots,
  workspaceRootError,
} from '../src/workspace-roots.mjs'

async function makeWorkspaceFixture(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ws-r84-8209-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const profile = path.join(base, 'profile')
  const first = path.join(base, 'first')
  const second = path.join(base, 'second')
  await Promise.all([profile, first, second].map(dir => mkdir(dir)))
  const selected = []
  const dialog = {
    async showMessageBox(prompt) { return { response: prompt.cancelId } },
    async showOpenDialog() {
      const next = selected.shift()
      return next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] }
    },
  }
  const roots = new WorkspaceRoots({
    profileRoot: profile,
    primaryProfileRoot: profile,
    dialog,
    probe: async () => {},
    getLocale: () => 'en',
  })
  return { base, profile, first, second, selected, roots }
}

test('#8209 workspace-roots: redacts unknown error codes, preserves pending on wrong take, blocks nested storage, rejects 0-byte SQLite, and normalizes attachPeer', async t => {
  // 1. Content-free error code whitelist
  const leaked = workspaceRootError({ code: 'LEAK_/Users/alice/secret.sqlite3', message: 'secret' }, 'en')
  assert.equal(leaked.code, 'WORKSPACE_ROOT_INVALID')
  assert.equal(leaked.code.includes('secret'), false)
  assert.equal(leaked.message.includes('secret'), false)

  const f = await makeWorkspaceFixture(t)
  await f.roots.startup({ isolated: true })

  // 2. Wrong selectionId must NOT destroy a valid pending staged selection
  f.selected.push(f.first)
  const staged = await f.roots.stage()
  assert.equal(staged.status, 'ok')
  await assert.rejects(f.roots.take('wrong-selection-id'), { code: 'WORKSPACE_ROOT_STALE' })
  const root = await f.roots.take(staged.selectionId)
  assert.equal(root.rootPath, f.first)

  // 3. Reject selecting existing .futureox-workspace (no nested .futureox-workspace/.futureox-workspace)
  const nestedTarget = path.join(f.first, WORKSPACE_DIRECTORY)
  await assert.rejects(f.roots.prepare(nestedTarget), { code: 'WORKSPACE_ROOT_INVALID' })
  await assert.rejects(stat(path.join(nestedTarget, WORKSPACE_DIRECTORY)), { code: 'ENOENT' })
  await assert.rejects(f.roots.prepare(path.join(nestedTarget, 'recovery-v1')), { code: 'WORKSPACE_ROOT_INVALID' })

  // 4. Reject 0-byte truncated SQLite database files in verify()
  const dbPath = path.join(root.storagePath, 'workspace-v1.sqlite3')
  await writeFile(dbPath, Buffer.alloc(0))
  await assert.rejects(f.roots.verify(root), { code: 'WORKSPACE_INVALID' })
  await rm(dbPath)
  const catalogPath = path.join(root.storagePath, 'catalog-v1.sqlite3')
  await writeFile(catalogPath, Buffer.alloc(0))
  await assert.rejects(f.roots.verify(root), { code: 'WORKSPACE_INVALID' })
  await rm(catalogPath)

  // 5. attachPeer clears stale pending and reports primaryProfileRoot as default with localized displayName
  f.selected.push(f.second)
  const staleStaged = await f.roots.stage()
  assert.equal(staleStaged.status, 'ok')
  await f.roots.attachPeer(f.profile)
  assert.equal(f.roots.pending, undefined)
  await assert.rejects(f.roots.take(staleStaged.selectionId), { code: 'WORKSPACE_ROOT_STALE' })
  const status = f.roots.status()
  assert.equal(status.isDefault, true)
  assert.equal(status.displayName, 'Original default workspace')
})

test('#8209 keyboard-shortcuts: follow-layout settings, acceleratorSignature validation, shortcutProfile pixel preview, and non-Latin KeyF/KeyK', () => {
  // 1. follow-layout resolves to interfaceMode in nativeSettingsAccelerator
  assert.equal(nativeSettingsAccelerator('figma', 'de-qwertz', 'follow-layout'), undefined)
  assert.equal(nativeSettingsAccelerator('sketch', 'de-qwertz', 'follow-layout'), 'CmdOrCtrl+,')
  assert.equal(nativeSettingsAccelerator('figma', 'de-qwertz', 'sketch-like'), 'CmdOrCtrl+,')

  // 2. acceleratorSignature rejects duplicate effective modifiers and bare unmodified keys
  assert.equal(acceleratorSignature('CmdOrCtrl+Cmd+A', 'darwin'), undefined)
  assert.equal(acceleratorSignature('CmdOrCtrl+Ctrl+A', 'win32'), undefined)
  assert.equal(acceleratorSignature('A', 'darwin'), undefined)
  assert.equal(acceleratorSignature('+', 'darwin'), undefined)
  assert.equal(acceleratorSignature('CmdOrCtrl+A', 'darwin'), 'Meta|A')

  // 3. sketchPixelPreviewShortcut and forwardNativeEditorShortcut honor shortcutProfile
  const ctrlP = { type: 'keyDown', key: 'p', code: 'KeyP', control: true, meta: false, alt: false, shift: false, isAutoRepeat: false, isComposing: false }
  assert.equal(sketchPixelPreviewShortcut(ctrlP, 'sketch', 'darwin', null, 'figma-like'), false)
  assert.equal(sketchPixelPreviewShortcut(ctrlP, 'sketch', 'darwin', null, 'follow-layout'), true)
  assert.equal(sketchPixelPreviewShortcut(ctrlP, 'figma', 'darwin', null, 'sketch-like'), true)
  const sent = []
  let prevented = 0
  const consumed = forwardNativeEditorShortcut(
    { preventDefault() { prevented += 1 } },
    ctrlP,
    {
      platform: 'darwin',
      interfaceMode: 'sketch',
      shortcutProfile: 'figma-like',
      sendCommand: cmd => sent.push(cmd),
      setIgnoreMenuShortcuts() {},
    },
  )
  assert.equal(consumed, false)
  assert.equal(prevented, 0)
  assert.deepEqual(sent, [])

  // 4. Non-Latin KeyF / KeyK chords suppress native menu accelerators across platforms
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
    for (const [key, code] of [['а', 'KeyF'], ['л', 'KeyK'], ['з', 'KeyP']]) {
      const down = { type: 'keyDown', key, code, ...mod, alt: false, shift: false, isAutoRepeat: false, isComposing: false }
      assert.deepEqual(nativeShortcutRoute(down, platform), { suppressMenu: true, consume: false })
      assert.deepEqual(nativeShortcutRoute({ ...down, type: 'keyUp' }, platform), { suppressMenu: false, consume: false })
    }
  }
})

test('#8209 interface-menu-state: rejects numeric tags & blank strings, strips ghost editHistory, and fixes parseInterfaceModeUpdate', () => {
  const validSketchView = {
    commandBar: 'Mod+K',
    selection: true,
    highlight: false,
    guides: true,
    comments: false,
    resolved: false,
  }
  const currentSketch = { sketchView: validSketchView }

  // 1. Numeric tag and whitespace-only textFeatures / dataSources fail closed
  assert.throws(() => parseSketchViewOptions({
    ...validSketchView,
    textFeatures: [{ tag: 1234, zh: '测试', en: 'Test', checked: true }],
  }, currentSketch, 'darwin'), TypeError)
  assert.throws(() => parseSketchViewOptions({
    ...validSketchView,
    textFeatures: [{ tag: 'liga', zh: '   ', en: '   ', checked: true }],
  }, currentSketch, 'darwin'), TypeError)
  assert.throws(() => parseSketchViewOptions({
    ...validSketchView,
    dataSources: [{ id: '   ', name: 'Valid', kind: 'text' }],
  }, currentSketch, 'darwin'), TypeError)
  assert.throws(() => parseSketchViewOptions({
    ...validSketchView,
    dataSources: [{ id: 'ds-1', name: '   ', kind: 'text' }],
  }, currentSketch, 'darwin'), TypeError)

  // 2. parseEditHistory strips whitespace-only and ghost labels
  assert.deepEqual(parseEditHistory({
    canUndo: false,
    canRedo: false,
    undoLabel: '   ',
    redoLabel: 'Ghost Redo',
  }), {
    canUndo: false,
    canRedo: false,
    undoLabel: undefined,
    redoLabel: undefined,
  })
  assert.deepEqual(parseEditHistory({
    canUndo: true,
    canRedo: false,
    undoLabel: '   ',
    redoLabel: 'Ghost Redo',
  }), {
    canUndo: true,
    canRedo: false,
    undoLabel: undefined,
    redoLabel: undefined,
  })

  // 3. parseInterfaceModeUpdate handles string mode switch, key-order-insensitive overrides, and omitted current
  assert.deepEqual(parseInterfaceModeUpdate('sketch', { mode: 'figma' }), { mode: 'sketch', changed: true })
  assert.deepEqual(parseInterfaceModeUpdate('sketch', { mode: 'sketch' }), { mode: 'sketch', changed: false })
  assert.deepEqual(parseInterfaceModeUpdate('sketch'), { mode: 'sketch', changed: false })

  const reordered = parseInterfaceModeUpdate(
    { mode: 'figma', shortcutOverrides: { copy: 'Mod+Alt+C', rename: 'Mod+Alt+R' } },
    {
      mode: 'figma',
      shortcutOverrides: { rename: 'Mod+Alt+R', copy: 'Mod+Alt+C' },
      figmaView: DEFAULT_FIGMA_VIEW,
      figmaReview: DEFAULT_FIGMA_REVIEW,
    },
  )
  assert.equal(reordered.changed, false)

  const omittedCurrent = parseInterfaceModeUpdate({
    mode: 'figma',
    shortcutOverrides: { rename: 'Mod+Alt+R' },
    editHistory: { canUndo: true, canRedo: false, undoLabel: 'Move' },
  })
  assert.equal(omittedCurrent.mode, 'figma')
  assert.equal(omittedCurrent.changed, true)
  assert.equal(omittedCurrent.editHistory.undoLabel, 'Move')
})
